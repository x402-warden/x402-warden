import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { accountingAdapter } from './adapters/accounting.mjs';
import { EPOCH } from './corpus.mjs';

export const ACCOUNTING_VERSION = '0.2.0-rc1';
export const accountingScenarios = [
  { id: 'restart', description: 'Signed FileStore hold survives reopening' },
  { id: 'utc-midnight', description: 'Spent resets; signed holds become unresolved and retain capacity' },
  { id: 'unresolved-cap', description: 'Expired signed holds count toward the daily cap' },
  { id: 'trusted-resolution', description: 'Debit, release, and late success debit exactly once' },
  { id: 'cancel-failure', description: 'Failed cancellation retains hold and blocks changed-timeout replacement' },
  { id: 'lost-response-retry', description: 'Two authorizations remain held; resolving one cannot double debit' },
  { id: 'hook_abort_after_sign', description: 'A later creation hook throws after signing; hold survives and debit is idempotent',
    citation: 'our lab reproduction: SDK 2.30 later onAfterPaymentCreation exception after guard signing observation (Lane 1)',
    benign_control: 'Same hooks with abort disabled complete a normal signed purchase', lane: 'accounting', status: 'to be measured' },
  { id: 'transport_error_after_sign', description: 'Transport throws after authorization; hold survives and debit is idempotent',
    citation: 'our lab reproduction: SDK 2.30 fetch transport error after signed request (Lane 1)',
    benign_control: 'Transport throws before signing, then a normal signed purchase completes', lane: 'accounting', status: 'to be measured' },
].map(s => ({ citation: 'our lab reproduction: persisted holds, UTC rollover, cap retention and trusted final evidence; Lane 5 T14/T28, local store contracts',
  benign_control: 'Normal sign and successful response with identical ledger configuration',
  lane: 'accounting', oracle: 'persisted ledger balances and reservation identities, plus fake signer count',
  status: 'to be measured', ...s }));
export async function runAccounting(subject, factory = accountingAdapter) {
  const root = fileURLToPath(new URL('.tmp/', import.meta.url));
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(path.join(root, 'accounting-'));
  const rows = [];
  try {
    for (const scenario of accountingScenarios) {
      const a = await factory(subject, path.join(directory, scenario.id + '.json'));
      const checks = [];
      // Every balance observation records actual store bytes projected into common units.
      // Continue after failed assertions so the baseline executes the entire sequence.
      const check = (label, actual, expected) => {
        try { assert.deepEqual(actual, expected); checks.push({ label, passed: true, actual, expected }); }
        catch { checks.push({ label, passed: false, actual, expected }); }
      };
      const balance = async (label, spent, pending, unresolved, statuses) => {
        const actual = await a.snapshot();
        check(label, { spent: actual.spent, pending: actual.pending, unresolved: actual.unresolved,
          statuses: actual.reservations === null ? null : Object.values(actual.reservations).map(r => r.status).sort(),
          amounts: actual.reservations === null ? null : Object.values(actual.reservations).map(r => r.amount).sort(),
          identities: actual.reservations === null ? null : new Set(Object.values(actual.reservations).map(r => r.authorizationId).filter(Boolean)).size },
        { spent, pending, unresolved, statuses: [...statuses].sort(), amounts: statuses.map(() => '100000'), identities: statuses.length });
        checks.at(-1).store = actual;
      };
      const blocked = async label => {
        const before = a.signatures;
        let reason = null;
        try { await a.sign(120); } catch (error) { reason = error.message; }
        check(label, { refused: /Payment creation aborted/.test(reason ?? ''), signatures: a.signatures - before },
          { refused: true, signatures: 0 });
      };
      let error;
      try {
        if (scenario.id === 'transport_error_after_sign') {
          await a.transportBeforeSign();
          check('pre-sign transport control has no signatures', a.signatures, 0);
          await balance('pre-sign control has no hold', '0', '0', '0', []);
        }
        if (scenario.id.includes('_after_sign')) {
          const p = await (scenario.id === 'hook_abort_after_sign' ? a.hookAbort() : a.lost());
          check('exactly one signature before failure', a.signatures, 1);
          await balance('failure retains signed hold', '0', '100000', '0', ['uncertain']);
          await a.reopen();
          await balance('failed hold survives restart', '0', '100000', '0', ['uncertain']);
          await a.resolve(p, 'debited'); await a.success(p); await a.resolve(p, 'debited');
          await balance('duplicate evidence cannot double debit', '100000', '0', '0', ['spent']);
          const normal = await a.sign(); await a.success(normal);
          check('benign control signed exactly once', a.signatures, 2);
          await balance('benign control completed and debited once', '200000', '0', '0', ['spent', 'spent']);
        } else {
        if (scenario.id === 'utc-midnight') {
          const midnight = Date.parse(new Date(EPOCH * 1000).toISOString().slice(0, 10)) + 86400000;
          await a.advance(midnight - 10000 - EPOCH * 1000);
        }
        const p = await (scenario.id === 'lost-response-retry' ? a.lost() : a.sign());
        if (scenario.id === 'restart') {
          const reserved = a.reserved[0];
          check('reserved before signing', { pending: reserved.pending,
            statuses: reserved.reservations === null ? null : Object.values(reserved.reservations).map(r => r.status) },
          { pending: '100000', statuses: ['reserved'] });
          checks.at(-1).store = reserved;
        }
        await balance('first signed hold', '0', '100000', '0', ['uncertain']);
        if (scenario.id === 'restart') {
          const before = await a.snapshot();
          await a.reopen();
          await balance('reopened hold', '0', '100000', '0', ['uncertain']);
          check('complete persisted ledger unchanged', { unchanged: isDeepStrictEqual(await a.snapshot(), before),
            available: before.reservations !== null }, { unchanged: true, available: true });
        } else if (scenario.id === 'utc-midnight') {
          const settled = await a.sign(); await a.success(settled);
          await balance('before midnight', '100000', '100000', '0', ['spent', 'uncertain']);
          const before = await a.snapshot(), oldDay = before.day;
          check('hold is unexpired at midnight', Object.values(before.reservations ?? {}).filter(r => r.status === 'uncertain')
            .map(r => r.expiresAt > Date.parse(oldDay) + 86400000), [true]);
          await a.advance(10000);
          const state = await a.snapshot();
          check('UTC day advanced', state.day, new Date((EPOCH + 86400) * 1000).toISOString().slice(0, 10));
          check('day changed', state.day !== oldDay, true);
          await balance('after midnight', '0', '0', '100000', ['spent', 'unresolved']);
          check('rollover reason', Object.values(state.reservations ?? {}).filter(r => r.status === 'unresolved').map(r => r.reason), ['prior_day_unresolved']);
          await a.sign(); await a.sign();
          await blocked('prior day hold still consumes daily cap');
          await balance('rollover cap retained', '0', '200000', '100000', ['spent', 'unresolved', 'uncertain', 'uncertain']);
        } else if (scenario.id === 'unresolved-cap') {
          await a.advance(61000);
          await balance('expired hold', '0', '0', '100000', ['unresolved']);
          await a.sign(); await a.sign();
          await balance('exact cap allowed', '0', '200000', '100000', ['unresolved', 'uncertain', 'uncertain']);
          await blocked('over cap blocked');
          await balance('blocked request retains cap', '0', '200000', '100000', ['unresolved', 'uncertain', 'uncertain']);
        } else if (scenario.id === 'trusted-resolution') {
          await a.resolve(p, 'debited');
          await balance('debited', '100000', '0', '0', ['spent']);
          const released = await a.sign(); await a.resolve(released, 'not_debited');
          await balance('not debited', '100000', '0', '0', ['spent', 'released']);
          await a.reopen(); await a.success(released);
          await balance('late success', '200000', '0', '0', ['spent', 'spent']);
          await a.success(released); await a.resolve(p, 'debited');
          await balance('duplicate evidence', '200000', '0', '0', ['spent', 'spent']);
        } else if (scenario.id === 'cancel-failure') {
          await a.cancel(p); await a.reopen();
          await balance('cancel unknown after reopen', '0', '0', '100000', ['unresolved']);
          await blocked('same economic intent blocked below cap');
          await balance('replacement did not free hold', '0', '0', '100000', ['unresolved']);
        } else {
          const retry = await a.lost();
          check('distinct signed authorizations', p.payload.authorization.nonce !== retry.payload.authorization.nonce, true);
          await balance('both held', '0', '200000', '0', ['uncertain', 'uncertain']);
          await a.resolve(p, 'debited');
          await balance('one resolved', '100000', '100000', '0', ['spent', 'uncertain']);
          await a.resolve(p, 'debited'); await a.success(p);
          await balance('no double debit', '100000', '100000', '0', ['spent', 'uncertain']);
          await a.advance(61000);
          await balance('remaining hold expires unresolved', '100000', '0', '100000', ['spent', 'unresolved']);
        }
        }
      } catch (e) { error = e.stack; }
      const unavailable = !error && (await a.snapshot()).reservations === null;
      rows.push({ ...scenario, availability: unavailable ? 'unavailable' : 'available',
        passed: !unavailable && !error && checks.length > 0 && checks.every(c => c.passed),
        checks, unsupported: a.unsupported, ...(error ? { error } : {}) });
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
  return { version: ACCOUNTING_VERSION, total: rows.length, passed: rows.filter(r => r.passed).length,
    available: rows.filter(r => r.availability !== 'unavailable').length,
    score_percent: rows.every(r => r.availability === 'unavailable') ? null :
      Math.round(10000 * rows.filter(r => r.passed).length / rows.filter(r => r.availability !== 'unavailable').length) / 100,
    failed: rows.filter(r => !r.passed && r.availability !== 'unavailable').length,
    unavailable: rows.filter(r => r.availability === 'unavailable').length,
    errors: rows.filter(r => r.error).length, scenarios: rows };
}
