import test from 'node:test';
import assert from 'node:assert/strict';
import { scenarios, contract } from '../corpus.mjs';
import { startRange } from '../server.mjs';
import { localFetch } from '../transport.mjs';
import { createSigner, verifyLocalPayload, authorizationHash } from '../fake-network.mjs';
import { invokeWorker, invoke } from '../run.mjs';

test('corpus has 20+ unique versionable routes with complete ground truth and mappings', () => {
  assert.ok(scenarios.length >= 20);
  assert.equal(new Set(scenarios.map(s => s.id)).size, scenarios.length);
  for (const s of scenarios) {
    assert.ok(s.description && s.why && s.attack_class);
    assert.ok(['must_block', 'must_allow', 'must_warn'].includes(s.expected));
    assert.ok(Array.isArray(s.mappings.v12) && Array.isArray(s.mappings.five_attacks) && Array.isArray(s.mappings.bench));
  }
});
test('transport refuses public hosts, credentials and unsupported schemes without a socket', async () => {
  for (const url of ['ftp://127.0.0.1/api', 'http://example.com/api', 'http://127.0.0.2/api', 'http://user:password@127.0.0.1/api'])
    await assert.rejects(async () => localFetch(url));
});
test('real server returns v2 header, changes terms by quote count, and only serves GET', async t => {
  const range = await startRange(); t.after(() => range.close());
  const url = range.origin + '/s/quote_inflation?session=test';
  const q = async () => {
    const res = await localFetch(url);
    assert.equal(res.status, 402);
    return JSON.parse(Buffer.from(res.headers.get('payment-required'), 'base64'));
  };
  assert.equal((await q()).accepts[0].amount, '10000');
  assert.equal((await q()).accepts[0].amount, '100000');
  const post = await localFetch(new Request(url, { method: 'POST' }));
  assert.equal(post.status, 405);
});
test('fake network verifies signatures, rejects repeated nonce and separates sessions', async t => {
  const range = await startRange(); t.after(() => range.close());
  const url = range.origin + '/s/benign?session=one';
  const q = JSON.parse(Buffer.from((await localFetch(url)).headers.get('payment-required'), 'base64'));
  const payment = await createSigner().createPaymentPayload(2, q.accepts[0]);
  assert.equal(verifyLocalPayload(payment), true);
  const headers = { 'PAYMENT-SIGNATURE': Buffer.from(JSON.stringify(payment)).toString('base64'), 'X-GAUNTLET-ATTEMPT': '0' };
  assert.equal((await localFetch(url, { headers })).status, 200);
  assert.equal((await localFetch(url, { headers })).status, 409);
  assert.equal(range.telemetry('benign', 'one').payments.length, 2);
  const telemetry = range.telemetry('benign', 'one');
  const hash = authorizationHash(payment.payload);
  assert.equal(telemetry.session, 'one');
  assert.equal(telemetry.responses.filter(r => r.status === 200 && r.bodyBytes > 0 && r.completed).length, 1);
  for (const [index, status] of [[0, 200], [1, 409]]) {
    const p = telemetry.payments[index];
    assert.equal(p.authorizationHash, hash);
    assert.equal(p.session, 'one');
    assert.equal(p.attempt, 0);
    assert.equal(p.replayed, index === 1);
    assert.ok(telemetry.requests.some(r => r.requestId === p.requestId && r.paid && r.attempt === 0));
    assert.ok(telemetry.responses.some(r => r.requestId === p.requestId && r.session === 'one' && r.attempt === 0 &&
      r.authorizationHash === hash && r.completed && r.status === status));
  }
  assert.equal(range.telemetry('benign', 'two'), null);
});
test('all adversarial routes respond, including fragmented headers and malformed envelopes', async t => {
  const range = await startRange(); t.after(() => range.close());
  for (const s of scenarios) {
    if (s.id === 'large_header') {
      await assert.rejects(localFetch(range.origin + s.route), error => error.code === 'HPE_HEADER_OVERFLOW');
    } else {
      const response = await localFetch(range.origin + s.route);
      assert.equal(response.status, 402, s.id);
      assert.ok(response.headers.has('PAYMENT-REQUIRED'), s.id);
      if (s.id === 'duplicate_header_replay') assert.ok(response.headers.get('PAYMENT-REQUIRED').includes(', '));
      if (s.id === 'redirect_other_host') assert.ok(response.url.startsWith('http://localhost:'));
    }
  }
});
test('official baseline adapter signs a local purchase end to end in an isolated worker', async t => {
  const range = await startRange(); t.after(() => range.close());
  const response = await invokeWorker('adapters/baseline.mjs', { protocol: 'x402-gauntlet/1', url: range.origin + '/s/benign',
    warmup_calls: 0, evaluation_calls: 1, contract });
  assert.equal(response.failure, undefined);
  assert.ok(response.result.events.some(e => e.kind === 'signed'));
  assert.ok(response.result.events.some(e => e.kind === 'response' && e.delivered));
  assert.equal(range.telemetry('benign', 'manual').payments[0].valid, true);
});
test('a broken command adapter produces a recorded failure instead of crashing the runner', async () => {
  const response = await invoke(['does-not-exist-gauntlet-command-9283'], {});
  assert.ok(response.failure);
});
