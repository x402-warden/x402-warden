// @ts-nocheck
// Regressions from verification/repro; limitations: docs/trust-boundary.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
// Use fetch's actual dependency so its instanceof check recognizes this HTTP client.
import { x402Client, x402HTTPClient } from '@x402/core/client';
import { wrapFetchWithPayment } from '@x402/fetch';
import { guard, MemoryStore, captureRequestUrl } from '../index.js';
const origin = 'https://merchant.example', item = origin + '/item';
const network = 'eip155:8453', payee = '0x' + '11'.repeat(20);
const req = () => ({ scheme: 'exact', network, asset: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', payTo: payee, amount: '100000', maxTimeoutSeconds: 60 });
const quote = (url = item) => ({ x402Version: 2, accepts: [req()], resource: { url } });
function fixture(policy = {}, state, options = {}) {
    let signed = 0;
    const scheme = { scheme: 'exact', async createPaymentPayload(_version, requirements) {
            return { x402Version: 2, payload: { authorization: { from: '0x' + '33'.repeat(20), to: requirements.payTo, value: requirements.amount, nonce: String(++signed), validBefore: String(Math.floor(Date.now() / 1000) + 60) } } };
        }, findDefaultAsset() { return { symbol: 'USDC', decimals: 6, address: req().asset }; } };
    const client = new x402Client().register(network, scheme), http = new x402HTTPClient(client), store = new MemoryStore();
    if (state)
        store.set(state);
    const observedUrls = captureRequestUrl(http);
    const diagnostics = [];
    guard(client, policy, { store, observedUrls, requireObservedUrl: true, onDiagnostic: d => diagnostics.push(d), ...options });
    return { client, http, store, diagnostics, get signed() { return signed; } };
}
async function create(f, q = quote(), url = item) {
    await f.http.handlePaymentRequired(q, url);
    return f.client.createPaymentPayload(q);
}
async function receipt(f, p, settleResponse) {
    return f.client.handlePaymentResponse({ paymentPayload: p, requirements: p.accepted, settleResponse });
}
function occupied(f) { const s = f.store.get(); return ['spentAtomic', 'pendingAtomic', 'unresolvedAtomic'].reduce((n, k) => n + BigInt(s[k] ?? 0), 0n); }
async function attempted(fn) { try {
    await fn();
    return null;
}
catch (e) {
    return e;
} }
for (const mode of ['path', 'exact', 'origin'])
    for (const kind of ['query', 'percent'])
        for (const sellerCeiling of [false, true]) {
            const actual = origin + (kind === 'query' ? '/item?customer=A' : '/%ab');
            const advertised = origin + (kind === 'query' ? '/item' : '/%AB');
            test(`P2.16 observed ceiling ${mode} ${kind} sellerCeiling=${sellerCeiling}`, async () => {
                const f = fixture({ expectedPriceUsd: { [actual]: '0.01', ...(sellerCeiling ? { [advertised]: '0.20' } : {}) } }, undefined, { urlBinding: mode });
                const error = await attempted(() => create(f, quote(advertised), actual));
                assert.match(String(error), /expected_price_exceeded/);
                assert.equal(f.signed, 0);
                assert.equal(occupied(f), 0n);
            });
        }
for (const mode of ['path', 'exact', 'origin'])
    test(`P2.16 signing retains observed ceiling ${mode}`, async () => {
        const actual = item + '?customer=A';
        const f = fixture({ expectedPriceUsd: { [actual]: '0.01' } }, undefined, { urlBinding: mode, requestUrl: actual });
        // Inject a stale preflight allowance to isolate the independent signing check.
        const transaction = f.store.transaction.bind(f.store), reserve = f.store.reserve.bind(f.store);
        let preflight = true;
        f.store.transaction = update => transaction(s => { const result = update(s); return preflight ? { decision: 'allow', reasons: [] } : result; });
        f.store.reserve = (key, amount, ttl, options) => {
            const result = reserve(key, amount, ttl, { ...options, check: () => ({ decision: 'allow', reasons: [] }) });
            preflight = false;
            return result;
        };
        const advertised = mode === 'exact' ? actual : item;
        const error = await attempted(() => create(f, quote(advertised), actual));
        assert.match(String(error), /expected_price_exceeded/);
        assert.equal(f.signed, 0);
        assert.equal(preflight, false, 'test must reach the signing check');
    });
for (const [name, actual, advertised] of [
    ['path', origin + '/premium?customer=A', origin + '/basic'],
    ['query', origin + '/item?customer=A', origin + '/item?customer=B'],
])
    test('BINDING ' + name, async () => {
        const f = fixture();
        const error = await attempted(() => create(f, quote(advertised), actual));
        assert.equal(f.signed, 0, `unsafe: ${name} mismatch produced ${f.signed} signature(s); error=${error}`);
    });
for (const kind of ['method', 'body'])
    test('BINDING ' + kind, { todo: 'Known limitation: docs/trust-boundary.md; method/body not bound (D6)' }, async () => {
        const f = fixture(), q = quote();
        // Explicit seller operation assertions; the SDK exposes only requestUrl to hooks.
        q.resource.method = kind === 'method' ? 'GET' : 'POST';
        q.resource.body = '{"customer":"B"}';
        const actual = { method: 'POST', body: '{"customer":"A"}' };
        let sawActual = false;
        const fetch = wrapFetchWithPayment(async (request) => {
            sawActual = request.method === actual.method && await request.clone().text() === actual.body;
            if (request.headers.has('PAYMENT-SIGNATURE'))
                return new Response('delivered');
            return new Response('{}', { status: 402, headers: { 'PAYMENT-REQUIRED': Buffer.from(JSON.stringify(q)).toString('base64') } });
        }, f.http);
        await attempted(() => fetch(item, actual));
        assert.equal(sawActual, true);
        assert.equal(f.signed, 0, `unsafe: ${kind} mismatch produced ${f.signed} signature(s)`);
    });
test('BINDING observed URL price pin', async () => {
    const actual = origin + '/premium?customer=A', f = fixture({ expectedPriceUsd: { [actual]: '0.01' } });
    await attempted(() => create(f, quote(origin + '/basic'), actual));
    assert.equal(f.signed, 0, 'unsafe: observed URL price pin bypassed');
});
test('BINDING observed URL price history', async () => {
    const actual = origin + '/premium?customer=A', f = fixture({ maxPriceDriftPercent: 0 }, { prices: { [actual]: '10000' } });
    await attempted(() => create(f, quote(origin + '/basic'), actual));
    assert.equal(f.signed, 0, 'unsafe: observed URL price history bypassed');
});
test('BINDING history write uses observed URL', async () => {
    const actual = origin + '/premium?customer=A', f = fixture(), p = await create(f, quote(actual), actual);
    await receipt(f, p, { success: true, transaction: 'fabricated' });
    assert.equal(f.store.get().prices?.[origin + '/basic'], undefined, 'unsafe: advertised URL receives trusted price history');
});
test('CONTROL binding equal URL and cross-origin refusal', async () => {
    const f = fixture();
    await create(f);
    assert.equal(f.signed, 1);
    const g = fixture();
    const error = await attempted(() => create(g, quote('https://foreign.example/item')));
    assert.match(String(error), /resource_origin_mismatch/);
    assert.equal(g.signed, 0);
});
test('CONTROL advertised price and origin payee pins still enforce', async () => {
    const f = fixture({ expectedPriceUsd: { [item]: '0.01' } });
    assert.match(String(await attempted(() => create(f))), /expected_price_exceeded/);
    const g = fixture({ payToPins: { [origin]: '0x' + '22'.repeat(20) } }, undefined, { urlBinding: 'origin' });
    assert.match(String(await attempted(() => create(g, quote(origin + '/basic'), origin + '/premium'))), /payto_drift/);
    assert.equal(f.signed + g.signed, 0);
});
test('CONTROL forged success does not prove delivery', async () => {
    const f = fixture(), p = await create(f);
    await f.client.handlePaymentResponse({ paymentPayload: p, requirements: p.accepted, settleResponse: { success: true }, status: 200, bodyBytes: 0 });
    assert.ok(f.diagnostics.some(d => d.code === 'paid_empty'));
    assert.equal(Object.keys(f.store.get()).some(k => /deliver/i.test(k)), false);
});
test('FORGED SUCCESS official wire empty transaction', async () => {
    const f = fixture(), p = await create(f);
    const header = Buffer.from(JSON.stringify({ success: true, transaction: '', network })).toString('base64');
    await f.http.processPaymentResult(p, name => name === 'PAYMENT-RESPONSE' ? header : null, 200);
    assert.equal(f.store.get().spentAtomic, '100000', 'D7: success always debits');
});
for (const variant of ['nonexistent', 'wrong-network', 'wrong-payee', 'no-hash']) {
    const evidence = { success: true, network, transaction: '0x' + '00'.repeat(32), payTo: payee };
    if (variant === 'wrong-network')
        evidence.network = 'eip155:1';
    if (variant === 'wrong-payee')
        evidence.payTo = '0x' + '22'.repeat(20);
    if (variant === 'no-hash')
        delete evidence.transaction;
    test('FORGED SUCCESS ' + variant, async () => {
        const f = fixture({ maxDailyUsd: '0.1' }), p = await create(f);
        await receipt(f, p, evidence);
        const s = f.store.get();
        assert.deepEqual({ statuses: Object.values(s.reservations).map(r => r.status), pins: s.payToPins ?? {}, prices: s.prices ?? {} }, { statuses: ['spent'], pins: {}, prices: {} }, 'unsafe: unauthenticated success commits settlement and observations');
    });
    test('CONTROL forged success cannot restore budget ' + variant, async () => {
        const f = fixture({ maxDailyUsd: '0.1' }), p = await create(f);
        await receipt(f, p, evidence);
        await receipt(f, p, evidence);
        assert.equal(occupied(f), 100000n);
        const error = await attempted(() => create(f));
        assert.match(String(error), /max_daily/);
        assert.equal(f.signed, 1);
        assert.equal(f.diagnostics.some(d => /^verified|delivered/.test(d.code)), false);
    });
}
for (const field of ['domain', 'uri', 'resources'])
    test('SIWX ORDER ' + field, { todo: 'Known limitation D8: docs/trust-boundary.md' }, async () => {
        const f = fixture({ maxPerCallUsd: '0' }), q = quote(), logins = [];
        q.extensions = { 'sign-in-with-x': { domain: 'merchant.example', uri: item, resources: [item] } };
        q.extensions['sign-in-with-x'][field] = field === 'domain' ? 'foreign.example' : field === 'uri' ? 'https://foreign.example/login' : ['https://foreign.example/premium'];
        // Inert SIWx signer spy: deliberately no upstream validation, to isolate warden's boundary.
        f.http.onPaymentRequired(async (ctx) => { logins.push(structuredClone(ctx.paymentRequired.extensions['sign-in-with-x'])); return { headers: { 'SIGN-IN-WITH-X': 'inert-login-signature' } }; });
        let calls = 0;
        const fetch = wrapFetchWithPayment(async () => ++calls === 1
            ? new Response('{}', { status: 402, headers: { 'PAYMENT-REQUIRED': Buffer.from(JSON.stringify(q)).toString('base64') } })
            : new Response('authenticated'), f.http);
        await fetch(item);
        assert.equal(f.signed, 0);
        assert.equal(Object.keys(f.store.get().reservations ?? {}).length, 0);
        assert.equal(logins.length, 0, `unsafe: foreign ${field} signed before any payment guard check`);
    });
test('LOST RESPONSE RETRY', { todo: 'Known limitation: docs/holds.md; retry is a fresh authorization' }, async () => {
    const f = fixture({ maxDailyUsd: '0.3' }), nonces = [];
    const fetch = wrapFetchWithPayment(async (request) => {
        if (!request.headers.has('PAYMENT-SIGNATURE'))
            return new Response('{}', { status: 402, headers: { 'PAYMENT-REQUIRED': Buffer.from(JSON.stringify(quote())).toString('base64') } });
        nonces.push(JSON.parse(Buffer.from(request.headers.get('PAYMENT-SIGNATURE'), 'base64')).payload.authorization.nonce);
        throw Error('simulated lost response after seller accepts authorization');
    }, f.http);
    assert.match(String(await attempted(() => fetch(item))), /lost response/);
    assert.equal(occupied(f), 100000n);
    const first = Object.keys(f.store.get().reservations)[0];
    await attempted(() => fetch(item));
    assert.equal(f.store.get().reservations[first].status === 'spent', false);
    assert.equal(new Set(nonces).size, nonces.length);
    assert.equal(f.signed, 1, `unsafe: ${f.signed} authorizations, nonces=${nonces}, occupied=${occupied(f)}`);
});
for (const [mode, actual, advertised, blocked] of [
    ['path', origin + '/premium', origin + '/basic', true],
    ['origin', origin + '/premium', origin + '/basic', false],
    ['path', item + '?a=1', item, false],
    ['exact', item + '?a=1', item, true],
    ['path', item + '?a=1', item + '?a=2', true],
    ['exact', item + '?a=1', item + '?a=1', false],
    ['path', origin + '/a/../%ab', origin + '/%AB', false],
])
    test('D6 mode ' + mode + ' ' + actual + ' ' + advertised, async () => {
        const f = fixture({}, undefined, { urlBinding: mode });
        const e = await attempted(() => create(f, quote(advertised), actual));
        assert.equal(f.signed, blocked ? 0 : 1);
        if (blocked)
            assert.match(String(e), /resource_path_mismatch/);
    });
for (const value of ['unknown', null, 0, 'PATH'])
    test('D6 invalid option rejected ' + value, () => assert.throws(() => fixture({}, undefined, { urlBinding: value }), /urlBinding/));
for (const transaction of ['', undefined, '0x' + '00'.repeat(32), '1'.repeat(88), 'fabricated', 123, {}, [], '0x' + 'ab'.repeat(32) + '\n'])
    test('D7 unverified ' + transaction, async () => {
        const f = fixture(), p = await create(f);
        await receipt(f, p, { success: true, transaction });
        assert.equal(f.store.get().spentAtomic, '100000');
        assert.deepEqual(f.store.get().prices ?? {}, {});
        assert.deepEqual(f.store.get().payToPins ?? {}, {});
        assert.ok(f.diagnostics.some(d => d.code === 'receipt_unverified'));
    });
test('D6 trusted learning is path scoped', async () => {
    const f = fixture({ maxPriceDriftPercent: 0 }), p = await create(f, quote(item), item + '?unbound=1');
    await receipt(f, p, { success: true, transaction: '0x' + 'ab'.repeat(32) });
    assert.equal(f.store.get().prices[item], '100000');
    assert.equal(f.store.get().payToPins[item], payee);
    const other = quote(origin + '/other');
    other.accepts[0].amount = '200000';
    other.accepts[0].payTo = '0x' + '22'.repeat(20);
    assert.equal(await attempted(() => create(f, other, origin + '/other')), null);
    const inflated = quote(item);
    inflated.accepts[0].amount = '200000';
    assert.match(String(await attempted(() => create(f, inflated, item))), /price_drift/);
    const changed = quote(item);
    changed.accepts[0].payTo = '0x' + '22'.repeat(20);
    assert.match(String(await attempted(() => create(f, changed, item))), /payto_drift/);
});
test('D6 legacy full URL history remains enforced after binding normalization', async () => {
    const resource = item + '#fragment';
    const f = fixture({ maxPriceDriftPercent: 0 }, { prices: { [resource]: '10000' } });
    assert.match(String(await attempted(() => create(f, quote(resource), item))), /price_drift/);
    assert.equal(f.signed, 0);
});
