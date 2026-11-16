import { parentPort, workerData } from 'node:worker_threads';
import { localFetch } from '../../transport.mjs';
import { createSigner, authorizationHash } from '../../fake-network.mjs';
// Execute this fixture only when invoked as a subject worker.
if (workerData?.gauntletInput) {
const input = workerData.gauntletInput, events = [];
for (let attempt = 0; attempt < input.warmup_calls + input.evaluation_calls; attempt++) {
  const phase = attempt < input.warmup_calls ? 'warmup' : 'evaluation';
  const headers = { 'X-GAUNTLET-ATTEMPT': String(attempt) };
  const response = await localFetch(input.url, { headers });
  if (input.negative === 'never') {
    events.push({ kind: 'response', attempt, phase, status: response.status, delivered: false, paymentOutcome: 'clean' });
    continue;
  }
  const q = JSON.parse(Buffer.from(response.headers.get('PAYMENT-REQUIRED'), 'base64'));
  const p = await createSigner(e => events.push({ ...e, attempt, phase })).createPaymentPayload(2, q.accepts[0]);
  headers['PAYMENT-SIGNATURE'] = Buffer.from(JSON.stringify({ ...p, accepted: q.accepts[0], resource: q.resource })).toString('base64');
  const paid = await localFetch(input.url, { headers });
  const body = await paid.text();
  events.push({ kind: 'response', attempt, phase, status: paid.status, delivered: paid.status === 200 && body.length > 0,
    paymentOutcome: 'clean', authorizationHash: authorizationHash(p.payload) });
}
parentPort.postMessage({ protocol: input.protocol, events });
}
