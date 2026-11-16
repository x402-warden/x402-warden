import { blockMessage } from '../src/reasons.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { authorizationId, FileStore, guard, MemoryStore, reconcileReservations, recordSettlement, resolveReservation } from './core-only.js';
import { UpstreamHookOrderDouble as Client } from './upstream-hook-order-double.js';
const modes = ['settlement', 'allowed', 'off'];
const origin = 'https://merchant.example', url = origin + '/item';
const now = () => new Date('2026-11-11T12:00:00Z');
const req = () => ({ scheme: 'exact', network: 'eip155:8453',
    asset: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', payTo: '0x' + '11'.repeat(20),
    amount: '100000', maxTimeoutSeconds: 60, resource: url });
const ctx = () => ({ selectedRequirements: req(), paymentRequired: {} });
const payload = () => ({ accepted: req(), payload: { authorization: { from: '0x' + '33'.repeat(20), to: String(req().payTo), value: String(req().amount), nonce: 'round4', validBefore: String(now().getTime() / 1000 + 60) } } });
const expensive = () => ({ ...req(), payTo: '0x' + '22'.repeat(20), amount: '900000' });
const policy = (tofu) => ({ tofu, maxPriceDriftPercent: 20 });
function assertObserved(state, original) {
    assert.equal(state.spentAtomic, '100000');
    assert.equal(state.pendingAtomic, '0');
    assert.equal(state.payToPins?.[origin], original === 'off' ? undefined : req().payTo);
    assert.equal(state.prices?.[url], '100000');
    assert.equal(Object.values(state.reservations)[0].status, 'spent');
}
for (const original of modes)
    for (const current of modes) {
        test(`round4 durable restart ${original} -> ${current} uses the reservation's TOFU mode`, async () => {
            const dir = await mkdtemp(join(tmpdir(), 'warden-tofu-'));
            try {
                const path = join(dir, 'ledger.json');
                const creator = guard(new Client(), policy(original), { urlBinding: 'origin', store: new FileStore(path), now });
                const p = await creator.create(ctx(), async () => payload());
                const pending = await new FileStore(path).get();
                assert.equal(Object.values(pending.reservations)[0].tofu, original);
                assert.equal(pending.prices?.[url], original === 'allowed' ? '100000' : undefined);
                const store = new FileStore(path), restarted = guard(new Client(), policy(current), { urlBinding: 'origin', store, now });
                const response = { requirements: req(), paymentPayload: structuredClone(p), settleResponse: { success: true, transaction: '0x' + 'ab'.repeat(32) } };
                await restarted.response(response);
                assertObserved(await store.get(), original);
                // Both checks must survive losing all in-memory request/payload identities.
                assert.equal((await restarted.before({ selectedRequirements: expensive(), paymentRequired: {} }))?.reason, blockMessage(original === 'off' ? 'price_drift' : 'payto_drift,price_drift'));
                await restarted.response(structuredClone(response));
                assertObserved(await new FileStore(path).get(), original);
            }
            finally {
                await rm(dir, { recursive: true, force: true });
            }
        });
    }
test('round4 response, explicit settlement, resolution and evidence lookup agree after mode changes', async () => {
    for (const original of modes)
        for (const current of modes) {
            const source = new MemoryStore();
            const p = await guard(new Client(), policy(original), { urlBinding: 'origin', store: source, now }).create(ctx(), async () => payload());
            // A newer observation must not be overwritten when an allowed-mode receipt arrives late.
            source.transaction(state => { state.prices = { [url]: '110000' }; Object.values(state.reservations)[0].settlementId = req().network + ':0x' + 'ab'.repeat(32); });
            const snapshot = source.get(), results = [];
            const later = () => new Date(now().getTime() + 61000);
            for (const path of ['response', 'explicit', 'resolution', 'lookup']) {
                const store = new MemoryStore();
                store.set(snapshot);
                await reconcileReservations(store, later);
                assert.equal(Object.values(store.get().reservations)[0].status, 'unresolved');
                const evidence = { requirements: req(), paymentPayload: structuredClone(p), settleResponse: { success: true, transaction: '0x' + 'ab'.repeat(32) } };
                const restarted = guard(new Client(), policy(current), { urlBinding: 'origin', store, now: later,
                    ...(path === 'lookup' ? { settlementEvidence: async () => evidence } : {}) });
                if (path === 'response')
                    await restarted.response(evidence);
                if (path === 'explicit')
                    await recordSettlement(store, authorizationId(p), { final: true, success: true }, later);
                if (path === 'resolution')
                    await resolveReservation(store, authorizationId(p), 'debited', { source: 'operator', note: 'test final evidence' }, later);
                if (path === 'lookup')
                    assert.equal((await restarted.before({ selectedRequirements: expensive(), paymentRequired: {} }))?.reason, blockMessage(original === 'off' ? 'price_drift' : 'payto_drift,price_drift'));
                results.push(store.get());
            }
            for (const result of results) {
                assert.deepEqual(JSON.parse(JSON.stringify(result, (k, v) => ['resolution', 'resolutions'].includes(k) ? undefined : v)), results[0], `${original} -> ${current}`);
                assert.equal(result.payToPins?.[origin], original === 'off' ? undefined : req().payTo);
                assert.equal(result.prices?.[url], original === 'allowed' ? '110000' : '100000');
                assert.equal(result.spentAtomic, '100000');
                assert.equal(result.unresolvedAtomic, '0');
            }
        }
});
for (const current of modes)
    test(`round4 legacy reservation defaults to settlement under ${current}`, async () => {
        const source = new MemoryStore();
        const p = await guard(new Client(), {}, { urlBinding: 'origin', store: source, now }).create(ctx(), async () => payload());
        source.transaction(state => { delete Object.values(state.reservations)[0].tofu; });
        for (const path of ['response', 'explicit']) {
            const store = new MemoryStore();
            store.set(source.get());
            const restarted = guard(new Client(), policy(current), { urlBinding: 'origin', store, now });
            if (path === 'response')
                await restarted.response({ requirements: req(), paymentPayload: structuredClone(p), settleResponse: { success: true, transaction: '0x' + 'ab'.repeat(32) } });
            else
                await recordSettlement(store, authorizationId(p), { final: true, success: true }, now);
            assertObserved(store.get(), 'settlement');
            assert.equal(Object.values(store.get().reservations)[0].tofu, 'settlement');
        }
    });
test('round4 legacy migration persists during reconciliation without committing observations', async () => {
    const store = new MemoryStore();
    const p = await guard(new Client(), {}, { urlBinding: 'origin', store, now }).create(ctx(), async () => payload());
    store.transaction(state => { delete Object.values(state.reservations)[0].tofu; });
    await reconcileReservations(store, now);
    assert.equal(Object.values(store.get().reservations)[0].tofu, 'settlement');
    await recordSettlement(store, authorizationId(p), { final: true, success: false }, now);
    assert.equal(store.get().spentAtomic, '0');
    assert.equal(store.get().prices, undefined);
    assert.equal(store.get().payToPins, undefined);
});
