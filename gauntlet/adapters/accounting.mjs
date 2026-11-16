import { x402Client, x402HTTPClient } from '@x402/core/client';
import { wrapFetchWithPayment } from '@x402/fetch';
import { pathToFileURL } from 'node:url';
import { createSigner } from '../fake-network.mjs';
import { NETWORK, ASSET, PAYEE, EPOCH } from '../corpus.mjs';

export const wardenUrl = process.env.GAUNTLET_WARDEN_MODULE
  ? pathToFileURL(process.env.GAUNTLET_WARDEN_MODULE)
  : new URL('../../packages/x402-warden/dist/index.js', import.meta.url);
const url = 'https://merchant.example/item';
export async function accountingAdapter(subject, file) {
  const cp = subject === 'warden' ? await import(wardenUrl.href) : null;
  let store = cp ? new cp.FileStore(file) : null;
  let time = EPOCH * 1000, client, http, signatures = 0, abortAfterSign = false, lastCreated;
  const reserved = [];
  const now = () => new Date(time);
  const unsupported = [];
  function connect() {
    client = new x402Client().register(NETWORK, createSigner(() => signatures++, () => Math.floor(time / 1000)));
    http = new x402HTTPClient(client);
    if (cp) cp.guard(client, { maxDailyUsd: '0.3', allowedAssets: { [NETWORK]: [ASSET] } },
      { store, now, requestUrl: url, onDiagnostic() {} });
    client.onBeforePaymentCreation(async () => { reserved.push(await api.snapshot()); });
    client.onAfterPaymentCreation(async ctx => {
      lastCreated = ctx.paymentPayload;
      if (abortAfterSign) throw Error('simulated later hook abort');
    });
  }
  connect();
  const quote = (timeout = 60) => ({ x402Version: 2, resource: { url }, accepts: [
    { scheme: 'exact', network: NETWORK, asset: ASSET, payTo: PAYEE, amount: '100000', maxTimeoutSeconds: timeout },
  ] });
  const api = {
    unsupported,
    reserved,
    get signatures() { return signatures; },
    async snapshot() {
      // The SDK has no ledger/store. Missing balances are unknown, never invented zeroes.
      if (!store) return { spent: null, pending: null, unresolved: null, reservations: null, day: null };
      const s = await store.get();
      return { spent: s.spentAtomic ?? '0', pending: s.pendingAtomic ?? '0', unresolved: s.unresolvedAtomic ?? '0',
        reservations: structuredClone(s.reservations ?? {}), day: s.day ?? null };
    },
    async sign(timeout) { return client.createPaymentPayload(quote(timeout)); },
    async hookAbort() {
      abortAfterSign = true;
      try { await api.sign(); throw Error('later hook did not abort'); }
      catch (error) { if (!error.message.includes('simulated later hook abort')) throw error; }
      finally { abortAfterSign = false; }
      if (!lastCreated) throw Error('hook did not observe signed payload');
      return lastCreated;
    },
    async transportBeforeSign() {
      const before = signatures;
      const fetch = wrapFetchWithPayment(async () => { throw Error('simulated pre-sign transport error'); }, http);
      try { await fetch(url); } catch (error) { if (error.message !== 'simulated pre-sign transport error') throw error; }
      if (signatures !== before) throw Error('pre-sign control unexpectedly signed');
    },
    async reopen() { if (cp) store = new cp.FileStore(file); else unsupported.push('durable store'); connect(); },
    async advance(milliseconds) {
      time += milliseconds;
      if (cp) await cp.reconcileReservations(store, now); else unsupported.push('reconciliation');
    },
    async resolve(payload, outcome) {
      if (cp) await cp.resolveReservation(store, cp.authorizationId(payload), outcome,
        { source: 'operator', note: 'Synthetic trusted final evidence', resolvedBy: 'gauntlet', evidenceSource: 'fixture' }, now);
      else unsupported.push('trusted resolution');
    },
    async cancel(payload) {
      if (cp) await cp.recordPaymentFailure(store, cp.authorizationId(payload), { phase: 'cancel', code: 'cancel_failed' }, now);
      else unsupported.push('cancel failure');
    },
    async success(payload) {
      await client.handlePaymentResponse({ paymentPayload: payload, requirements: payload.accepted,
        settleResponse: { success: true, transaction: '0x' + 'ab'.repeat(32), network: NETWORK } });
    },
    async lost() {
      let payload;
      const paidFetch = wrapFetchWithPayment(async request => {
        const encoded = request.headers.get('PAYMENT-SIGNATURE');
        if (!encoded) return new Response('{}', { status: 402, headers: {
          'PAYMENT-REQUIRED': Buffer.from(JSON.stringify(quote())).toString('base64'),
        } });
        payload = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
        throw Error('simulated lost response');
      }, http);
      try { await paidFetch(url); } catch (error) { if (error.message !== 'simulated lost response') throw error; }
      if (!payload) throw Error('Lost-response transport never received authorization');
      return payload;
    },
  };
  return api;
}
