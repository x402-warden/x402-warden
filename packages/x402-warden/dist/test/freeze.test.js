import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as api from '../index.js';
import { authorizationError } from '../spec.js';
import { UpstreamHookOrderDouble as Client } from './upstream-hook-order-double.js';
import { readFileSync } from 'node:fs';
const req = JSON.parse(readFileSync(new URL('../../../../spec/policy/vectors/decisions.json', import.meta.url), 'utf8'))[0].requirements;
test('freeze: observed URL required by default and block includes fix', async () => {
    const c = api.guard(new Client(), {});
    const result = await c.before({ paymentRequired: {}, selectedRequirements: req });
    assert.match(result.reason, /resource_url_missing.*Capture/);
});
test('freeze: main surface excludes hosted provider and provider helpers', () => {
    assert.equal('Pre' + 'flight' + 'Provider' in api, false);
    assert.equal('canonical' in api, false);
});
test('freeze: state migrates missing schema and refuses future schema', () => {
    const s = new api.MemoryStore();
    s.set({});
    assert.equal(s.get().schemaVersion, 1);
    assert.throws(() => s.set({ schemaVersion: 2 }));
});
test('freeze: resolution evidence, conflicts, late success and restart deduplication', async () => {
    const s = new api.MemoryStore();
    s.set({ pendingAtomic: '10', reservations: { h: { key: 'h', quoteId: 'q', amount: '10', expiresAt: 9999999999999, status: 'reserved', url: 'https://example.com/', payTo: 'p' } } });
    const resolve = api.resolveReservation;
    await assert.rejects(resolve(s, 'h', 'debited'));
    await assert.rejects(resolve(s, 'h', 'debited', { source: 'operator', note: ' ' }));
    const evidence = { source: 'operator', note: 'confirmed' };
    await resolve(s, 'h', 'not_debited', evidence);
    await resolve(s, 'h', 'debited', evidence);
    const restarted = new api.MemoryStore();
    restarted.set(s.get());
    await resolve(restarted, 'h', 'debited', evidence);
    assert.equal(restarted.get().spentAtomic, '10');
    assert.equal(restarted.get().reservations.h.resolutions.length, 2);
    await assert.rejects(resolve(restarted, 'h', 'not_debited', evidence));
});
const ledgerVectors = JSON.parse(readFileSync(new URL('../../../../spec/policy/vectors/ledger.json', import.meta.url), 'utf8'));
for (const v of ledgerVectors)
    test('freeze vector: ' + v.name, async () => {
        let actual;
        if (v.receipt) {
            const store = new api.MemoryStore(), diagnostics = [];
            const client = api.guard(new Client(), {}, { store, requestUrl: v.requirements.resource, onDiagnostic: d => diagnostics.push(d) });
            const payload = await client.create({ selectedRequirements: v.requirements, paymentRequired: {} }, async () => ({ payload: { inert: 'receipt-vector' } }));
            for (let i = 0; i < 2; i++)
                await client.response({ requirements: v.requirements, paymentPayload: payload, settleResponse: v.receipt });
            const state = store.get();
            assert.deepEqual({ spentAtomic: state.spentAtomic, pendingAtomic: state.pendingAtomic, pins: Object.keys(state.payToPins ?? {}).length, prices: Object.keys(state.prices ?? {}).length, unverified: diagnostics.some(d => d.code === 'receipt_unverified') }, v.expected);
            return;
        }
        if (v.authorization) {
            const a = v.authorization;
            assert.deepEqual({ error: authorizationError(a.payload, a.approved, a.reservedAt, a.ceiling) ?? null, sameIdentity: api.authorizationId(a.payload) === api.authorizationId(a.other) }, v.expected);
            return;
        }
        try {
            let store = new api.MemoryStore();
            store.set(v.state);
            for (const failure of v.failures ?? [])
                await api.recordPaymentFailure(store, 'h', failure, new Date(1794484800000));
            for (const outcome of v.outcomes) {
                const next = new api.MemoryStore();
                next.set(store.get());
                store = next;
                await api.resolveReservation(store, 'h', outcome, { source: 'operator', note: 'confirmed' }, new Date(1794484800000));
            }
            const state = store.get();
            actual = { schemaVersion: state.schemaVersion, spentAtomic: state.spentAtomic ?? '0', entries: state.reservations?.h.resolutions?.length ?? 0 };
            if (v.detailed) {
                const r = state.reservations.h;
                Object.assign(actual, { pendingAtomic: state.pendingAtomic ?? '0', unresolvedAtomic: state.unresolvedAtomic ?? '0', status: r.status, authorizationId: r.authorizationId });
            }
        }
        catch {
            actual = 'refuse';
        }
        assert.deepEqual(actual, v.expected);
    });
test('freeze: late settlement keeps both resolution entries', async () => {
    const s = new api.MemoryStore();
    s.set({ pendingAtomic: '10', reservations: { h: { key: 'h', quoteId: 'q', amount: '10', expiresAt: 9999999999999, status: 'reserved', url: 'https://example.com/', payTo: 'p' } } });
    await api.resolveReservation(s, 'h', 'not_debited', { source: 'operator', note: 'checked' });
    await api.recordSettlement(s, 'h', { final: true, success: true, transaction: 'tx' });
    await api.recordSettlement(s, 'h', { final: true, success: true, transaction: 'tx' });
    assert.equal(s.get().spentAtomic, '10');
    assert.equal(s.get().reservations.h.resolutions.length, 2);
});
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
test('freeze: FileStore migrates on commit and future ledger blocks guard unchanged', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'warden-freeze-'));
    try {
        const path = join(dir, 'ledger.json'), store = new api.FileStore(path);
        await writeFile(path, '{}');
        assert.equal((await store.get()).schemaVersion, 1);
        assert.equal(await readFile(path, 'utf8'), '{}');
        await store.transaction(() => { });
        assert.equal(JSON.parse(await readFile(path, 'utf8')).schemaVersion, 1);
        await writeFile(path, '{"schemaVersion":2}');
        await assert.rejects(store.get());
        const c = api.guard(new Client(), {}, { store });
        const result = await c.before({ paymentRequired: {}, selectedRequirements: req, requestUrl: req.resource });
        assert.match(result.reason, /check_error: /);
        assert.equal(await readFile(path, 'utf8'), '{"schemaVersion":2}');
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});
