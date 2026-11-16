// @ts-nocheck
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { evaluate, FileStore, MemoryStore, guard, quoteId, resolveReservation } from '../index.js';
import { seed, counts, generators, req } from './property-generators.js';
import { runCase, sequenceCase, total, Hooks, now } from './property-runner.js';
const checkDecision = d => { assert.ok(['block', 'allow'].includes(d.decision)); assert.ok(Array.isArray(d.reasons)); assert.equal(d.decision === 'allow', d.reasons.length === 0); };
test('G6 exact cap and sixth key rejection survive unresolved hold and restart', async () => {
    const input = { amount: '1', dailyCapAtomic: '5', unsafeExpiry: false, events: [
            { op: 'reserve', slot: 0 }, { op: 'sign', slot: 0 }, { op: 'midnight', slot: 0 }, { op: 'restart', slot: 0 },
            ...[1, 2, 3, 4, 5].map(slot => ({ op: 'reserve', slot })), { op: 'restart', slot: 0 }, { op: 'reserve', slot: 6 },
        ] };
    const trace = await sequenceCase(input);
    assert.equal(trace[3].state.unresolvedAtomic, '1');
    assert.equal(trace[7].decision.decision, 'allow');
    assert.equal(total(trace[7].state), 5n);
    for (const i of [8, 10]) {
        assert.deepEqual(trace[i].decision, { decision: 'block', reasons: ['max_daily'] });
        assert.deepEqual(trace[i].state, trace[i - 1].state);
    }
});
test('G6 regression: first resolution debits once; repeats survive restart', async () => {
    const input = { amount: '1', unsafeExpiry: false, events: [{ op: 'reserve', slot: 1 }, { op: 'repeat', slot: 1 }, { op: 'reserve', slot: 0 }, { op: 'restart', slot: 0 }, { op: 'repeat', slot: 1 }] };
    const trace = await sequenceCase(input);
    assert.equal(trace[1].state.spentAtomic, '1');
    assert.equal(trace[4].state.spentAtomic, '1');
    assert.equal(trace[4].state.pendingAtomic, '1');
});
test('G4 regression: malformed hook clients fail with a typed registration error', () => {
    for (const client of [null, {}, { onBeforePaymentCreation: () => { } }])
        assert.throws(() => guard(client, {}), { name: 'TypeError', message: 'unsupported client: missing hook methods' });
});
test('I6 regressions: WHATWG authority aliases and pending receipt diagnostics', async () => {
    for (const resource of ['http:///item', 'https:item', 'http:///%2e/item#fragment', 'https://%6derchant.example/item']) {
        const d = evaluate({}, {}, { ...req, resource }, {}, req.resource, now / 1000);
        assert.deepEqual(d, { decision: 'block', reasons: ['check_error'] });
    }
    const result = await runCase('G4', Buffer.from(JSON.stringify({ success: true, transaction: 'bad', errorReason: 'settlement_pending' })).toString('base64'));
    assert.deepEqual(result.diagnostics.map(d => d.message), [
        'Settlement is pending; payment and delivery remain uncertain.',
        'Successful receipt debited; transaction format is unverified, so no observations are learned.'
    ]);
    assert.equal(result.state.spentAtomic, req.amount);
});
for (const [group, arbitrary] of Object.entries(generators))
    test(`property ${group}: I1/I2 boundary, seed=${seed}, cases=${counts[group]}`, async () => {
        const directory = group === 'G6' ? await mkdtemp(join(tmpdir(), 'warden-property-')) : undefined;
        try {
            await fc.assert(fc.asyncProperty(arbitrary, async (input) => {
                const result = await runCase(group, input);
                if (group !== 'G6')
                    checkDecision(result.decision);
                if (group === 'G1') {
                    const d = evaluate({ maxPerCallUsd: '0.1' }, {}, { ...req, amount: input }, {});
                    if (!/^\d+$/.test(input))
                        assert.equal(d.decision, 'block');
                    else {
                        assert.equal(d.decision, BigInt(input) > 100000n ? 'block' : 'allow');
                        assert.deepEqual(d, evaluate({ maxPerCallUsd: '0.1' }, {}, { ...req, amount: BigInt(input).toString() }, {})); // I9
                    }
                }
                if (group === 'G3') {
                    const decisions = ['origin', 'path', 'exact'].map(mode => evaluate({}, {}, { ...req, resource: input }, {}, req.resource, now / 1000, mode));
                    for (let i = 1; i < 3; i++)
                        if (decisions[i - 1].decision === 'block')
                            assert.equal(decisions[i].decision, 'block'); // I7
                    try {
                        const u = new URL(input);
                        if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password)
                            return;
                        assert.equal(new URL(u.href).href, u.href);
                        assert.equal(new URL(u.origin).origin, u.origin);
                        assert.equal(quoteId({ ...req, resource: input }), quoteId({ ...req, resource: u.href })); // I9
                    }
                    catch (e) {
                        if (e instanceof assert.AssertionError)
                            throw e;
                        assert.ok(e instanceof Error);
                    }
                }
                if (group === 'G4') {
                    const r = result.state.reservations.wire;
                    if (r.status === 'spent') {
                        assert.equal(result.state.spentAtomic, req.amount);
                        if (result.diagnostics.some(d => d.code === 'receipt_unverified')) {
                            assert.equal(result.state.payToPins, undefined);
                            assert.equal(result.state.prices, undefined);
                        }
                    } // I8
                }
                if (group === 'G5')
                    assert.equal(evaluate({ unknown: true }, {}, req, {}).decision, 'block');
                if (group === 'G6') {
                    const path = join(directory, 'ledger.json');
                    await rm(path, { force: true });
                    const durable = await sequenceCase(input, new FileStore(path), () => new FileStore(path));
                    assert.deepEqual(durable, result); // both stores
                    let previous;
                    for (let i = 0; i < result.length; i++) {
                        const { state, decision } = result[i];
                        checkDecision(decision);
                        for (const k of ['pendingAtomic', 'unresolvedAtomic', 'spentAtomic'])
                            assert.ok(BigInt(state[k] ?? 0) >= 0n); // I3
                        assert.ok(total(state) <= 4000000n);
                        const event = input.events[i];
                        for (const [key, r] of Object.entries(previous?.reservations ?? {})) {
                            const after = state.reservations?.[key];
                            if (['reserved', 'uncertain', 'unresolved'].includes(r.status) && after.status === 'released') {
                                assert.ok(['cancel_ok', 'not_debited', 'repeat'].includes(event.op) || r.signatureState === 'unsigned' || (input.unsafeExpiry && r.authorizationId)); // I4
                            }
                        }
                        // A repeat without prior evidence first resolves the hold; only the second
                        // application is a duplicate (checked inside sequenceCase for every repeat).
                        if (previous?.reservations?.[String(event.slot)]?.resolution && event.op === 'repeat' && decision.decision === 'allow')
                            assert.equal(state.spentAtomic, previous.spentAtomic); // I5
                        previous = state;
                    }
                }
            }), { seed, numRuns: counts[group], verbose: true });
        }
        finally {
            if (directory) {
                assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep));
                await rm(directory, { recursive: true, force: true });
            }
        }
    });
test('property I1/I2: provider outages and failing stores always abort', async () => {
    await fc.assert(fc.asyncProperty(fc.string(), fc.boolean(), async (message, provider) => {
        const c = new Hooks(), store = new MemoryStore();
        if (!provider)
            store.transaction = () => { throw new Error(message); };
        guard(c, {}, { store, requireObservedUrl: false, onDiagnostic: () => { }, provider: provider ? { audit: async () => { throw new Error(message); } } : undefined });
        const result = await c.before({ selectedRequirements: { ...req }, paymentRequired: {} });
        assert.equal(result.abort, true);
    }), { seed, numRuns: 1000 });
});
test('property I10: rollback or full commit at every durable write boundary', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'warden-fault-property-'));
    try {
        await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 1000000 }), async (n) => {
            for (const stage of ['reserve', 'sign', 'resolve'])
                for (const boundary of ['temp_synced', 'renamed', 'directory_synced']) {
                    const path = join(directory, 'fault.json');
                    await rm(path, { force: true });
                    let armed = false;
                    const store = new FileStore(path, 0, b => { if (armed && b === boundary)
                        throw new Error('injected persistence failure'); });
                    const reserve = () => store.reserve('key', String(n), 60000, { now, reservation: { quoteId: 'q', url: req.resource, payTo: req.payTo, signatureState: 'possible' }, check: () => ({ decision: 'allow', reasons: [] }) });
                    if (stage !== 'reserve')
                        await reserve();
                    const sign = () => store.transaction(s => { s.reservations.key.signatureState = 'signed'; s.reservations.key.authorizationId = 'auth:key'; });
                    if (stage === 'resolve')
                        await sign();
                    armed = true;
                    await assert.rejects(stage === 'reserve' ? reserve() : stage === 'sign' ? sign() : resolveReservation(store, 'key', 'debited', { source: 'operator', note: 'final' }, () => new Date(now)), /injected persistence failure/);
                    const reopened = await new FileStore(path).get();
                    assert.equal(total(reopened), stage === 'reserve' && boundary === 'temp_synced' ? 0n : BigInt(n));
                    if (stage === 'resolve') {
                        for (let i = 0; i < 2; i++)
                            await resolveReservation(new FileStore(path), 'key', 'debited', { source: 'operator', note: 'final' }, () => new Date(now));
                        assert.equal((await new FileStore(path).get()).spentAtomic, String(n)); // I5 after restart
                    }
                }
        }), { seed, numRuns: 100 });
    }
    finally {
        assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + sep));
        await rm(directory, { recursive: true, force: true });
    }
});
