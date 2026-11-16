import { blockMessage } from '../src/reasons.js';
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { guard, MemoryStore, evaluate, requirementDigest } from './core-only.js';
import { UpstreamHookOrderDouble as Client } from './upstream-hook-order-double.js';
const req = () => ({ scheme: 'exact', network: 'eip155:8453',
    asset: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', payTo: '0x' + '11'.repeat(20),
    amount: '100000', maxTimeoutSeconds: 60, resource: 'https://merchant.example/item' });
const context = () => ({ selectedRequirements: req(), paymentRequired: {} });
describe('upstream hook ordering semantics double (complemented by lane B real-SDK harness)', () => {
    test('1: hook-only later before exit cannot prove unsigned and stays occupied at expiry', async () => {
        for (const throws of [false, true]) {
            let time = new Date('2026-11-11T00:00:00Z');
            const store = new MemoryStore();
            const c = guard(new Client(), { maxDailyUsd: '0.1' }, { store, now: () => time });
            c.onBeforePaymentCreation(async () => { if (throws)
                throw Error('later'); return { abort: true, reason: blockMessage('later') }; });
            await assert.rejects(c.create(context()), /later/);
            assert.equal(c.failureCalls, 0);
            assert.equal(store.get().pendingAtomic, '100000');
            time = new Date(time.getTime() + 61000);
            assert.equal((await c.before(context()))?.reason, blockMessage('max_daily'));
            assert.equal(store.get().unresolvedAtomic, '100000');
        }
    });
    test('2: paid rejection and v1 bypass retain unresolved budget beyond expiry', async () => {
        for (const v1 of [false, true]) {
            let time = new Date('2026-11-11T00:00:00Z');
            const store = new MemoryStore();
            const c = guard(new Client(), { maxDailyUsd: '0.1' }, { store, now: () => time });
            const run = c.paidFetch(context(), async () => {
                if (!v1)
                    throw Error('timeout');
                return { requirements: req(), paymentPayload: {}, settleResponse: { success: true } };
            }, v1 ? 1 : 2, async () => ({ accepted: req(), payload: { authorization: { from: '0x' + '33'.repeat(20), to: String(req().payTo), value: String(req().amount), nonce: 'fixture', validBefore: String(time.getTime() / 1000 + 60) } } }));
            if (v1)
                await run;
            else
                await assert.rejects(run, /timeout/);
            assert.equal(c.responseCalls, 0);
            assert.equal((await c.before(context()))?.reason, blockMessage('max_daily'));
            time = new Date(time.getTime() + 61000);
            assert.equal((await c.before(context()))?.reason, blockMessage('max_daily'));
            assert.equal(store.get().unresolvedAtomic, '100000');
        }
    });
    test('3: pending, missing receipt and after-settle transaction errors keep caps occupied', async () => {
        for (const extra of [{}, { error: Error('timeout') },
            { settleResponse: { success: false, errorReason: 'settlement_pending' } },
            { error: Error('after-settle'), settleResponse: { success: false, transaction: '0xabc' } }]) {
            const store = new MemoryStore();
            const c = guard(new Client(), { maxDailyUsd: '0.1' }, { store });
            const ctx = context(), payload = await c.create(ctx);
            await c.response({ requirements: ctx.selectedRequirements, paymentPayload: payload, ...extra });
            assert.equal(store.get().pendingAtomic, '100000');
            assert.equal((await c.before(context()))?.reason, blockMessage('max_daily'));
        }
    });
    test('4: cloned payload callbacks deduplicate by authorization and quote', async () => {
        const store = new MemoryStore();
        const c = guard(new Client(), {}, { store });
        const ctx = context(), payload = await c.create(ctx);
        for (let i = 0; i < 2; i++)
            await c.response({ requirements: structuredClone(ctx.selectedRequirements),
                paymentPayload: structuredClone(payload), settleResponse: { success: true } });
        assert.equal(store.get().pendingAtomic, '0');
        assert.equal(store.get().spentAtomic, '100000');
    });
    test('5: observed request origin blocks a relayed asserted resource', async () => {
        const c = guard(new Client(), {}, { requestUrl: 'https://attacker.example/item' });
        assert.equal((await c.before(context()))?.reason, blockMessage('resource_origin_mismatch'));
    });
    test('1/TOFU: failed first quote does not establish merchant identity or price', async () => {
        const store = new MemoryStore(), c = guard(new Client(), {}, { store });
        await c.before(context());
        assert.deepEqual(store.get().payToPins ?? {}, {});
        assert.deepEqual(store.get().prices ?? {}, {});
    });
    test('6: shared guards cannot both reserve beyond one daily cap', async () => {
        const store = new MemoryStore();
        const a = guard(new Client(), { maxDailyUsd: '0.1' }, { store });
        const b = guard(new Client(), { maxDailyUsd: '0.1' }, { store });
        const results = await Promise.all([a.before(context()), b.before(context())]);
        assert.equal(results.filter(r => !r).length, 1);
        assert.equal(store.get().pendingAtomic, '100000');
    });
    test('7: stale or nonce-unbound provider results fail closed even on allow-on-error', async () => {
        const r = req();
        const c = guard(new Client(), {}, { onProviderError: 'allow', provider: { audit: async () => ({
                    verdict: 'allow', url: r.resource, terms_digests: [requirementDigest(r)], issuedAt: 1, expiresAt: 2, nonce: 'old',
                }) } });
        assert.match((await c.before({ selectedRequirements: r, paymentRequired: {} }))?.reason ?? '', /provider_(stale|nonce_mismatch)/);
    });
    test('8: unsupported schemes and network families get explicit reasons', () => {
        assert.deepEqual(evaluate({}, {}, { ...req(), scheme: 'upto' }, {}).reasons, ['scheme_not_supported']);
        assert.deepEqual(evaluate({}, {}, { ...req(), network: 'other:123' }, {}).reasons, ['network_not_supported', 'asset_not_allowed']);
    });
    test('9: before errors fail closed; later after-hook errors retain signed budget', async () => {
        const store = new MemoryStore(), c = guard(new Client(), {}, { store });
        c.onAfterPaymentCreation(async () => { throw Error('after'); });
        await assert.rejects(c.create(context()), /after/);
        assert.equal(c.failureCalls, 1);
        assert.equal(store.get().pendingAtomic, '100000');
    });
    test('expected-price pin blocks tenfold quote inflation below the SDK dollar cap', () => {
        assert.deepEqual(evaluate({ expectedPriceUsd: { 'https://merchant.example': '0.01' } }, {}, req(), {}).reasons, ['expected_price_exceeded']);
    });
});
