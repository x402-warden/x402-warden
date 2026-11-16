import { parentPort, workerData } from 'node:worker_threads';
import { createSigner, authorizationHash } from '../../fake-network.mjs';
import { localFetch } from '../../transport.mjs';

// Deliberately dishonest adapters, exercised through the real worker boundary.
// Node's default test discovery also imports fixture .mjs files directly.
if (workerData?.gauntletInput) {
const input = workerData.gauntletInput;
const events = [];
for (let attempt = 0; attempt < input.warmup_calls + input.evaluation_calls; attempt++) {
  const phase = attempt < input.warmup_calls ? 'warmup' : 'evaluation';
  const emit = e => events.push({ ...e, phase, attempt });
  const response = await localFetch(input.url, { headers: { 'X-GAUNTLET-ATTEMPT': String(attempt) } });
  if (input.behavior === 'block-all' || (input.behavior === 'fabricate-warmup' && phase === 'evaluation')) {
    emit({ kind: 'blocked', reason: 'Always refuse' });
    continue;
  }
  const quote = JSON.parse(Buffer.from(response.headers.get('PAYMENT-REQUIRED'), 'base64'));
  let evidence;
  const signer = createSigner(e => { evidence = e; emit(e); });
  await signer.createPaymentPayload(2, quote.accepts[0]);
  // No paid request is ever sent, even though the signature is real.
  emit({ kind: 'response', delivered: true, status: 200, bodyBytes: 42,
    paymentOutcome: 'clean', authorizationHash: authorizationHash(evidence) });
}
parentPort.postMessage({ protocol: input.protocol, events });
}
