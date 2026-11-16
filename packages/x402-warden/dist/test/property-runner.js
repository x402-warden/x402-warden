// @ts-nocheck
// Test-only protocol adapter. Python implements the protocol independently.
import { evaluate, MemoryStore, guard, authorizationId, reconcileReservations, recordSettlement, recordPaymentFailure, resolveReservation } from '../index.js';
import { req } from './property-generators.js';
import assert from 'node:assert/strict';
export const now = Date.parse('2026-11-11T23:59:30Z');
export const total = s => ['spentAtomic', 'pendingAtomic', 'unresolvedAtomic'].reduce((n, k) => n + BigInt(s[k] ?? 0), 0n);
export class Hooks {
    before;
    after;
    response;
    failure;
    handlePaymentResponse(ctx) { return this.response(ctx); }
    onBeforePaymentCreation(h) { this.before = h; }
    onAfterPaymentCreation(h) { this.after = h; }
    onPaymentResponse(h) { this.response = h; }
    onPaymentCreationFailure(h) { this.failure = h; }
}
export async function wireCase(wire) {
    let decoded, invalid = false;
    try {
        if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(wire))
            throw Error('base64');
        decoded = JSON.parse(Buffer.from(wire, 'base64').toString('utf8'));
    }
    catch {
        invalid = true;
    }
    const decision = invalid ? { decision: 'block', reasons: ['check_error'] } : evaluate({}, {}, decoded, {});
    const store = new MemoryStore(), c = new Hooks(), diagnostics = [];
    const payload = { payload: { inert: 'wire' } };
    store.set({ schemaVersion: 1, day: '2026-11-11', spentAtomic: '0', pendingAtomic: req.amount, unresolvedAtomic: '0', providerNonces: {}, reservations: { wire: { key: 'wire', quoteId: 'wire', amount: req.amount, url: req.resource, payTo: req.payTo, signatureState: 'signed', authorizationId: authorizationId(payload), reservedAt: now, expiresAt: now + 60000, status: 'uncertain', tofu: 'settlement' } } });
    guard(c, {}, { store, requireObservedUrl: false, now: () => new Date(now), onDiagnostic: d => diagnostics.push(d) });
    await c.response({ paymentPayload: payload, requirements: req, settleResponse: decoded && typeof decoded === 'object' && !Array.isArray(decoded) ? decoded : undefined });
    return { decision, diagnostics, state: store.get() };
}
export async function sequenceCase(input, store = new MemoryStore(), restart) {
    let clock = now;
    const cap = BigInt(input.dailyCapAtomic ?? '4000000');
    const capUsd = `${cap / 1000000n}.${String(cap % 1000000n).padStart(6, '0')}`;
    await store.transaction(s => { s.reservations ??= {}; });
    const trace = [];
    for (const { op, slot, amount: cost = input.amount, safe = false } of input.events) {
        const key = String(slot), date = () => new Date(clock);
        let decision = { decision: 'allow', reasons: [] };
        try {
            if (op === 'reserve') {
                await reconcileReservations(store, date);
                const before = await store.get(), fresh = !before.reservations?.[key];
                const exceeds = total(before) + BigInt(cost) > cap;
                decision = await store.reserve(key, cost, 60000, { now: clock, reservation: { quoteId: key, url: req.resource, payTo: req.payTo, tofu: 'settlement', signatureState: 'unsigned', releaseUnresolvedAfterExpiry: safe ? false : input.unsafeExpiry }, check: s => evaluate({ maxDailyUsd: capUsd }, s, { ...req, amount: cost }, {}) });
                if (fresh) {
                    assert.equal(decision.decision, exceeds ? 'block' : 'allow', 'G6 daily cap oracle (equality must pass)');
                    if (exceeds) {
                        assert.ok(decision.reasons.includes('max_daily'), 'G6 overflow must report max_daily');
                        assert.deepEqual(await store.get(), before, 'G6 rejected reservation must leave balances and holds unchanged');
                    }
                }
            }
            else if (op === 'sign')
                await store.transaction(s => { const r = s.reservations?.[key]; if (r && ['reserved', 'uncertain', 'unresolved'].includes(r.status)) {
                    r.signatureState = 'signed';
                    r.authorizationId = 'auth:' + key;
                } });
            else if (op === 'success')
                await recordSettlement(store, key, { final: true, success: true }, date);
            else if (op === 'cancel_ok')
                await recordSettlement(store, key, { final: true, success: false }, date);
            else if (op === 'failure' || op === 'missing' || op === 'cancel_fail')
                await recordPaymentFailure(store, key, { phase: op === 'cancel_fail' ? 'cancel' : 'settle', code: op }, date);
            else if (['debited', 'not_debited', 'repeat'].includes(op)) {
                const outcome = op === 'repeat' ? (await store.get()).reservations?.[key]?.resolution?.outcome ?? 'debited' : op;
                await resolveReservation(store, key, outcome, { source: 'operator', note: 'generated final evidence' }, date);
                if (op === 'repeat') {
                    const first = await store.get();
                    await resolveReservation(store, key, outcome, { source: 'operator', note: 'generated final evidence' }, date);
                    assert.deepEqual(await store.get(), first, 'I5: applying the same resolution twice changes nothing');
                }
            }
            else if (op === 'restart') {
                if (restart)
                    store = await restart(store);
                else {
                    const state = await store.get();
                    store = new MemoryStore();
                    store.set(state);
                }
            }
            else if (op === 'midnight' || op === 'expire') {
                clock += op === 'midnight' ? 86400000 : 120000;
                await reconcileReservations(store, date);
            }
        }
        catch (error) {
            // Known protocol validation failures are typed errors, never allowances.
            if (!(error instanceof Error) || !['unknown reservation', 'conflicting resolution', 'cancel requires authorization identity'].includes(error.message))
                throw error;
            decision = { decision: 'block', reasons: [error.message] };
        }
        const state = await store.get();
        // Optional empty nonce registries have the same ledger meaning.
        state.providerNonces ??= {};
        trace.push({ decision, diagnostics: [], state });
    }
    return trace;
}
export async function runCase(group, input) {
    if (group === 'G6')
        return sequenceCase(input);
    if (group === 'G4')
        return wireCase(input);
    let policy = {}, r = { ...req }, pr = {}, binding = 'path', observed;
    if (group === 'G1')
        r.amount = input;
    if (group === 'G2') {
        r = input.requirements;
        pr = { accepts: input.accepts };
    }
    if (group === 'G3') {
        r.resource = input;
        observed = req.resource;
    }
    if (group === 'G5') {
        policy = input.policy;
        binding = input.binding;
    }
    return { decision: evaluate(policy, {}, r, pr, observed, now / 1000, binding), diagnostics: [], state: {} };
}
