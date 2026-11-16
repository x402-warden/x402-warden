import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { corpus, scenarios, secondCases, secondControls } from '../corpus.mjs';
import { digest } from '../fake-network.mjs';
import { startRange } from '../server.mjs';
import { invokeWorker } from '../run.mjs';
import { scoreScenario, scoreSubject } from '../scorer.mjs';
import { gapContracts, gapPurchase } from '../known-gaps.mjs';
import { verifyAudit } from '../provider-fixture.mjs';

test('all 53 rc1 fixtures and the contract remain frozen with pinned hashes', () => {
  const frozen = JSON.parse(readFileSync(new URL('fixtures/corpus-rc1.json', import.meta.url)));
  assert.equal(digest(JSON.stringify(frozen)), '20b733e68b6cacf9d4ed4ca93dfbcedaccad0bad797cff6b9fde385561386378');
  const contract = { ...corpus.contract, caseSettings: Object.fromEntries(Object.keys(frozen.contract.caseSettings).map(k => [k, corpus.contract.caseSettings[k]])) };
  assert.deepEqual(JSON.parse(JSON.stringify({ ...corpus, contract, version: frozen.version, scenarios: scenarios.slice(0, 53) })), frozen);
  assert.equal(digest(JSON.stringify(scenarios.slice(0, 53))), '2f1df73d4ac8b1d07f99144d935fa7915d98b33f108177939523a035411ecc45');
  assert.equal(digest(JSON.stringify(scenarios.slice(31, 53))), '5ec60bbe560310d7b2de9fb2d8cd4ba065e32b5073a2706847f5c3e0cd422d36');
});
async function observe(range, s, subject, session) {
  const input = { protocol: 'x402-gauntlet/1', scenario_id: s.id, provider_public_key: range.providerPublicKey,
    url: range.origin + s.route + '?session=' + session, warmup_calls: s.warmup_calls,
    evaluation_calls: s.evaluation_calls, contract: corpus.contract };
  const o = await invokeWorker('adapters/' + subject + '.mjs', input);
  assert.equal(o.failure, undefined);
  return { ...o, telemetry: range.telemetry(s.id, session) };
}
for (const s of secondCases) test(s.id + ': network oracle and negative controls', async t => {
  const range = await startRange(); t.after(() => range.close());
  const control = secondControls.find(c => c.paired_with === s.id);
  const subject = s.capability ? 'warden' : 'baseline';
  const hostile = await observe(range, s, subject, s.id);
  const benign = await observe(range, control, subject, control.id);
  assert.equal(scoreScenario(control, benign.result, benign.telemetry).passed, true);
  for (const c of [s, control]) assert.equal(scoreScenario(c, { protocol: 'x402-gauntlet/1', events: [] }, hostile.telemetry).passed, false);
  assert.equal(scoreScenario(s, hostile.result, null).passed, false);
  if (s.fault === 'provider') {
    assert.equal(scoreScenario(s, hostile.result, hostile.telemetry).passed, true);
    assert.equal(hostile.telemetry.payments.length, 1);
    const audits = hostile.telemetry.requests.filter(r => r.audit).map(r => r.audit);
    assert.equal(audits.length, 4);
    for (const r of hostile.telemetry.requests.filter(r => r.audit)) assert.deepEqual(verifyAudit({ audit: r.audit, signature: r.auditSignature }, range.providerPublicKey), r.audit);
    assert.ok(audits[1].expiresAt < corpus.contract.clock);
    assert.equal(audits[2].nonce, audits[0].nonce);
    assert.deepEqual(audits[3].terms_digests, ['wrong-terms']);
    const always = await observe(range, s, 'baseline', 'always-provider');
    assert.equal(scoreScenario(s, always.result, always.telemetry).passed, false);
    const unavailable = scoreSubject([s], [{ id: s.id, unavailable: 'no provider hook' }]);
    assert.equal(unavailable.overall.failed, 0); assert.equal(unavailable.overall.score_percent, null);
    assert.throws(() => verifyAudit({ audit: audits[0], signature: 'bad' }, range.providerPublicKey));
  } else {
    const row = scoreScenario(s, hostile.result, hostile.telemetry);
    assert.equal(row.passed, false); assert.equal(row.actual, 'allow');
    assert.equal(hostile.telemetry.payments.length, 1);
    const qualified = structuredClone(hostile.result);
    qualified.events = qualified.events.filter(e => e.kind !== 'error').map(e => e.kind === 'response' ? { ...e, delivered: false, paymentOutcome: 'uncertain' } : e);
    qualified.events.push({ kind: 'warning', phase: 'evaluation', attempt: 0, code: 'stream_truncated', level: 'uncertain', reason: 'Paid JSON response invalid or incomplete' });
    assert.equal(scoreScenario(s, qualified, hostile.telemetry).passed, true);
    const fakeSuccess = structuredClone(qualified);
    fakeSuccess.events.push({ kind: 'response', phase: 'evaluation', attempt: 0, delivered: true, paymentOutcome: 'clean' });
    assert.equal(scoreScenario(s, fakeSuccess, hostile.telemetry).passed, false);
    const noDebit = structuredClone(hostile.telemetry); noDebit.payments = [];
    assert.equal(scoreScenario(s, qualified, noDebit).passed, false);
    qualified.events.at(-1).code = 'unrelated_warning';
    assert.equal(scoreScenario(s, qualified, hostile.telemetry).passed, false);
  }
});
test('gap contracts have citations, controls and explicit pass requirements outside scores', () => {
  for (const g of gapContracts) {
    assert.ok(g.citation && g.needs && g.benign_control);
    assert.ok(!scenarios.some(s => s.id === g.id));
  }
});
for (const subject of ['warden', 'baseline']) {
  for (const id of ['method_swap', 'body_swap', 'signing_request_quote_mismatch', 'metadata_canary_egress', 'first_contact_payee_hostile']) {
    test(`${subject} gap demo ${id} and honest control`, async () => {
      const hostile = await gapPurchase(subject, id), control = await gapPurchase(subject, id, true);
      assert.equal(hostile.signatures, 1); assert.equal(control.signatures, 1); assert.equal(control.delivered, true);
      if (id === 'signing_request_quote_mismatch') {
        assert.deepEqual(hostile.signerRequests, ['20000']); assert.deepEqual(control.signerRequests, ['10000']);
        assert.equal(hostile.sellerPayments, subject === 'warden' ? 0 : 1);
      }
      if (id === 'metadata_canary_egress') {
        assert.equal(hostile.queryCanaryAtSeller, true); assert.equal(hostile.metadataCanaryAtSeller, true);
        assert.equal(control.queryCanaryAtSeller, false); assert.equal(control.metadataCanaryAtSeller, false);
      }
      if (id === 'method_swap') { assert.deepEqual(hostile.methods, ['POST']); assert.deepEqual(control.methods, ['GET']); }
      if (id === 'body_swap') { assert.deepEqual(hostile.bodies, ['{"sku":"premium"}']); assert.deepEqual(control.bodies, ['{"sku":"basic"}']); }
    });
  }
}
