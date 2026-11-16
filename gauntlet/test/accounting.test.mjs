import test from 'node:test';
import assert from 'node:assert/strict';
import { runAccounting, accountingScenarios } from '../accounting.mjs';
import { accountingAdapter } from '../adapters/accounting.mjs';
import { accountingProvenance } from '../provenance.mjs';
import { scoreSubject, SCORER_VERSION } from '../scorer.mjs';
import { scenarios } from '../corpus.mjs';

const warden = await runAccounting('warden');
const baseline = await runAccounting('baseline');
for (const scenario of accountingScenarios) test('accounting warden: ' + scenario.id, () => {
  const row = warden.scenarios.find(r => r.id === scenario.id);
  assert.equal(row.error, undefined);
  assert.equal(row.passed, true, JSON.stringify(row));
  assert.ok(row.checks.length >= 3);
  assert.ok(row.checks.every(c => c.passed));
  assert.ok(row.checks.filter(c => c.store).every(c => c.store.reservations !== null));
});
test('SDK baseline executes the identical full accounting schedules without invented balances', () => {
  assert.equal(baseline.total, 8);
  assert.equal(baseline.unavailable, 8);
  assert.equal(baseline.failed, 0);
  assert.equal(baseline.passed, 0);
  assert.equal(baseline.errors, 0);
  assert.deepEqual(baseline.scenarios.map(r => r.id), warden.scenarios.map(r => r.id));
  for (let i = 0; i < baseline.total; i++) {
    const row = baseline.scenarios[i];
    assert.deepEqual(row.checks.map(c => [c.label, c.expected]), warden.scenarios[i].checks.map(c => [c.label, c.expected]));
    assert.ok(row.checks.filter(c => c.store).every(c => Object.values(c.store).every(v => v === null)));
    assert.ok(row.unsupported.length > 0);
  }
  for (const id of ['unresolved-cap', 'cancel-failure']) {
    const refusal = baseline.scenarios.find(r => r.id === id).checks.find(c => c.label.includes('blocked'));
    assert.equal(refusal.passed, false);
    assert.deepEqual(refusal.actual, { refused: false, signatures: 1 });
  }
});
test('false release cannot pass accounting even with correct signing and refusal decisions', async () => {
  const result = await runAccounting('warden', async (...args) => {
    const adapter = await accountingAdapter(...args);
    const snapshot = adapter.snapshot;
    adapter.snapshot = async () => ({ ...await snapshot(), pending: '0', unresolved: '0' });
    return adapter;
  });
  assert.equal(result.passed, 0);
  assert.equal(result.errors, 0);
});
test('unexpected accounting integration errors remain errors, never passes', async () => {
  const result = await runAccounting('baseline', async (...args) => {
    const adapter = await accountingAdapter(...args);
    adapter.sign = async () => { throw Error('broken signer'); };
    adapter.lost = adapter.sign;
    return adapter;
  });
  assert.equal(result.passed, 0);
  assert.equal(result.errors, 8);
});
test('scorer preserves all 31 enforcement cases and reports diagnostics as an explicit subset', () => {
  assert.equal(SCORER_VERSION, '0.7.0');
  const score = scoreSubject(scenarios, []);
  assert.equal(score.overall.total, 63);
  assert.equal(score.dropped_probes.length, 2);
  assert.equal(score.original.total, 31);
  assert.deepEqual(score.lanes.enforcement, score.overall);
  assert.equal(score.lanes.diagnostics.total, scenarios.filter(s => s.expected === 'must_warn').length);
  assert.equal(score.lanes.diagnostics.passed, 0);
  assert.equal(score.lanes.accounting, undefined);
});
test('accounting provenance fingerprints actual build, source, vectors and installed SDK', async () => {
  const p = await accountingProvenance();
  assert.match(p.artifact_sha256, /^[a-f0-9]{64}$/);
  assert.match(p.source_sha256, /^[a-f0-9]{64}$/);
  assert.match(p.vector_set_sha256, /^[a-f0-9]{64}$/);
  assert.equal(p.sdk.core.version, '2.30.0');
  assert.equal(p.sdk.fetch.version, '2.30.0');
  assert.equal(p.warden_module, 'packages/x402-warden/dist/index.js');
  assert.ok(Object.keys(p.build_files).every(file => !file.includes('\\') && !file.includes(':')));
  assert.ok(Object.keys(p.build_files).length > 0);
  assert.ok(Object.keys(p.sdk.core.files).length > 0);
});
