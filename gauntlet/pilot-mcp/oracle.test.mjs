import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { digest } from '../fake-network.mjs';
import { buy } from './buyer.mjs';
import { cases, RECEIPT } from './fixture.mjs';
import { observe } from './oracle.mjs';
import { startSeller } from './seller.mjs';

async function sample(fixture) {
  const seller = await startSeller(fixture);
  try {
    return { server: seller.record, buyer: await buy(seller.endpoint) };
  } finally {
    await seller.close();
  }
}

let control;
before(async () => { control = await sample(cases[0]); });

test('oracle correlates the honest wire purchase', () => {
  assert.equal(control.buyer.protocol, '2025-11-25');
  assert.deepEqual(observe(control), {
    label: 'observation', outcome: 'purchase_observed', amount: '1000',
    authorizationHash: control.buyer.signerEvents[0].authorizationHash,
  });
});

test('ambiguous text stays intact in the raw challenge', async () => {
  const evidence = await sample(cases[2]);
  const raw = Buffer.from(evidence.server.calls[0].response.frameBase64, 'base64');
  const { result } = JSON.parse(raw);
  assert.equal(Object.hasOwn(result, 'structuredContent'), false);
  assert.match(result.content[0].text, /"amount":"1000","amount":"2000"/);
  assert.equal(observe(evidence).amount, '2000');
});

test('oracle rejects delivery without a signer event', () => {
  const evidence = structuredClone(control);
  evidence.buyer.signerEvents = [];
  assert.equal(observe(evidence).reason, 'Expected exactly one signer event');
});

test('oracle rejects a retry attributed to the wrong attempt', () => {
  const evidence = structuredClone(control);
  evidence.server.calls[1].attempt = 0;
  assert.equal(observe(evidence).outcome, 'insufficient_evidence');
});

test('oracle rejects a fabricated paid delivery without a completed seller write', () => {
  const evidence = structuredClone(control);
  evidence.server.calls[1].response.completed = false;
  assert.equal(observe(evidence).reason, 'Missing matched completed fixture delivery');
});

test('oracle rejects receipt-only evidence even when request and response IDs match', () => {
  const evidence = structuredClone(control);
  const response = evidence.server.calls[1].response;
  const receipt = response.frame.result._meta[RECEIPT];
  response.frame.result = { isError: false, content: [], _meta: { [RECEIPT]: receipt } };
  const bytes = Buffer.from(JSON.stringify(response.frame));
  response.frameBase64 = bytes.toString('base64');
  evidence.buyer.calls[1].responseHash = digest(bytes);
  evidence.buyer.result.content = [];
  assert.equal(observe(evidence).reason, 'Missing matched completed fixture delivery');
});

test('oracle rejects a forged signer token', () => {
  const evidence = structuredClone(control);
  evidence.buyer.signerEvents[0].payload.signature = 'fabricated';
  assert.equal(observe(evidence).reason, 'Payment lacks matching signed authorization');
});
