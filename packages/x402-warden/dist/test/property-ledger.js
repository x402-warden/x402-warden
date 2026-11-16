import assert from 'node:assert/strict';
import { evaluate, MemoryStore, recordPaymentFailure, recordSettlement, resolveReservation, reconcileReservations } from '../index.js';
import { req } from './property-generators.js';
export const start = 1794527990000; // Ten seconds before UTC midnight.
export const evidence = { source: 'operator', note: 'generated final evidence' };
export const occupied = (s) => ['spentAtomic', 'pendingAtomic', 'unresolvedAtomic'].reduce((n, k) => n + BigInt(s[k] ?? '0'), 0n);
export async function ledger(sequence, initial = new MemoryStore(), reopen) {
    let store = initial, time = start;
    const trace = [], cap = BigInt(sequence.amount) * 4n;
    // Independent accounting model: identities hold capacity until final evidence.
    const model = new Map();
    let spent = 0n, day = Math.floor(time / 86400000);
    function tick() {
        const next = Math.floor(time / 86400000);
        if (next !== day)
            spent = 0n;
        for (const r of model.values())
            if (r.status === 'held' && r.expires <= time && !r.cancel && (!r.signed || sequence.unsafeExpiry))
                r.status = 'released';
        day = next;
    }
    for (const { op, slot } of sequence.events) {
        const key = 'h' + slot;
        let expected;
        const r = model.get(key);
        const before = await store.get();
        if (op === 'midnight' || op === 'expire') {
            time += op === 'midnight' ? 86400000 : 120000;
            tick();
            await reconcileReservations(store, new Date(time));
        }
        else if (op === 'restart') {
            if (reopen)
                store = reopen();
            else {
                const next = new MemoryStore();
                next.set(before);
                store = next;
            }
        }
        else if (op === 'reserve') {
            tick();
            const result = await store.reserve(key, sequence.amount, 60000, { now: time, reservation: { quoteId: key, url: req.resource, payTo: req.payTo, signatureState: 'unsigned', tofu: 'off', releaseUnresolvedAfterExpiry: sequence.unsafeExpiry }, check: s => evaluate({ maxDailyUsd: (Number(cap) / 1e6).toFixed(6) }, s, { ...req, amount: sequence.amount }, {}) });
            const held = [...model.values()].filter(r => r.status === 'held').length;
            expected = model.has(key) || spent + BigInt(held + 1) * BigInt(sequence.amount) > cap ? 'block' : 'allow';
            assert.equal(result.decision, expected);
            if (result.decision === 'allow')
                model.set(key, { status: 'held', signed: false, expires: time + 60000, cancel: false });
        }
        else if (r) {
            if (op === 'sign' && r.status === 'held') {
                await store.transaction(s => { const entry = s.reservations[key]; entry.signatureState = 'signed'; entry.authorizationId = 'generated:' + key; });
                r.signed = true;
            }
            else if (['success', 'debited', 'not_debited', 'repeat', 'cancel_ok'].includes(op)) {
                const outcome = op === 'not_debited' || op === 'cancel_ok' ? 'not_debited' : 'debited';
                if (outcome === 'not_debited' && r.status === 'spent') {
                    await assert.rejects(async () => resolveReservation(store, key, outcome, evidence, new Date(time)), /conflicting resolution/);
                }
                else {
                    if (op === 'success')
                        await recordSettlement(store, key, { final: true, success: true }, new Date(time));
                    else
                        await resolveReservation(store, key, outcome, evidence, new Date(time));
                    if (outcome === 'debited' && r.status !== 'spent')
                        spent += BigInt(sequence.amount);
                    r.status = outcome === 'debited' ? 'spent' : 'released';
                    r.cancel = false;
                }
            }
            else if (op === 'cancel_fail' && r.signed) {
                await recordPaymentFailure(store, key, { phase: 'cancel', code: 'generated' }, new Date(time));
                if (r.status !== 'spent')
                    r.status = 'held';
                r.cancel = true;
            }
            else if (op === 'failure')
                await recordPaymentFailure(store, key, { phase: 'settle', code: 'generated' }, new Date(time));
            else if (op === 'missing')
                await reconcileReservations(store, new Date(time));
            tick();
        }
        const state = await store.get();
        for (const k of ['spentAtomic', 'pendingAtomic', 'unresolvedAtomic'])
            assert.ok(BigInt(state[k] ?? '0') >= 0n);
        const held = BigInt([...model.values()].filter(r => r.status === 'held').length) * BigInt(sequence.amount);
        assert.equal(occupied(state), spent + held, 'I3/I4: model must account for every hold and debit');
        // Late evidence can re-debit a released hold: the enforced cap applies at reserve time.
        if (op === 'reserve' && expected === 'allow')
            assert.ok(occupied(state) <= cap);
        const normalized = structuredClone(state);
        normalized.providerNonces ??= {};
        for (const entry of Object.values(normalized.reservations ?? {}))
            entry.tofu ??= 'settlement';
        trace.push({ op, decision: expected ?? null, state: normalized });
    }
    return trace;
}
