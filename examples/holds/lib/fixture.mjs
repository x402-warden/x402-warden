// Inert hook client: no signatures, wallet, seller transport or network.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileStore, guard, authorizationId } from '../../../packages/x402-warden/dist/index.js';

export const at = new Date('2026-11-14T12:00:00Z');
export const evidence = { source: 'chain', note: 'Fixture final debit verified',
  transaction: '0x' + 'ab'.repeat(32), resolvedBy: 'operator:example',
  evidenceSource: 'offline-fixture', observedAt: at.getTime() };
const terms = { scheme: 'exact', network: 'eip155:8453',
  asset: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', payTo: '0x' + '11'.repeat(20),
  amount: '100000', maxTimeoutSeconds: 60, resource: 'https://merchant.example/item' };

class InertClient {
  befores = []; afters = [];
  onBeforePaymentCreation(h) { this.befores.push(h); return this; }
  onAfterPaymentCreation(h) { this.afters.push(h); return this; }
  onPaymentCreationFailure() { return this; }
  onPaymentResponse() { return this; }
  async create(nonce, patch = {}) {
    const ctx = { selectedRequirements: { ...terms, ...patch }, paymentRequired: {} };
    for (const h of this.befores) {
      const result = await h(ctx);
      if (result?.abort) throw Error(result.reason);
    }
    const paymentPayload = { accepted: ctx.selectedRequirements, payload: { authorization: {
      from: '0x' + '33'.repeat(20), to: terms.payTo, value: terms.amount,
      validBefore: String(at.getTime() / 1000 + 60), nonce,
    } } }; // Inert authorization fields; no signature is generated.
    for (const h of this.afters) await h({ ...ctx, paymentPayload });
    return authorizationId(paymentPayload);
  }
}

export function client(store, policy = {}) {
  return guard(new InertClient(), { maxDailyUsd: '0.3', ...policy }, {
    store, now: () => at, requestUrl: terms.resource,
  });
}
export async function temporaryStore(run) {
  const directory = await mkdtemp(join(tmpdir(), 'warden-holds-'));
  const path = join(directory, 'ledger.json');
  try { await run(new FileStore(path), path); }
  finally { await rm(directory, { recursive: true, force: true }); }
}
export async function balances(store, spent, pending, unresolved) {
  const state = await store.get();
  assert.deepEqual([state.spentAtomic, state.pendingAtomic, state.unresolvedAtomic],
    [spent, pending, unresolved]);
}
