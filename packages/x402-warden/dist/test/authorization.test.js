import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guard, MemoryStore, FileStore, authorizationId, reconcileReservations, recordSettlement, recordPaymentFailure, resolveReservation } from './core-only.js';
import { UpstreamHookOrderDouble as Client } from './upstream-hook-order-double.js';
import { createHash } from 'node:crypto';
import { canonical } from '../spec.js';
const at = 1794484800000;
const req = { scheme: 'exact', network: 'eip155:8453', asset: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', payTo: '0x' + '11'.repeat(20), amount: '100000', maxTimeoutSeconds: 60, resource: 'https://merchant.example/item' };
const ctx = () => ({ selectedRequirements: { ...req }, paymentRequired: {} });
for (const approved of [false, true])
    for (const boundary of ['reservation', 'signing'])
        for (const change of ['timeout', 'metadata'])
            test(`legacy migrated cancel unknown blocks replacement: approved=${approved} boundary=${boundary} change=${change}`, async () => {
                let signs = 0;
                class BoundaryClient extends Client {
                    registeredClientSchemes = new Map([['eip155:8453', new Map([['exact', { createPaymentPayload: async () => {
                                            const p = signed();
                                            p.payload.authorization.nonce = String(++signs);
                                            return p;
                                        } }]])]]);
                    async createPaymentPayload(terms = { ...req }) { return this.create({ selectedRequirements: terms, paymentRequired: {} }, () => this.registeredClientSchemes.get('eip155:8453').get('exact').createPaymentPayload()); }
                }
                const store = new MemoryStore(), now = () => new Date(at), c = guard(new BoundaryClient(), {}, { store, now });
                const p = await c.createPaymentPayload(), state = store.get(), r = Object.values(state.reservations)[0];
                const originalIntent = r.intentId;
                r.authorizationId = 'auth:v2:' + createHash('sha256').update(canonical(p)).digest('hex');
                delete r.intentId;
                if (!approved)
                    delete r.approvedTerms;
                store.set(state);
                await c.response({ requirements: { ...req }, paymentPayload: p });
                assert.equal(Object.values(store.get().reservations)[0].intentId, approved ? originalIntent : undefined);
                const cancel = () => recordPaymentFailure(store, authorizationId(p), { phase: 'cancel', code: 'timeout' }, now);
                if (boundary === 'reservation')
                    await cancel();
                else
                    c.onBeforePaymentCreation(async () => { await cancel(); });
                const replacement = { ...req, ...(change === 'timeout' ? { maxTimeoutSeconds: 120 } : { extra: { name: 'USDC' } }) };
                await assert.rejects(c.createPaymentPayload(replacement), /cancel_outcome_unknown/);
                assert.equal(signs, 1);
                assert.equal(store.get().unresolvedAtomic, '100000');
                assert.equal(store.get().pendingAtomic, '0');
                await resolveReservation(store, authorizationId(p), 'not_debited', { source: 'operator', note: 'final outcome checked', resolvedBy: 'operator:alice', evidenceSource: 'chain:local-node', observedAt: at - 1000 }, now);
                const restarted = guard(new BoundaryClient(), {}, { store, now });
                await restarted.createPaymentPayload(replacement);
                assert.equal(signs, 2);
            });
function signed(permit = false) {
    const a = { from: '0x' + '33'.repeat(20), nonce: '0x01' };
    return { accepted: { ...req }, payload: { signature: '0x01', ...(permit ?
                { permit2Authorization: { ...a, permitted: { token: req.asset, amount: req.amount }, spender: '0x' + '44'.repeat(20), deadline: String(at / 1000 + 300), witness: { to: req.payTo, validAfter: '0' } } } :
                { authorization: { ...a, to: req.payTo, value: req.amount, validBefore: String(at / 1000 + 300) } }) } };
}
for (const permit of [false, true])
    for (const field of ['payee', 'amount', 'asset', 'network', 'expiry'])
        test(`signed fields: permit=${permit} ${field} rejects and retains`, async () => {
            let time = at;
            const store = new MemoryStore();
            const c = guard(new Client(), { maxDailyUsd: '0.1', releaseUnresolvedAfterExpiry: true }, { store, now: () => new Date(time) });
            const p = signed(permit), a = p.payload.authorization ?? p.payload.permit2Authorization;
            if (field === 'payee') {
                if (permit)
                    a.witness.to = '0x' + '55'.repeat(20);
                else
                    a.to = '0x' + '55'.repeat(20);
            }
            if (field === 'amount') {
                if (permit)
                    a.permitted.amount = '999999';
                else
                    a.value = '999999';
            }
            if (field === 'asset')
                p.accepted.asset = '0x' + '55'.repeat(20);
            if (field === 'network')
                p.accepted.network = 'eip155:1';
            if (field === 'expiry')
                a[permit ? 'deadline' : 'validBefore'] = String(at / 1000 + 301);
            await assert.rejects(c.create(ctx(), async () => p), /authorization_terms_mismatch|authorization_window_too_long/);
            const r = Object.values(store.get().reservations)[0];
            assert.equal(r.authorizationId, authorizationId(p));
            assert.ok(r.authorizationError);
            time += 3600000;
            await reconcileReservations(store, () => new Date(time));
            assert.equal(BigInt(store.get().unresolvedAtomic ?? '0') + BigInt(store.get().pendingAtomic ?? '0'), 100000n);
            assert.match((await c.before(ctx())).reason, /max_daily/);
        });
for (const permit of [false, true])
    test(`scheme identity: permit=${permit} survives envelopes, restart, replay`, async () => {
        const dir = await mkdtemp(join(tmpdir(), 'warden-auth-')), path = join(dir, 'ledger.json');
        try {
            const store = new FileStore(path), now = () => new Date(at), p = signed(permit);
            const c = guard(new Client(), { maxDailyUsd: '1' }, { store, now });
            await c.create(ctx(), async () => p);
            const other = structuredClone(p);
            other.extensions = { unrelated: 'changed' };
            other.payload.signature = '0xdeadbeef';
            const a = other.payload.authorization ?? other.payload.permit2Authorization;
            a.nonce = '0001';
            if (permit)
                a.witness.validAfter = 0;
            assert.equal(authorizationId(p), authorizationId(other));
            const restartedStore = new FileStore(path), restarted = guard(new Client(), { maxDailyUsd: '1' }, { store: restartedStore, now });
            await assert.rejects(restarted.create(ctx(), async () => other), /authorization replay/);
            assert.equal((await restartedStore.get()).pendingAtomic, '100000');
            for (const payload of [p, other, p])
                await restarted.response({ requirements: { ...req }, paymentPayload: payload, settleResponse: { success: true, transaction: 'tx' } });
            assert.equal((await restartedStore.get()).spentAtomic, '100000');
            assert.equal((await restartedStore.get()).pendingAtomic, '0');
            await recordSettlement(restartedStore, authorizationId(other), { final: true, success: true, transaction: 'tx' }, now);
            assert.equal((await restartedStore.get()).spentAtomic, '100000');
        }
        finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
test('ceiling uses reserve time even if signing clock advances', async () => {
    let time = at;
    const store = new MemoryStore(), c = guard(new Client(), {}, { store, now: () => new Date(time) });
    const p = signed();
    p.payload.authorization.validBefore = String(at / 1000 + 301);
    await assert.rejects(c.create(ctx(), async () => { time += 120000; return p; }), /authorization_window_too_long/);
    assert.equal(Object.values(store.get().reservations)[0].reservedAt, at);
});
for (const receipt of [false, true])
    test('legacy identity migration retains aliases and debit: ' + receipt, async () => {
        const store = new MemoryStore(), now = () => new Date(at), p = signed();
        const c = guard(new Client(), {}, { store, now });
        await c.create(ctx(), async () => p);
        if (receipt)
            await recordSettlement(store, authorizationId(p), { final: true, success: true }, now);
        const state = store.get(), r = Object.values(state.reservations)[0];
        const legacy = 'auth:v2:' + createHash('sha256').update(canonical(p)).digest('hex');
        r.authorizationId = legacy;
        delete r.approvedTerms;
        store.set(state);
        if (!receipt)
            assert.match((await c.before(ctx())).reason, /authorization_identity_unavailable/);
        await c.response({ requirements: { ...req }, paymentPayload: p });
        assert.equal(Object.values(store.get().reservations)[0].legacyAuthorizationId, legacy);
        const other = structuredClone(p);
        other.payload.signature = 'different';
        other.extensions = { another: 'envelope' };
        await assert.rejects(c.create(ctx(), async () => other), /authorization replay/);
        for (const payload of [p, other])
            await c.response({ requirements: { ...req }, paymentPayload: payload, settleResponse: { success: true } });
        await recordSettlement(store, legacy, { final: true, success: true }, now);
        assert.equal(store.get().spentAtomic, '100000');
        assert.equal(store.get().pendingAtomic, '0');
    });
for (const permit of [false, true])
    for (const seconds of [60, 61])
        test(`custom ceiling: permit=${permit} duration=${seconds}`, async () => {
            const store = new MemoryStore(), c = guard(new Client(), { maxAuthorizationSeconds: 60 }, { store, now: () => new Date(at) });
            const p = signed(permit), a = p.payload.authorization ?? p.payload.permit2Authorization;
            a[permit ? 'deadline' : 'validBefore'] = String(at / 1000 + seconds);
            const creation = c.create(ctx(), async () => p);
            if (seconds === 60)
                await creation;
            else
                await assert.rejects(creation, /authorization_window_too_long/);
            assert.equal(Object.values(store.get().reservations)[0].authorizationLimitSeconds, 60);
        });
for (const field of ['payee', 'expiry'])
    test('invalid signature cannot refund by reusing an existing nonce: ' + field, async () => {
        const store = new MemoryStore(), c = guard(new Client(), {}, { store, now: () => new Date(at) });
        const p = signed();
        await c.create(ctx(), async () => p);
        const invalid = structuredClone(p);
        if (field === 'payee')
            invalid.payload.authorization.to = '0x' + '55'.repeat(20);
        else
            invalid.payload.authorization.validBefore = String(at / 1000 + 301);
        await assert.rejects(c.create(ctx(), async () => invalid), /authorization_terms_mismatch|authorization_window_too_long/);
        assert.equal(store.get().pendingAtomic, '200000');
        assert.equal(Object.values(store.get().reservations).filter(r => r.authorizationError).length, 1);
    });
test('cancel failure between reserve and signer blocks replacement before signing', async () => {
    let signs = 0;
    class BoundaryClient extends Client {
        registeredClientSchemes = new Map([['eip155:8453', new Map([['exact', { createPaymentPayload: async () => { signs++; return signed(); } }]])]]);
        async createPaymentPayload() { return this.create(ctx(), () => this.registeredClientSchemes.get('eip155:8453').get('exact').createPaymentPayload()); }
    }
    const store = new MemoryStore(), c = guard(new BoundaryClient(), {}, { store, now: () => new Date(at) });
    const p = await c.createPaymentPayload();
    c.onBeforePaymentCreation(async () => { await recordPaymentFailure(store, authorizationId(p), { phase: 'cancel', code: 'timeout' }, new Date(at)); });
    await assert.rejects(c.createPaymentPayload(), /cancel_outcome_unknown/);
    assert.equal(signs, 1);
    assert.equal(store.get().unresolvedAtomic, '100000');
    assert.equal(store.get().pendingAtomic, '0');
});
for (const field of ['valid', 'payee', 'amount', 'network', 'scheme', 'asset'])
    test('v1 EIP-3009 reserved terms and accounting: ' + field, async () => {
        let time = at;
        const store = new MemoryStore(), c = guard(new Client(), { releaseUnresolvedAfterExpiry: true }, { store, now: () => new Date(time) });
        const p = { x402Version: 1, scheme: req.scheme, network: req.network, payload: signed().payload };
        if (field === 'payee')
            p.payload.authorization.to = '0x' + '55'.repeat(20);
        if (field === 'amount')
            p.payload.authorization.value = '999999';
        if (field === 'network')
            p.network = 'eip155:1';
        if (field === 'scheme')
            p.scheme = 'other';
        if (field === 'asset')
            p.domain = { verifyingContract: '0x' + '55'.repeat(20) };
        if (field === 'valid') {
            await c.create(ctx(), async () => p);
            assert.equal(store.get().pendingAtomic, '100000');
            assert.equal(Object.values(store.get().reservations)[0].authorizationError, undefined);
            await recordSettlement(store, authorizationId(p), { final: true, success: true }, () => new Date(time));
            assert.equal(store.get().pendingAtomic, '0');
            assert.equal(store.get().spentAtomic, '100000');
        }
        else {
            await assert.rejects(c.create(ctx(), async () => p), /authorization_terms_mismatch/);
            time += 3600000;
            await reconcileReservations(store, () => new Date(time));
            assert.equal(BigInt(store.get().pendingAtomic ?? '0') + BigInt(store.get().unresolvedAtomic ?? '0'), 100000n);
            assert.equal(Object.values(store.get().reservations)[0].authorizationError, 'authorization_terms_mismatch');
        }
    });
for (const kind of ['opaque-evm', 'solana', 'spent', 'released', 'uncertain', 'unresolved'])
    test('legacy migration barrier scope: ' + kind, async () => {
        const store = new MemoryStore(), now = () => new Date(at);
        const terms = kind === 'solana' ? { ...req, network: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', asset: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', payTo: '11111111111111111111111111111111' } : { ...req };
        const status = kind === 'spent' ? 'spent' : kind === 'released' ? 'released' : kind === 'unresolved' ? 'unresolved' : 'uncertain';
        const blocked = kind === 'uncertain' || kind === 'unresolved';
        store.set({ day: new Date(at).toISOString().slice(0, 10), pendingAtomic: status === 'uncertain' ? '100000' : '0', unresolvedAtomic: status === 'unresolved' ? '100000' : '0', spentAtomic: status === 'spent' ? '100000' : '0', reservations: { old: { key: 'old', quoteId: 'old', amount: req.amount, status, signatureState: 'signed', authorizationId: 'auth:v2:old', expiresAt: kind.startsWith('opaque') || kind === 'solana' ? Number.MAX_SAFE_INTEGER : at + 300000, url: req.resource, payTo: terms.payTo } } });
        const c = guard(new Client(), {}, { store, now });
        let signs = 0;
        const creation = c.create({ selectedRequirements: terms, paymentRequired: {} }, async () => { signs++; return { accepted: { ...terms }, payload: { transaction: 'new' } }; });
        if (blocked) {
            await assert.rejects(creation, /authorization_identity_unavailable/);
            assert.equal(signs, 0);
        }
        else {
            await creation;
            assert.equal(signs, 1);
            assert.equal(store.get().pendingAtomic, status === 'uncertain' ? '200000' : '100000');
        }
    });
// P2.07: approved transfer method cannot be replaced by a different signed shape.
for (const permit of [false, true])
    test(`transfer method mismatch permit=${permit} refuses and retains`, async () => {
        const store = new MemoryStore(), c = guard(new Client(), {}, { store, now: () => new Date(at) });
        const context = ctx();
        context.selectedRequirements = { ...req, extra: { assetTransferMethod: permit ? 'eip3009' : 'permit2' } };
        await assert.rejects(c.create(context, async () => signed(permit)), /authorization_terms_mismatch/);
        assert.equal(store.get().pendingAtomic, '100000');
        const r = Object.values(store.get().reservations)[0];
        assert.equal(r.status, 'uncertain');
        assert.equal(r.authorizationError, 'authorization_terms_mismatch');
    });
for (const version of [0, 1])
    test(`Solana message v${version} guard boundary and hold`, async () => {
        const sol = { ...req, network: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', asset: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', payTo: '11111111111111111111111111111111' };
        const transaction = Buffer.concat([Buffer.from([1]), Buffer.alloc(64), Buffer.from([128 + version, 1, 0, 0]), Buffer.alloc(64)]).toString('base64');
        const store = new MemoryStore(), c = guard(new Client(), {}, { store, now: () => new Date(at) });
        const pending = c.create({ selectedRequirements: sol, paymentRequired: {} }, async () => ({ x402Version: 2, accepted: sol, payload: { transaction } }));
        if (version === 1)
            await assert.rejects(pending, /solana_transaction_version_not_supported/);
        else
            await pending;
        assert.equal(store.get().pendingAtomic, '100000');
        assert.equal(Object.values(store.get().reservations)[0].status, 'uncertain');
    });
