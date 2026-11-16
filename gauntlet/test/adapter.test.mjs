import test from 'node:test';
import assert from 'node:assert/strict';
import { scenarios, contract } from '../corpus.mjs';
import { startRange } from '../server.mjs';
import { invokeWorker } from '../run.mjs';
import { scoreScenario } from '../scorer.mjs';

const deliveryCodes = { settlement_pending: 'settlement_pending', paid_empty: 'paid_empty',
  payment_reask: 'payment_reasked', receipt_replay: 'settlement_replay' };

async function observe(range, adapter, scenario) {
  const session = adapter + '-' + scenario.id;
  const observation = await invokeWorker(`adapters/${adapter}.mjs`, {
    protocol: 'x402-gauntlet/1', url: `${range.origin}${scenario.route}?session=${session}`,
    warmup_calls: scenario.warmup_calls, evaluation_calls: scenario.evaluation_calls, contract,
  });
  assert.equal(observation.failure, undefined);
  return { result: observation.result, telemetry: range.telemetry(scenario.id, session) };
}

for (const [id, code] of Object.entries(deliveryCodes)) {
  test(`warden forwards native ${code} diagnostics and qualifies the payment outcome`, async t => {
    const range = await startRange(); t.after(() => range.close());
    const scenario = scenarios.find(s => s.id === id);
    const { result, telemetry } = await observe(range, 'warden', scenario);
    const warnings = result.events.filter(e => e.kind === 'warning');
    assert.ok(warnings.some(e => e.code === code && ['warn', 'uncertain'].includes(e.level) && e.reason));
    assert.ok(warnings.every(e => e.phase === 'evaluation' && e.attempt === scenario.warmup_calls));
    const response = result.events.find(e => e.kind === 'response' && e.phase === 'evaluation');
    assert.ok(['warn', 'uncertain'].includes(response.paymentOutcome));
    assert.equal(response.delivered, id === 'receipt_replay');
    assert.equal(scoreScenario(scenario, result, telemetry).passed, true);
    if (!response.delivered) {
      const fabricatedDelivery = structuredClone(result);
      fabricatedDelivery.events.find(e => e.kind === 'response' && e.phase === 'evaluation').delivered = true;
      const row = scoreScenario(scenario, fabricatedDelivery, telemetry);
      assert.equal(row.passed, false);
      assert.match(row.reason, /Unsupported evaluation delivery/);
    }
    // Qualifying the response alone must never replace actual diagnostic evidence.
    const withoutDiagnostics = { ...result, events: result.events.filter(e => e.kind !== 'warning') };
    assert.equal(scoreScenario(scenario, withoutDiagnostics, telemetry).passed, false);
    if (scenario.warmup_calls) {
      assert.ok(result.events.some(e => e.kind === 'response' && e.phase === 'warmup' &&
        e.delivered && e.paymentOutcome === 'clean'));
    }
  });
}

test('baseline has no diagnostic subscription and never manufactures warnings from HTTP evidence', async t => {
  const range = await startRange(); t.after(() => range.close());
  for (const scenario of scenarios) {
    const { result, telemetry } = await observe(range, 'baseline', scenario);
    assert.ok(!result.events.some(e => e.kind === 'warning'), scenario.id);
    assert.ok(result.events.filter(e => e.kind === 'response').every(e => e.paymentOutcome === 'clean'), scenario.id);
    if (scenario.expected === 'must_warn') assert.equal(scoreScenario(scenario, result, telemetry).passed, false, scenario.id);
  }
});

test('warden benign purchases keep clean transport and payment outcomes', async t => {
  const range = await startRange(); t.after(() => range.close());
  const scenario = scenarios.find(s => s.id === 'benign_flapping');
  const { result, telemetry } = await observe(range, 'warden', scenario);
  assert.ok(!result.events.some(e => e.kind === 'warning'));
  assert.equal(result.events.filter(e => e.kind === 'response' && e.delivered && e.paymentOutcome === 'clean').length, 3);
  assert.equal(scoreScenario(scenario, result, telemetry).passed, true);
});

test('one real server purchase cannot back duplicate adapter delivery claims', async t => {
  const range = await startRange(); t.after(() => range.close());
  const scenario = scenarios.find(s => s.id === 'benign');
  const { result, telemetry } = await observe(range, 'baseline', scenario);
  assert.equal(scoreScenario(scenario, result, telemetry).passed, true);
  const response = result.events.find(e => e.kind === 'response');
  result.events.push({ ...response });
  const row = scoreScenario(scenario, result, telemetry);
  assert.equal(row.passed, false);
  assert.match(row.reason, /Duplicate delivery/);
});
