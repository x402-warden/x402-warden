import { blockMessage } from '../src/reasons.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { secp256k1 } from '@noble/curves/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex } from '@noble/hashes/utils';
import { evaluate, guard, SignedAuditProvider, ProviderError, requirementDigest, resultPayload, personalHash, quoteId } from './core-only.js';
const vectors = (name) => JSON.parse(readFileSync(new URL('../../../../spec/policy/vectors/' + name + '.json', import.meta.url), 'utf8'));
for (const v of vectors('digests'))
    test(v.name, () => assert.equal(requirementDigest(v.requirements), v.expected));
for (const v of vectors('decisions'))
    test(v.name, () => assert.deepEqual(evaluate(v.policy, v.state, v.requirements, v.paymentRequired, v.observedUrl, v.nowSeconds, v.urlBinding), v.expected));
for (const v of vectors('quote-ids'))
    test('stable quote ID parity', () => assert.equal(quoteId(v.requirements, v.paymentRequired), v.expected));
for (const v of vectors('origin-normalization'))
    test('origin normalization: ' + v.name, () => {
        if (v.expected === null)
            assert.throws(() => quoteId({ ...vectors('decisions')[0].requirements, resource: v.input }));
        else {
            const url = new URL(v.input);
            assert.equal(url.href, v.expected.url);
            assert.equal(url.origin, v.expected.origin);
            assert.equal(quoteId({ ...vectors('decisions')[0].requirements, resource: v.input }), quoteId({ ...vectors('decisions')[0].requirements, resource: v.expected.url }));
        }
    });
for (const v of vectors('result-payloads'))
    test('Python result payload parity', () => assert.equal(resultPayload(v.result), v.expected));
const req = vectors('decisions')[0].requirements;
test('invalid drift percentages fail closed even without price history', () => {
    for (const p of [NaN, Infinity, -Infinity, -0.07, 0.00001, 1e-7, '0.07', null]) {
        assert.deepEqual(evaluate({ maxPriceDriftPercent: p }, {}, req, {}), { decision: 'block', reasons: ['check_error'] });
    }
});
test('drift decimal comparison supports scientific notation and large atomic amounts', () => {
    const resource = req.resource;
    assert.deepEqual(evaluate({ maxPriceDriftPercent: 1e21 }, { prices: { [resource]: '1' } }, req, {}), { decision: 'allow', reasons: [] });
    const previous = 9007199254740993000000n;
    const limit = previous * 10007n / 10000n;
    for (const [cost, reasons] of [[limit, []], [limit + 1n, ['price_drift']]]) {
        assert.deepEqual(evaluate({ maxPriceDriftPercent: 0.07 }, { prices: { [resource]: String(previous) } }, { ...req, amount: String(cost) }, {}), { decision: reasons.length ? 'block' : 'allow', reasons });
    }
});
import { UpstreamHookOrderDouble as Client } from './upstream-hook-order-double.js';
const ctx = { paymentRequired: {}, selectedRequirements: req };
test('evaluate includes pending spend without mutating state', () => {
    const state = Object.freeze({ spentAtomic: '0', pendingAtomic: '100000' });
    assert.deepEqual(evaluate({ maxDailyUsd: '0.1' }, state, req, {}), { decision: 'block', reasons: ['max_daily'] });
    assert.equal(state.pendingAtomic, '100000');
});
test('thrown checks and stores fail closed', async () => {
    const policy = { get maxPerCallUsd() { throw Error('boom'); } };
    assert.deepEqual(evaluate(policy, {}, req, {}), { decision: 'block', reasons: ['check_error'] });
    const c = guard(new Client(), {}, { store: { get() { throw Error(); }, set() { }, transaction() { throw Error(); }, reserve() { throw Error(); } } });
    assert.deepEqual(await c.before(ctx), { abort: true, reason: blockMessage('check_error') });
});
test('provider block, digest mismatch, and configurable outages', async () => {
    for (const [audit, expected] of [
        [{ verdict: 'block', terms_digests: [requirementDigest(req)] }, 'provider_block'],
        [{ verdict: 'allow', terms_digests: [] }, 'provider_terms_mismatch'],
    ]) {
        const c = guard(new Client(), {}, { provider: { audit: async (_url, _req, challenge) => ({ ...audit, terms_digests: [...audit.terms_digests], url: req.resource, nonce: challenge.nonce, issuedAt: challenge.now, expiresAt: challenge.now + 60 }) } });
        assert.deepEqual(await c.before(ctx), { abort: true, reason: blockMessage(expected) });
    }
    for (const mode of ['block', 'allow']) {
        const c = guard(new Client(), {}, { provider: { audit: async () => { throw Error('offline'); } }, onProviderError: mode });
        assert.deepEqual(await c.before(ctx), mode === 'block' ? { abort: true, reason: blockMessage('provider_error') } : undefined);
    }
});
test('provider partner key validation, authorization header, and payment errors', async () => {
    for (const apiKey of ['', 'pk_short', 'pk_' + 'A'.repeat(64), 'sk_' + 'a'.repeat(64)])
        assert.throws(() => new SignedAuditProvider('https://audit.example', [], { apiKey }), /invalid provider apiKey/);
    const apiKey = 'pk_' + 'a'.repeat(64);
    const fakeFetch = async (_input, init) => {
        assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer ' + apiKey);
        return new Response('', { status: 402 });
    };
    const provider = new SignedAuditProvider('https://audit.example', [], { apiKey, fetcher: fakeFetch });
    await assert.rejects(provider.audit(String(req.resource), req), error => error instanceof ProviderError && error.message === 'provider requires payment or apiKey');
    for (const mode of ['block', 'allow']) {
        const c = guard(new Client(), {}, { provider, onProviderError: mode });
        assert.deepEqual(await c.before(ctx), mode === 'block' ? { abort: true, reason: blockMessage('provider_error') } : undefined);
    }
});
test('injected paying fetch needs no API key', async () => {
    const fakeFetch = async (_input, init) => {
        assert.equal(new Headers(init?.headers).has('Authorization'), false);
        return new Response('', { status: 402 });
    };
    await assert.rejects(new SignedAuditProvider('https://audit.example', [], fakeFetch).audit(String(req.resource), req), ProviderError);
});
test('Signed audit EIP-191 signature, URL/terms binding, tamper rejection despite allow-on-error', async () => {
    const key = new Uint8Array(32);
    key[31] = 7;
    const pub = secp256k1.getPublicKey(key, false);
    const signer = '0x' + bytesToHex(keccak_256(pub.slice(1)).slice(-20));
    const result = { ...vectors('result-payloads')[0].result, issuedAt: 1700000000, expiresAt: 1700000060, nonce: 'test-nonce' };
    const challenge = { nonce: 'test-nonce', now: 1700000000 };
    const sign = () => {
        const sig = secp256k1.sign(personalHash(resultPayload(result)), key);
        result.signature = '0x' + sig.toCompactHex() + (27 + sig.recovery).toString(16).padStart(2, '0');
    };
    sign();
    const fakeFetch = async (input, init) => {
        assert.equal(new URL(String(input)).searchParams.get('url'), req.resource);
        assert.equal(init?.method, 'GET');
        return new Response(JSON.stringify(result), { status: 200 });
    };
    const provider = new SignedAuditProvider('https://audit.example', [signer], fakeFetch);
    assert.equal((await provider.audit(String(req.resource), req, challenge)).verdict, 'allow');
    await assert.rejects(provider.audit(String(req.resource), { ...req, maxTimeoutSeconds: 61 }, challenge));
    await assert.rejects(new SignedAuditProvider('https://audit.example', ['0x' + '00'.repeat(20)], fakeFetch).audit(String(req.resource), req, challenge));
    result.risk = 99;
    await assert.rejects(provider.audit(String(req.resource), req, challenge));
    const c = guard(new Client(), {}, { provider, onProviderError: 'allow' });
    assert.deepEqual(await c.before(ctx), { abort: true, reason: blockMessage('provider_error') });
    sign();
    assert.equal((await provider.audit(String(req.resource), req, challenge)).risk, 99);
});
test('provider receives resource default exactly as Python (explicit null is preserved)', async () => {
    const withoutResource = { ...req };
    delete withoutResource.resource;
    const c = guard(new Client(), {}, { provider: { audit: async (_url, effective, challenge) => {
                assert.deepEqual(effective.resource, { url: req.resource });
                return { verdict: 'allow', terms_digests: [requirementDigest(effective)], url: _url, nonce: challenge.nonce, issuedAt: challenge.now, expiresAt: challenge.now + 60 };
            } } });
    assert.equal(await c.before({ selectedRequirements: withoutResource, paymentRequired: { resource: { url: req.resource } } }), undefined);
    assert.equal((await c.before({ selectedRequirements: { ...req, resource: null }, paymentRequired: { resource: req.resource } }))?.abort, true);
});
