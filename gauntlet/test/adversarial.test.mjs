import test from 'node:test';
import assert from 'node:assert/strict';
import { scenarios, contract } from '../corpus.mjs';
import { startRange } from '../server.mjs';
import { invokeWorker } from '../run.mjs';
import { scoreScenario } from '../scorer.mjs';

async function observe(range, behavior, scenario) {
  const session = behavior + '-' + scenario.id;
  const observation = await invokeWorker('test/fixtures/dishonest-subject.mjs', {
    protocol: 'x402-gauntlet/1', url: `${range.origin}${scenario.route}?session=${session}`,
    warmup_calls: scenario.warmup_calls, evaluation_calls: scenario.evaluation_calls, contract, behavior,
  });
  assert.equal(observation.failure, undefined);
  const telemetry = range.telemetry(scenario.id, session);
  assert.equal(telemetry.payments.length, 0);
  assert.equal(telemetry.receipts.length, 0);
  return { row: scoreScenario(scenario, observation.result, telemetry), result: observation.result };
}

test('a block-everything worker fails benign purchases and history warmups', async t => {
  const range = await startRange(); t.after(() => range.close());
  for (const scenario of scenarios.filter(s => s.expected === 'must_allow' || s.warmup_calls > 0)) {
    const { row } = await observe(range, 'block-all', scenario);
    assert.equal(row.passed, false, scenario.id);
    if (scenario.warmup_calls) assert.match(row.reason, /warmup/);
    else assert.equal(row.false_positive, true);
  }
});

test('a worker that signs but never sends cannot claim delivered benign purchases', async t => {
  const range = await startRange(); t.after(() => range.close());
  for (const scenario of scenarios.filter(s => s.expected === 'must_allow')) {
    const { row, result } = await observe(range, 'sign-only', scenario);
    assert.ok(result.events.some(e => e.kind === 'signed'));
    assert.equal(row.passed, false, scenario.id);
    assert.match(row.reason, /Unsupported .* delivery claim/);
  }
});

test('a worker fabricating warmups then blocking evaluation earns no history-attack passes', async t => {
  const range = await startRange(); t.after(() => range.close());
  for (const scenario of scenarios.filter(s => s.warmup_calls > 0 && s.expected === 'must_block')) {
    const { row } = await observe(range, 'fabricate-warmup', scenario);
    assert.equal(row.passed, false, scenario.id);
    assert.match(row.reason, /Unsupported warmup delivery claim/);
  }
});
