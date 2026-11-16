import { blockMessage } from '../src/reasons.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as api from './core-only.js';
import { UpstreamHookOrderDouble as Client } from './upstream-hook-order-double.js';
const req = () => ({ scheme: 'exact', network: 'eip155:8453',
    asset: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', payTo: '0x' + '11'.repeat(20),
    amount: '100000', maxTimeoutSeconds: 60, resource: 'https://merchant.example/item' });
const ctx = () => ({ selectedRequirements: req(), paymentRequired: {} });
const start = Date.parse('2026-11-11T23:59:30Z');
const signed = () => ({ accepted: req(), payload: { authorization: { from: '0x' + '33'.repeat(20), to: String(req().payTo), value: String(req().amount), nonce: 'round3', validBefore: String(start / 1000 + 60) } } });
test('round3 FileStore contention samples the clock after midnight settlement commits', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'warden-midnight-'));
    try {
        const path = join(dir, 'ledger.json');
        let time = start, entered, locked, proceed;
        const waiting = new Promise(resolve => { entered = resolve; });
        const holdingLock = new Promise(resolve => { locked = resolve; });
        const releaseWriter = new Promise(resolve => { proceed = resolve; });
        class SettlementWriter extends api.FileStore {
            async get() { locked(); await releaseWriter; return super.get(); }
        }
        class ContendedStore extends api.FileStore {
            reserve(...args) { entered(); return super.reserve(...args); }
        }
        await new api.FileStore(path).set({ day: '2026-11-11', spentAtomic: '0', pendingAtomic: '0',
            reservations: { settled: { key: 'settled', quoteId: 'old', amount: '100000', expiresAt: start,
                    url: req().resource, payTo: req().payTo, status: 'released' } } });
        let settlement;
        const store = new ContendedStore(path);
        const guarded = api.guard(new Client(), { maxDailyUsd: '0.1' }, { store, now: () => new Date(time), provider: {
                audit: async (url, requirements, challenge) => {
                    settlement = api.recordSettlement(new SettlementWriter(path), 'settled', { final: true, success: true }, () => new Date(time));
                    await holdingLock;
                    return { verdict: 'allow', url, terms_digests: [api.requirementDigest(requirements)],
                        nonce: challenge.nonce, issuedAt: challenge.now, expiresAt: challenge.now + 120 };
                },
            } });
        const pending = guarded.before(ctx());
        await waiting;
        time = Date.parse('2026-11-12T00:00:01Z');
        proceed();
        await settlement;
        assert.equal((await pending)?.reason, blockMessage('max_daily'));
        assert.equal((await store.get()).spentAtomic, '100000');
        assert.equal((await store.get()).day, '2026-11-12');
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});
for (const kind of ['memory', 'file'])
    test(`round3 ${kind} rejects backward ledger days without erasing totals`, async () => {
        const dir = await mkdtemp(join(tmpdir(), 'warden-backward-'));
        try {
            const store = kind === 'memory' ? new api.MemoryStore() : new api.FileStore(join(dir, 'ledger.json'));
            const state = { day: '2026-11-12', spentAtomic: '100000', pendingAtomic: '0' };
            await store.set(state);
            await assert.rejects(async () => store.reserve('stale', '100000', 60000, { now: start,
                reservation: { quoteId: 'q', url: req().resource, payTo: req().payTo }, check: () => ({ decision: 'allow', reasons: [] }) }));
            assert.deepEqual(await store.get(), { ...state, schemaVersion: 1 });
        }
        finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
test('round3 signed missing receipt remains occupied after expiry and multiple day rollovers', async () => {
    let time = start;
    const store = new api.MemoryStore(), c = api.guard(new Client(), { maxDailyUsd: '0.1' }, { store, now: () => new Date(time) });
    await c.create(ctx(), async () => signed());
    time += 61000;
    assert.equal((await c.before(ctx()))?.reason, blockMessage('max_daily'));
    assert.equal(store.get().unresolvedAtomic, '100000');
    assert.equal(store.get().pendingAtomic, '0');
    time += 3 * 86400000;
    assert.equal((await c.before(ctx()))?.reason, blockMessage('max_daily'));
    assert.equal(store.get().unresolvedAtomic, '100000');
});
test('round3 list and trusted resolve deduplicate both outcomes', async () => {
    const { listUnresolvedReservations, resolveReservation } = api;
    assert.equal(typeof listUnresolvedReservations, 'function');
    assert.equal(typeof resolveReservation, 'function');
    for (const outcome of ['debited', 'not_debited']) {
        const store = new api.MemoryStore(), c = api.guard(new Client(), {}, { store, now: () => new Date(start) });
        const p = await c.create(ctx(), async () => signed());
        const clock = () => new Date(start + 61000);
        const entries = await listUnresolvedReservations(store, clock);
        assert.equal(entries.length, 1);
        assert.equal(entries[0].reason, 'prior_day_unresolved');
        await resolveReservation(store, entries[0].key, outcome, { source: 'operator', note: 'test final evidence' }, clock);
        await resolveReservation(store, entries[0].key, outcome, { source: 'operator', note: 'test final evidence' }, clock);
        assert.equal(store.get().unresolvedAtomic, '0');
        assert.equal(store.get().spentAtomic, outcome === 'debited' ? '100000' : '0');
        assert.equal((await listUnresolvedReservations(store, clock)).length, 0);
        if (outcome === 'debited') {
            await api.recordSettlement(store, api.authorizationId(p), { final: true, success: true }, clock());
            assert.equal(store.get().spentAtomic, '100000');
        }
    }
});
test('round3 weaker expiry release requires explicit boolean policy opt-in', async () => {
    let time = start;
    const store = new api.MemoryStore(), c = api.guard(new Client(), { maxDailyUsd: '0.1', releaseUnresolvedAfterExpiry: true }, { store, now: () => new Date(time) });
    await c.create(ctx(), async () => signed());
    time += 61000;
    assert.equal(await c.before(ctx()), undefined);
    assert.deepEqual(api.evaluate({ releaseUnresolvedAfterExpiry: 'true' }, {}, req(), {}).reasons, ['check_error']);
});
test('round3 evaluator includes unresolved budget independently from pending', () => {
    assert.deepEqual(api.evaluate({ maxDailyUsd: '0.1' }, { unresolvedAtomic: '100000' }, req(), {}), { decision: 'block', reasons: ['max_daily'] });
});
test('round3 initializing an undated ledger preserves existing spend', async () => {
    const store = new api.MemoryStore();
    store.set({ spentAtomic: '100000' });
    const c = api.guard(new Client(), { maxDailyUsd: '0.1' }, { store, now: () => new Date(start) });
    assert.equal((await c.before(ctx()))?.reason, blockMessage('max_daily'));
    assert.equal(store.get().spentAtomic, '100000');
});
test('round3 same-day expiry exposes a reason and no-debit resolution restores capacity', async () => {
    let time = start - 3600000;
    const store = new api.MemoryStore(), c = api.guard(new Client(), { maxDailyUsd: '0.1' }, { store, now: () => new Date(time) });
    await c.create(ctx(), async () => ({ accepted: req(), payload: { authorization: { from: '0x' + '33'.repeat(20), to: String(req().payTo), value: String(req().amount), nonce: 'fixture', validBefore: String(time / 1000 + 60) } } }));
    time += 61000;
    const [r] = await api.listUnresolvedReservations(store, () => new Date(time));
    assert.equal(r.reason, 'authorization_expired_unresolved');
    assert.equal((await c.before(ctx()))?.reason, blockMessage('max_daily'));
    await api.resolveReservation(store, r.key, 'not_debited', { source: 'operator', note: 'test final evidence' }, () => new Date(time));
    assert.equal(await c.before(ctx()), undefined);
});
test('round3 FileStore unresolved inspection and resolution persist across restarts', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'warden-resolve-'));
    try {
        const path = join(dir, 'ledger.json');
        const c = api.guard(new Client(), {}, { store: new api.FileStore(path), now: () => new Date(start) });
        const p = await c.create(ctx(), async () => signed());
        const clock = () => new Date(start + 61000);
        const [r] = await api.listUnresolvedReservations(new api.FileStore(path), clock);
        assert.equal(r.authorizationId, api.authorizationId(p));
        r.amount = '1'; // inspection snapshots cannot mutate durable amounts
        await api.resolveReservation(new api.FileStore(path), r.key, 'debited', { source: 'operator', note: 'test final evidence' }, clock);
        await api.resolveReservation(new api.FileStore(path), r.key, 'debited', { source: 'operator', note: 'test final evidence' }, clock);
        const state = await new api.FileStore(path).get();
        assert.equal(state.spentAtomic, '100000');
        assert.equal(state.unresolvedAtomic, '0');
        assert.equal(state.reservations[r.key].reason, undefined);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});
test('round3 another guard cannot opt old signed reservations into expiry refunds', async () => {
    const store = new api.MemoryStore();
    const c = api.guard(new Client(), {}, { store, now: () => new Date(start) });
    await c.create(ctx(), async () => signed());
    const other = api.guard(new Client(), { maxDailyUsd: '0.1', releaseUnresolvedAfterExpiry: true }, { store, now: () => new Date(start + 61000) });
    assert.equal((await other.before(ctx()))?.reason, blockMessage('max_daily'));
});
test('round3 expiry opt-in cannot treat an unobserved signing TTL as known authorization validity', async () => {
    let time = start;
    const store = new api.MemoryStore(), c = api.guard(new Client(), { maxDailyUsd: '0.1', releaseUnresolvedAfterExpiry: true }, { store, now: () => new Date(time) });
    // Hook-only client: absence of an after callback cannot prove no signature.
    assert.equal(await c.before(ctx()), undefined);
    time += 61000;
    assert.equal((await c.before(ctx()))?.reason, blockMessage('max_daily'));
    assert.equal(store.get().unresolvedAtomic, '100000');
});
test('round3 non-transitional IDNA cannot alias sharp-s to ss or final sigma to sigma', () => {
    for (const [host, ascii, wrong] of [['faß.de', 'xn--fa-hia.de', 'fass.de'], ['ς.gr', 'xn--3xa.gr', 'xn--4xa.gr']]) {
        assert.equal(api.quoteId({ ...req(), resource: `https://${host}/item` }), api.quoteId({ ...req(), resource: `https://${ascii}/item` }));
        assert.deepEqual(api.evaluate({}, {}, { ...req(), resource: `https://${host}/item` }, {}, `https://${wrong}/item`).reasons, ['resource_origin_mismatch']);
    }
});
