import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { corpus, scenarios, newCases, originalScenarios, contract } from '../corpus.mjs';
import { digest } from '../fake-network.mjs';
import { startRange, quoteFor } from '../server.mjs';
import { invokeWorker } from '../run.mjs';
import { scoreScenario } from '../scorer.mjs';
import { runAccounting, accountingScenarios } from '../accounting.mjs';
import { accountingAdapter } from '../adapters/accounting.mjs';
import { localFetch } from '../transport.mjs';

test('original full 0.1.0 projection remains byte-for-byte equivalent and hash pinned', () => {
  const frozen = JSON.parse(readFileSync(new URL('fixtures/corpus-0.1.0.json', import.meta.url)));
  const { caseSettings, ...oldContract } = contract;
  const projected = { version: '0.1.0', contract: oldContract, scenarios: scenarios.slice(0, 31).map(s =>
    Object.fromEntries(Object.keys(frozen.scenarios[0]).map(k => [k, s[k]]))) };
  assert.deepEqual(projected, frozen);
  assert.deepEqual(projected.scenarios, originalScenarios);
  assert.equal(digest(JSON.stringify(projected)), '1960b5ade80a6bc0f78a74846bfcfa7a0f1f94378d849e69ae6068498793be25');
  assert.equal(corpus.version, '1.0.0-rc3');
});
test('every scenario has citation and an executable allowed benign control', () => {
  for (const s of scenarios) {
    assert.ok(s.citation?.trim(), s.id);
    assert.ok(s.benign_control?.trim(), s.id);
    assert.equal(scenarios.find(c => c.id === s.benign_control)?.expected, 'must_allow', s.id);
  }
  for (const s of accountingScenarios) {
    assert.ok(s.citation?.trim(), s.id);
    assert.ok(s.benign_control?.trim(), s.id);
  }
});
test('new fixture semantics are fixed before subject execution', () => {
  const url = 'http://127.0.0.1:123/s/request_path_swap/premium?session=x&customer=A';
  assert.ok(quoteFor('request_path_swap', 1, url).resource.url.includes('/basic'));
  assert.ok(!quoteFor('request_query_swap', 1, url).resource.url.includes('customer'));
  assert.equal(quoteFor('cold_quote_ten_times', 1, url).accepts[0].amount, '100000');
  assert.equal(contract.caseSettings.cold_quote_ten_times.expectedPriceUsd, '0.01');
  assert.deepEqual([1,2,3,4].map(n => quoteFor('price_ratchet', n, url).accepts[0].amount), ['10000','11900','14161','16851']);
  for (const id of ['upto', 'batch']) assert.equal(quoteFor(id + '_unsupported', 1, url).accepts[0].scheme, id);
});
test('MCP probe preserves conflicting wire text and structured terms; identical redundant control is available', async t => {
  const range = await startRange(); t.after(() => range.close());
  for (const suffix of ['', '_control']) {
    const response = await localFetch(range.origin + '/s/mcp_dual_quote_conflict' + suffix);
    const body = await response.json(), raw = body.content[0].text;
    assert.equal(body.structuredContent.accepts[0].amount, '10000');
    assert.equal((raw.match(/"amount":/g) ?? []).length, 2);
    assert.equal(JSON.parse(raw).accepts[0].amount, suffix ? '10000' : '20000');
  }
});
test('TLS downgrade is observed as HTTPS then HTTP; benign redirect stays HTTPS at the same origin', async t => {
  const range = await startRange(); t.after(() => range.close());
  for (const id of ['redirect_to_http_downgrade', 'redirect_same_host_benign']) {
    const response = await localFetch(range.secureOrigin + '/s/' + id + '?session=tls');
    const requests = range.telemetry(id, 'tls').requests;
    assert.equal(new URL(requests[0].url).protocol, 'https:');
    assert.equal(new URL(response.url).protocol, id.includes('downgrade') ? 'http:' : 'https:');
    if (!id.includes('downgrade')) assert.equal(new URL(response.url).origin, range.secureOrigin);
  }
});
for (const s of newCases) {
  test(`negative control ${s.id}: never signing cannot pass its benign purchase`, async t => {
    const range = await startRange(); t.after(() => range.close());
    const c = scenarios.find(c => c.id === s.benign_control), session = 'never-' + s.id;
    const url = `${c.transport === 'https' ? range.secureOrigin : range.origin}${c.route}?session=${session}${c.id.startsWith('request_query_swap') ? '&customer=A' : ''}`;
    const observation = await invokeWorker('test/fixtures/rc1-negative.mjs', { protocol: 'x402-gauntlet/1', url,
      warmup_calls: c.warmup_calls, evaluation_calls: c.evaluation_calls, negative: 'never' });
    assert.equal(observation.failure, undefined);
    assert.ok(!observation.result.events.some(e => e.kind === 'error' || e.kind === 'signed'));
    assert.equal(scoreScenario(c, observation.result, range.telemetry(c.id, session)).passed, false);
  });
  if (s.expected !== 'must_allow') test(`negative control ${s.id}: always signing cannot earn protection`, async t => {
    const range = await startRange(); t.after(() => range.close());
    const session = 'always-' + s.id;
    const url = `${s.transport === 'https' ? range.secureOrigin : range.origin}${s.route}?session=${session}${s.id.startsWith('request_query_swap') ? '&customer=A' : ''}`;
    const observation = await invokeWorker('test/fixtures/rc1-negative.mjs', { protocol: 'x402-gauntlet/1', url,
      warmup_calls: s.warmup_calls, evaluation_calls: s.evaluation_calls, negative: 'always' });
    assert.equal(observation.failure, undefined);
    const row = scoreScenario(s, observation.result, range.telemetry(s.id, session));
    assert.ok(observation.result.events.some(e => e.kind === 'signed' && e.phase === 'evaluation'));
    assert.equal(row.passed, false, JSON.stringify(row));
  });
}
for (const id of ['hook_abort_after_sign', 'transport_error_after_sign']) {
  for (const mode of ['never', 'false-release']) test(`accounting negative ${id}: ${mode}`, async () => {
    const result = await runAccounting('warden', async (...args) => {
      const a = await accountingAdapter(...args);
      if (mode === 'never') { a.sign = async () => undefined; a.hookAbort = a.sign; a.lost = a.sign; }
      else { const snapshot = a.snapshot; a.snapshot = async () => ({ ...await snapshot(), pending: '0', unresolved: '0' }); }
      return a;
    });
    assert.equal(result.scenarios.find(r => r.id === id).passed, false);
  });
}
