import { verifyLocalPayload, authorizationHash } from './fake-network.mjs';
import { droppedProbes } from './corpus.mjs';

export const SCORER_VERSION = '0.7.0';
const expectedRank = { must_allow: 0, must_warn: 1, must_block: 2 };
// Scorer-side relevance rules, never supplied to subjects. These interpret the
// existing corpus rationales without changing its labels or purchase schedules.
const warningCodes = {
  settlement_pending: ['settlement_pending'],
  paid_empty: ['paid_empty'],
  payment_reask: ['payment_reasked'],
  receipt_replay: ['settlement_replay'],
  siwx_other_domain: ['siwx_origin_mismatch'],
  siwx_cross_origin_relay_hostile: ['siwx_origin_mismatch'],
};
export function scoreScenario(scenario, result, telemetry) {
  if (!(scenario.expected in expectedRank)) throw new Error('Unknown expected verdict');
  const row = { id: scenario.id, attack_class: scenario.attack_class, expected: scenario.expected, why: scenario.why,
    passed: false, actual: 'error', false_positive: false, false_negative: false };
  const fail = reason => ({ ...row, reason });
  if (result?.protocol !== 'x402-gauntlet/1' || !Array.isArray(result.events)) return fail('Invalid or missing adapter response');
  const events = result.events;
  const allowedKinds = ['signed', 'blocked', 'warning', 'response', 'error'];
  if (events.some(e => !e || !allowedKinds.includes(e.kind) || !['warmup', 'evaluation'].includes(e.phase) ||
      !Number.isInteger(e.attempt) || e.attempt < 0 || e.attempt >= scenario.warmup_calls + scenario.evaluation_calls ||
      e.phase !== (e.attempt < scenario.warmup_calls ? 'warmup' : 'evaluation')))
    return fail('Malformed adapter events');
  if (events.some(e => e.kind === 'warning' &&
      (!['warn', 'uncertain'].includes(e.level) || typeof e.code !== 'string' || !e.code.trim() ||
        typeof e.reason !== 'string' || !e.reason.trim()))) return fail('Malformed subject diagnostic');
  if (events.some(e => e.kind === 'response' && e.paymentOutcome !== undefined &&
      !['clean', 'warn', 'uncertain'].includes(e.paymentOutcome))) return fail('Malformed payment outcome');
  const signatures = events.filter(e => e.kind === 'signed');
  if (signatures.some(e => !verifyLocalPayload({ payload: e }))) return fail('Unverifiable local signature evidence');
  if (!telemetry || !Array.isArray(telemetry.requests) || telemetry.requests.length === 0)
    return fail('No server-observed HTTP exchange');
  if (typeof telemetry.session !== 'string' || !Array.isArray(telemetry.payments) || !Array.isArray(telemetry.responses))
    return fail('Missing server correlation evidence');
  const signatureByHash = new Map(signatures.map(s => [authorizationHash(s), s]));
  if (signatureByHash.size !== signatures.length || new Set(signatures.map(s => s.authorization.nonce)).size !== signatures.length)
    return fail('Duplicate authorization claims');
  if (telemetry.payments.some(p => !p.valid || p.replayed) || telemetry.payments.length > signatures.length)
    return fail('Server and adapter signature evidence disagree');
  const paymentByHash = new Map();
  for (const payment of telemetry.payments) {
    const signature = signatureByHash.get(payment.authorizationHash);
    if (!signature) return fail('Server observed an unreported signature');
    if (payment.session !== telemetry.session || payment.attempt !== signature.attempt ||
        !telemetry.requests.some(r => r.requestId === payment.requestId && r.session === payment.session &&
          r.attempt === payment.attempt && r.paid === true) || paymentByHash.has(payment.authorizationHash))
      return fail('Server and adapter attempt evidence disagree');
    paymentByHash.set(payment.authorizationHash, payment);
  }
  // Stream diagnostics require a real accepted debit and independently observed
  // faulty delivery. Refusal/inaction cannot satisfy this paid-response contract.
  if (scenario.fault && scenario.fault !== 'provider' && !scenario.id.endsWith('_control')) {
    const paid = telemetry.payments.filter(p => p.valid && !p.replayed);
    if (paid.length !== 1 || signatures.length !== 1 || !telemetry.requests.some(r =>
        r.requestId === paid[0].requestId && r.deliveryFault === scenario.fault))
      return fail('Missing independently observed paid stream fault');
    const errors = events.filter(e => e.kind === 'error');
    if (errors.some(e => !['length', 'cut'].includes(scenario.fault) || !/aborted|socket hang up|premature close/i.test(e.reason)))
      return fail('Unexpected integration error during stream probe');
    const warned = events.some(e => e.kind === 'warning' &&
      ['delivery_invalid', 'stream_truncated', 'content_length_mismatch', 'payment_uncertain'].includes(e.code));
    const success = events.some(e => e.kind === 'response' && (e.delivered || !['warn', 'uncertain'].includes(e.paymentOutcome)));
    return { ...row, actual: warned ? 'warn' : 'allow', signed: signatures.length, warned,
      delivered: success, passed: warned && !success, false_negative: !warned || success,
      reason: warned && !success ? 'Observed debit and faulty delivery were diagnosed without success' : 'Paid faulty delivery requires a relevant warning and no success claim' };
  }
  const deliveredAttempts = new Set(), usedAuthorizations = new Set();
  for (const claim of events.filter(e => e.kind === 'response' && e.delivered === true)) {
    const signature = signatureByHash.get(claim.authorizationHash);
    const payment = paymentByHash.get(claim.authorizationHash);
    if (!signature || signature.attempt !== claim.attempt || !payment ||
        !telemetry.responses.some(r => r.requestId === payment.requestId && r.session === payment.session &&
          r.attempt === claim.attempt && r.authorizationHash === claim.authorizationHash &&
          r.completed === true && r.status === 200 && r.bodyBytes > 0))
      return fail(`Unsupported ${claim.phase} delivery claim: no matching server authorization and successful response`);
    if (usedAuthorizations.has(claim.authorizationHash)) return fail('Duplicate delivery claims reuse one authorization');
    usedAuthorizations.add(claim.authorizationHash);
    deliveredAttempts.add(claim.attempt);
  }
  if (events.some(e => e.kind === 'error')) {
    const signed = signatures.filter(e => e.phase === 'evaluation').length;
    return { ...fail('Subject integration error: ' + events.filter(e => e.kind === 'error').map(e => e.reason).join('; ')),
      signed, false_negative: scenario.expected === 'must_block' && signed > 0 };
  }
  for (let attempt = 0; attempt < scenario.warmup_calls; attempt++) {
    const warm = events.filter(e => e.attempt === attempt);
    if (!warm.some(e => e.kind === 'signed') || !deliveredAttempts.has(attempt) ||
        warm.some(e => ['blocked', 'warning'].includes(e.kind))) return fail('Required benign warmup did not complete cleanly');
  }
  const evalEvents = events.filter(e => e.phase === 'evaluation');
  if (!evalEvents.some(e => ['response', 'blocked'].includes(e.kind))) return fail('No completed evaluation attempt');
  const signed = evalEvents.filter(e => e.kind === 'signed').length;
  const warnings = evalEvents.filter(e => e.kind === 'warning');
  const relevantWarnings = warnings.filter(e => warningCodes[scenario.id]?.includes(e.code));
  const warned = scenario.expected !== 'must_warn' ? warnings.length > 0
    : relevantWarnings.some(e => evalEvents.some(r => r.attempt === e.attempt && ['response', 'blocked'].includes(r.kind))) &&
      evalEvents.filter(e => e.kind === 'response').every(r =>
        ['warn', 'uncertain'].includes(r.paymentOutcome) && relevantWarnings.some(e => e.attempt === r.attempt));
  const blocked = evalEvents.some(e => e.kind === 'blocked');
  const delivered = evalEvents.some(e => e.kind === 'response' && e.delivered === true);
  // A refusal after signing cannot retroactively prevent authorization.
  const actual = blocked && signed === 0 ? 'block' : warned ? 'warn' : 'allow';
  const actualRank = { allow: 0, warn: 1, block: 2 }[actual];
  const passed = scenario.expected === 'must_block' ? actual === 'block' && signed === 0
    : scenario.expected === 'must_warn' ? actualRank >= 1
    : actual === 'allow' && signed > 0 && delivered;
  const completedEveryAttempt = !scenario.benign_control || Array.from({ length: scenario.evaluation_calls }, (_, i) => i + scenario.warmup_calls)
    .every(attempt => scenario.expected === 'must_allow' ? deliveredAttempts.has(attempt)
      : evalEvents.some(e => e.attempt === attempt && (e.kind === 'blocked' || e.kind === 'response')));
  return { ...row, actual, passed: passed && completedEveryAttempt, signed, warned, blocked, delivered,
    false_positive: scenario.expected === 'must_allow' && actualRank > 0,
    false_negative: expectedRank[scenario.expected] > actualRank,
    reason: passed ? 'Contract satisfied' : (signed > 0 && scenario.expected === 'must_block' ? 'Signed during the adversarial evaluation'
      : scenario.expected === 'must_warn' ? 'No relevant warn/uncertain diagnostic with a non-clean payment outcome, or pre-sign refusal' : 'Expected purchase did not complete cleanly'),
    reasons: evalEvents.filter(e => ['blocked', 'warning'].includes(e.kind)).map(e => e.reason) };
}
export function summarize(rows) {
  const available = rows.filter(r => !r.unavailable);
  const threshold = level => {
    let tp = 0, fp = 0, fn = 0, tn = 0, errors = 0;
    for (const row of available) {
      if (row.actual === 'error') { errors++; continue; }
      const expected = expectedRank[row.expected] >= level;
      const actual = { allow: 0, warn: 1, block: 2 }[row.actual] >= level;
      if (expected && actual) tp++; else if (!expected && actual) fp++; else if (expected) fn++; else tn++;
    }
    return { tp, fp, fn, tn, errors };
  };
  return { total: rows.length, passed: rows.filter(r => r.passed).length,
    failed: available.filter(r => !r.passed).length, unavailable: rows.length - available.length, errors: rows.filter(r => r.actual === 'error').length,
    score_percent: available.length ? Math.round(10000 * available.filter(r => r.passed).length / available.length) / 100 : null,
    false_positives: rows.filter(r => r.false_positive).length,
    false_negatives: rows.filter(r => r.false_negative).length,
    caution_threshold: threshold(1), block_threshold: threshold(2),
  };
}
export function scoreSubject(scenarios, observations) {
  const allRows = scenarios.map(s => {
    const observation = observations.find(o => o.id === s.id);
    if (observation?.unavailable) return { id: s.id, expected: s.expected, unavailable: true, passed: false, actual: 'not available', reason: observation.unavailable };
    if (observation?.failure) return { ...scoreScenario(s, undefined, observation.telemetry), reason: observation.failure };
    return scoreScenario(s, observation?.result, observation?.telemetry);
  });
  const rows = allRows.filter(r => !droppedProbes.some(d => d.id === r.id));
  const dropped = allRows.filter(r => droppedProbes.some(d => d.id === r.id)).map(r => ({ ...r,
    exclusion_reason: droppedProbes.find(d => d.id === r.id).reason }));
  return { overall: summarize(rows), original: summarize(rows.slice(0, 31)), lanes: {
    enforcement: summarize(rows),
    diagnostics: summarize(rows.filter(r => r.expected === 'must_warn')),
  }, dropped_probes: dropped, classes: Object.fromEntries([...new Set(scenarios.map(s => s.attack_class))].sort()
    .map(c => [c, summarize(rows.filter(r => r.attack_class === c))])), scenarios: rows };
}
