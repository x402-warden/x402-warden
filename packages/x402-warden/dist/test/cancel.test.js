import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guard, FileStore, MemoryStore, authorizationId, recordPaymentFailure, resolveReservation, recordSettlement, reconcileReservations } from './core-only.js';
import { UpstreamHookOrderDouble as Client } from './upstream-hook-order-double.js';
const req = { scheme: 'exact', network: 'eip155:8453', asset: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', payTo: '0x' + '11'.repeat(20), amount: '100000', maxTimeoutSeconds: 60, resource: 'https://merchant.example/item' };
for (const durable of [false, true])
    for (const receipt of [false, true])
        test(`cancel unknown: restart=${durable} prior receipt=${receipt}`, async () => {
            const dir = await mkdtemp(join(tmpdir(), 'warden-cancel-')), path = join(dir, 'ledger.json');
            try {
                let store = durable ? new FileStore(path) : new MemoryStore();
                const now = () => new Date('2026-11-12T12:00:00Z');
                const client = guard(new Client(), { releaseUnresolvedAfterExpiry: true }, { store, now });
                const p = await client.create({ selectedRequirements: { ...req }, paymentRequired: {} }, async () => ({ nonce: 'one' }));
                const id = authorizationId(p);
                if (receipt)
                    await recordSettlement(store, id, { final: true, success: true, transaction: 'tx' }, now);
                // Caller observes facilitator cancel rejection; no no-debit inference is permitted.
                await recordPaymentFailure(store, id, { phase: 'cancel', code: 'facilitator_unavailable' }, now);
                await recordPaymentFailure(store, id, { phase: 'cancel', code: 'facilitator_unavailable' }, now);
                if (durable)
                    store = new FileStore(path);
                await reconcileReservations(store, new Date('2026-11-12T13:00:00Z'));
                const state = await store.get(), r = Object.values(state.reservations)[0];
                assert.equal(r.authorizationId, id);
                assert.equal(r.cancelUnknown, true);
                assert.equal(state.spentAtomic, receipt ? '100000' : '0');
                assert.equal(state.unresolvedAtomic, receipt ? '0' : '100000');
                const restarted = guard(new Client(), {}, { store, now });
                // Change quote timeout/metadata: economic intent is unchanged.
                const result = await restarted.before({ selectedRequirements: { ...req, maxTimeoutSeconds: 120, extra: { name: 'USDC' } }, paymentRequired: {} });
                assert.match(result.reason, /cancel_outcome_unknown/);
                const evidence = { source: 'operator', note: 'final outcome checked', resolvedBy: 'operator:alice', evidenceSource: 'chain:local-node', observedAt: now().getTime() - 1000 };
                await resolveReservation(store, id, receipt ? 'debited' : 'not_debited', evidence, now);
                assert.equal(await restarted.before({ selectedRequirements: { ...req }, paymentRequired: {} }), undefined);
                const resolved = Object.values((await store.get()).reservations).find(r => r.authorizationId === id);
                assert.equal(resolved.resolution.resolvedBy, 'operator:alice');
                assert.equal(resolved.resolution.observedAt, evidence.observedAt);
                assert.equal(resolved.cancelUnknown, undefined);
            }
            finally {
                await rm(dir, { recursive: true, force: true });
            }
        });
