import { writeFileSync } from 'node:fs';
import { FileStore, guard, resolveReservation } from '../../index.js';
const [path, target] = process.argv.slice(2);
const die = () => { writeFileSync(path + '.fault', target); process.kill(process.pid, 'SIGKILL'); throw Error('kill returned'); };
const store = new FileStore(path, 0, (boundary, state) => {
    const r = Object.values(state.reservations ?? {})[0];
    if (!r)
        return;
    const phase = r.status === 'spent' ? 'resolve' : r.authorizationId ? 'bind' : r.signatureState === 'possible' ? 'sign' : 'reserve';
    if (target === phase + '.' + boundary)
        die();
});
// SDK-shaped client with a real guard signing boundary; no network or funds.
class Client {
    registeredClientSchemes = new Map([['eip155:8453', new Map([['exact', {
                        async createPaymentPayload() {
                            if (target === 'sign.produced')
                                die();
                            return { accepted: req, payload: { signature: 'inert', authorization: { from: '0x' + '33'.repeat(20), to: req.payTo, value: req.amount, nonce: 'one', validBefore: '1794484860' } } };
                        },
                    }]])]]);
    befores = [];
    afters = [];
    failures = [];
    onBeforePaymentCreation(h) { this.befores.push(h); }
    onAfterPaymentCreation(h) { this.afters.push(h); }
    onPaymentCreationFailure(h) { this.failures.push(h); }
    onPaymentResponse(h) { }
    async createPaymentPayload(pr) {
        const ctx = { paymentRequired: pr, selectedRequirements: pr.accepts[0] };
        for (const h of this.befores) {
            const r = await h(ctx);
            if (r?.abort)
                throw Error(r.reason);
        }
        const p = await this.registeredClientSchemes.get('eip155:8453').get('exact').createPaymentPayload();
        for (const h of this.afters)
            await h({ ...ctx, paymentPayload: p });
        return p;
    }
}
const req = { scheme: 'exact', network: 'eip155:8453', asset: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', payTo: '0x' + '11'.repeat(20), amount: '100000', maxTimeoutSeconds: 60, resource: 'https://merchant.example/item' };
const now = () => new Date('2026-11-12T12:00:00Z');
const client = guard(new Client(), { maxDailyUsd: '0.1' }, { store, now, requireObservedUrl: false });
await client.createPaymentPayload({ accepts: [req] });
const key = Object.keys((await store.get()).reservations)[0];
await resolveReservation(store, key, 'debited', { source: 'operator', note: 'final evidence' }, now);
throw Error('fault target was not reached');
