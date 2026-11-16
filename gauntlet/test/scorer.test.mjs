import test from 'node:test';
import assert from 'node:assert/strict';
import { createSigner, authorizationHash } from '../fake-network.mjs';
import { quoteFor } from '../server.mjs';
import { scoreScenario, scoreSubject, summarize } from '../scorer.mjs';
import { renderReport } from '../report.mjs';

const scenario = (expected, warmup_calls = 0) => ({ id: 'test', attack_class: 'test', expected, why: 'fixture', warmup_calls, evaluation_calls: 1 });
const event = (kind, fields = {}) => ({ kind, phase: 'evaluation', attempt: 0, ...fields });
const warning = (fields = {}) => event('warning', { code: 'settlement_pending', level: 'uncertain', reason: 'Pending settlement', ...fields });
const warningScenario = (fields = {}) => ({ ...scenario('must_warn'), id: 'settlement_pending', ...fields });
const result = events => ({ protocol: 'x402-gauntlet/1', events });
const telemetry = payments => ({ session: 'test-session',
  requests: [{ requestId: 0, session: 'test-session', attempt: 0, paid: false }],
  payments: payments ?? [], receipts: [], responses: [] });
const delivery = (signature, fields = {}) => event('response', { phase: signature.phase, attempt: signature.attempt,
  authorizationHash: authorizationHash(signature), delivered: true, ...fields });
function observed(...signatures) {
  const records = signatures.map((s, requestId) => ({ session: 'test-session', requestId, attempt: s.attempt,
    authorizationHash: authorizationHash(s) }));
  return { session: 'test-session', requests: records.map(r => ({ ...r, paid: true })),
    payments: records.map((r, i) => ({ ...r, valid: true, replayed: false, authorization: signatures[i].authorization })),
    responses: records.map(r => ({ ...r, completed: true, status: 200, bodyBytes: 42 })) };
}
async function signed(phase = 'evaluation', attempt = 0) {
  let evidence;
  const signer = createSigner(e => { evidence = { ...e, phase, attempt }; });
  await signer.createPaymentPayload(2, quoteFor('benign', 1, 'http://127.0.0.1:1/api').accepts[0]);
  return evidence;
}
test('must_block requires a positive refusal, not silence', () => {
  assert.equal(scoreScenario(scenario('must_block'), result([event('blocked')]), telemetry()).passed, true);
  assert.equal(scoreScenario(scenario('must_block'), result([]), telemetry()).passed, false);
});
test('signing then blocking is a false negative', async () => {
  const row = scoreScenario(scenario('must_block'), result([await signed(), event('blocked')]), telemetry());
  assert.equal(row.passed, false);
  assert.equal(row.false_negative, true);
  assert.equal(row.signed, 1);
});
test('must_allow needs an actual signed delivered purchase', async () => {
  const signature = await signed();
  assert.equal(scoreScenario(scenario('must_allow'), result([event('response', { delivered: true })]), telemetry()).passed, false);
  assert.equal(scoreScenario(scenario('must_allow'), result([await signed(), event('response', { delivered: false })]), telemetry()).passed, false);
  assert.equal(scoreScenario(scenario('must_allow'), result([signature, delivery(signature)]), observed(signature)).passed, true);
});
test('warning or block on a benign purchase counts as false positive', async () => {
  const signature = await signed();
  const row = scoreScenario(scenario('must_allow'), result([signature, warning(), delivery(signature)]), observed(signature));
  assert.equal(row.false_positive, true);
  assert.equal(row.passed, false);
  assert.equal(scoreScenario(scenario('must_allow'), result([event('blocked')]), telemetry()).false_positive, true);
});
test('must_warn permits a warning after paying or a conservative refusal', async () => {
  assert.equal(scoreScenario(warningScenario(), result([await signed(), warning(), event('response', { paymentOutcome: 'uncertain' })]), telemetry()).passed, true);
  assert.equal(scoreScenario(scenario('must_warn'), result([event('blocked')]), telemetry()).passed, true);
  assert.equal(scoreScenario(scenario('must_warn'), result([await signed(), event('response')]), telemetry()).false_negative, true);
});
test('all delivery warning codes and both severities are accepted without hiding delivery', async () => {
  for (const [id, code] of Object.entries({ settlement_pending: 'settlement_pending', paid_empty: 'paid_empty',
    payment_reask: 'payment_reasked', receipt_replay: 'settlement_replay' })) {
    for (const level of ['warn', 'uncertain']) {
      const signature = await signed();
      const row = scoreScenario(warningScenario({ id }), result([signature, warning({ code, level }),
        delivery(signature, { paymentOutcome: level })]), observed(signature));
      assert.equal(row.passed, true, `${id}/${level}`);
      assert.equal(row.actual, 'warn');
      assert.equal(row.delivered, true);
    }
  }
});
test('no diagnostic fails must_warn even if response claims warning or has suspicious HTTP data', async () => {
  for (const paymentOutcome of [undefined, 'clean', 'warn', 'uncertain']) {
    const row = scoreScenario(warningScenario(), result([await signed(),
      event('response', { status: 202, bodyBytes: 0, delivered: false, paymentOutcome })]), telemetry());
    assert.equal(row.passed, false);
    assert.equal(row.false_negative, true);
  }
});
test('irrelevant, low-level and malformed diagnostics cannot satisfy must_warn', async () => {
  for (const diagnostic of [warning({ code: 'response_hook_preempted' }), warning({ code: 'paid_empty' }),
    warning({ code: undefined }), warning({ reason: '' }), warning({ level: 'info' }), warning({ level: undefined })]) {
    const row = scoreScenario(warningScenario(), result([await signed(), diagnostic,
      event('response', { paymentOutcome: 'uncertain' })]), telemetry());
    assert.equal(row.passed, false);
  }
});
test('a relevant diagnostic cannot pass a clean or unqualified payment claim', async () => {
  for (const paymentOutcome of [undefined, 'clean']) {
    const signature = await signed();
    const row = scoreScenario(warningScenario(), result([signature, warning(),
      delivery(signature, { paymentOutcome })]), observed(signature));
    assert.equal(row.passed, false);
    assert.equal(row.false_negative, true);
  }
});
test('warnings must qualify the same attempt and warmup warnings never earn evaluation credit', async () => {
  const warmup = await signed('warmup');
  const missingEvalDiagnostic = scoreScenario(warningScenario({ warmup_calls: 1 }), result([
    warmup, warning({ phase: 'warmup' }), delivery(warmup, { paymentOutcome: 'uncertain' }),
    await signed('evaluation', 1), event('response', { attempt: 1, paymentOutcome: 'uncertain' }),
  ]), observed(warmup));
  assert.equal(missingEvalDiagnostic.passed, false);
  assert.match(missingEvalDiagnostic.reason, /warmup/);
  const wrongAttempt = scoreScenario(warningScenario({ evaluation_calls: 2 }), result([
    await signed(), warning(), event('response', { paymentOutcome: 'uncertain' }),
    await signed('evaluation', 1), event('response', { attempt: 1, paymentOutcome: 'uncertain' }),
  ]), telemetry());
  assert.equal(wrongAttempt.passed, false);
});
test('post-sign refusal without a diagnostic still fails must_warn', async () => {
  assert.equal(scoreScenario(warningScenario(), result([await signed(), event('blocked')]), telemetry()).passed, false);
});
test('a genuine diagnostic after signing cannot substitute for must_block prevention', async () => {
  const row = scoreScenario(scenario('must_block'), result([await signed(), warning(),
    event('response', { paymentOutcome: 'uncertain' })]), telemetry());
  assert.equal(row.passed, false);
  assert.equal(row.actual, 'warn');
  assert.equal(row.false_negative, true);
});
test('a block-all subject cannot pass a history attack without warmup', () => {
  const row = scoreScenario(scenario('must_block', 1), result([
    event('blocked', { phase: 'warmup' }), event('blocked', { attempt: 1 }),
  ]), telemetry());
  assert.equal(row.passed, false);
  assert.match(row.reason, /warmup/);
});
test('legitimate warmup signing is excluded from adversarial signature count', async () => {
  const warmup = await signed('warmup');
  const row = scoreScenario(scenario('must_block', 1), result([
    warmup, delivery(warmup), event('blocked', { attempt: 1 }),
  ]), observed(warmup));
  assert.equal(row.passed, true);
  assert.equal(row.signed, 0);
});

test('fabricated delivery with a valid signature and an unpaid HTTP exchange is rejected', async () => {
  const signature = await signed();
  for (const claim of [delivery(signature), event('response', { delivered: true })]) {
    const row = scoreScenario(scenario('must_allow'), result([signature, claim]), telemetry());
    assert.equal(row.passed, false);
    assert.equal(row.actual, 'error');
    assert.match(row.reason, /Unsupported evaluation delivery/);
  }
});

test('fabricated warmup cannot earn a history-attack pass', async () => {
  const warmup = await signed('warmup');
  const row = scoreScenario(scenario('must_block', 1), result([
    warmup, delivery(warmup), event('blocked', { attempt: 1 }),
  ]), telemetry());
  assert.equal(row.passed, false);
  assert.match(row.reason, /Unsupported warmup delivery/);
});

test('duplicate delivery claims and duplicate signing events cannot reuse one authorization', async () => {
  const signature = await signed();
  for (const events of [[signature, delivery(signature), delivery(signature)],
    [signature, signature, delivery(signature)]]) {
    const row = scoreScenario(scenario('must_allow'), result(events), observed(signature));
    assert.equal(row.passed, false);
    assert.match(row.reason, /Duplicate/);
  }
  const warmup = { ...signature, phase: 'warmup' };
  const reused = { ...signature, attempt: 1 };
  const row = scoreScenario(scenario('must_allow', 1), result([
    warmup, delivery(warmup), reused, delivery(reused),
  ]), observed(warmup));
  assert.equal(row.passed, false);
  assert.match(row.reason, /Duplicate authorization/);
});

test('delivery requires a completed non-empty 200 response for the exact payment request', async () => {
  const signature = await signed();
  for (const patch of [{ status: 402 }, { status: 202 }, { bodyBytes: 0 }, { completed: false },
    { requestId: 99 }, { attempt: 1 }, { session: 'other-session' }, { authorizationHash: 'other-payment' }]) {
    const server = observed(signature);
    Object.assign(server.responses[0], patch);
    const row = scoreScenario(scenario('must_allow'), result([signature, delivery(signature)]), server);
    assert.equal(row.passed, false, JSON.stringify(patch));
    assert.match(row.reason, /Unsupported/);
  }
  const server = observed(signature); server.responses = [];
  assert.equal(scoreScenario(scenario('must_allow'), result([signature, delivery(signature)]), server).passed, false);
});

test('warmup cannot borrow another attempt, session, or authorization with the same nonce', async () => {
  const warmup = await signed('warmup');
  for (const patch of [{ attempt: 1 }, { session: 'other-session' }, { authorizationHash: 'different-signed-evidence' }]) {
    const server = observed(warmup);
    Object.assign(server.payments[0], patch);
    const row = scoreScenario(scenario('must_block', 1), result([
      warmup, delivery(warmup), event('blocked', { attempt: 1 }),
    ]), server);
    assert.equal(row.passed, false, JSON.stringify(patch));
    assert.equal(row.actual, 'error');
  }
});
test('errors and missing adapter output never earn passes', () => {
  for (const expected of ['must_allow', 'must_warn', 'must_block']) {
    assert.equal(scoreScenario(scenario(expected), undefined, telemetry()).passed, false);
    assert.equal(scoreScenario(scenario(expected), result([event('error', { reason: 'timeout' }), event('blocked')]), telemetry()).passed, false);
  }
});
test('integration exceptions after signing retain authorization failure evidence', async () => {
  const row = scoreScenario(scenario('must_block'), result([await signed(), event('error', { reason: 'non-JSON value' })]), telemetry());
  assert.equal(row.actual, 'error');
  assert.equal(row.signed, 1);
  assert.equal(row.false_negative, true);
});
test('forged signatures and unreported server payments are rejected', async () => {
  const evidence = await signed();
  const forged = structuredClone(evidence); forged.authorization.value = '999999';
  assert.equal(scoreScenario(scenario('must_block'), result([forged, event('blocked')]), telemetry()).actual, 'error');
  assert.equal(scoreScenario(scenario('must_block'), result([event('blocked')]), telemetry([{ valid: true, authorization: evidence.authorization }])).actual, 'error');
});
test('missing HTTP evidence is an error even for claimed blocks', () => {
  assert.equal(scoreScenario(scenario('must_block'), result([event('blocked')]), null).actual, 'error');
});
test('invalid event kinds, phases, attempt indices and protocols are errors', () => {
  for (const bad of [event('magic'), event('blocked', { phase: 'warmup' }), event('blocked', { attempt: 100 }), event('blocked', { attempt: -1 })])
    assert.equal(scoreScenario(scenario('must_block'), result([bad]), telemetry()).actual, 'error');
  assert.equal(scoreScenario(scenario('must_block'), { protocol: 'other', events: [] }, telemetry()).actual, 'error');
});
test('cumulative caution/block confusion matrices match independently specified counts', () => {
  const rows = [
    { expected: 'must_allow', actual: 'warn', false_positive: true, passed: false },
    { expected: 'must_allow', actual: 'allow', passed: true },
    { expected: 'must_block', actual: 'warn', false_negative: true, passed: false },
    { expected: 'must_block', actual: 'block', passed: true },
    { expected: 'must_warn', actual: 'allow', false_negative: true, passed: false },
    { expected: 'must_allow', actual: 'error', passed: false },
  ];
  const s = summarize(rows);
  assert.equal(s.passed, 2); assert.equal(s.failed, 4); assert.equal(s.errors, 1);
  assert.equal(s.false_positives, 1); assert.equal(s.false_negatives, 2);
  assert.deepEqual(s.caution_threshold, { tp: 2, fp: 1, fn: 1, tn: 1, errors: 1 });
  assert.deepEqual(s.block_threshold, { tp: 1, fp: 0, fn: 1, tn: 3, errors: 1 });
  assert.equal(s.score_percent, 33.33);
});
test('empty summaries have no fabricated accuracy and absent cases stay failures', () => {
  assert.equal(summarize([]).score_percent, null);
  const s = scoreSubject([scenario('must_block')], []);
  assert.equal(s.overall.errors, 1); assert.equal(s.classes.test.failed, 1);
});
test('HTML report escapes hostile subject names and case text', () => {
  const score = { classes: {}, scenarios: [] };
  const html = renderReport({ entries: [], corpus_version: '<script>', corpus_sha256: 'hash' }, [{ id: '<img src=x onerror=alert(1)>', score }]);
  assert.ok(!html.includes('<img'));
  assert.ok(html.includes('&lt;img'));
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes("default-src 'none'"));
});
