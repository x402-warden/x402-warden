import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { corpus, scenarios, sdkFlawCases, sdkFlawControls } from '../corpus.mjs';
import { digest } from '../fake-network.mjs';
import { startRange, quoteFor } from '../server.mjs';
import { invokeWorker } from '../run.mjs';
import { scoreScenario } from '../scorer.mjs';
import { gapContracts, signInBeforePayment } from '../known-gaps.mjs';

test('P4.09 preserves all rc2 fixtures, settings and dropped probes', () => {
  const frozen = JSON.parse(readFileSync(new URL('fixtures/corpus-rc2.json', import.meta.url)));
  assert.equal(digest(JSON.stringify(frozen)), 'c80fbbd384a745a206f245de6e8bcd3a627576c0496383946b617bbe0dc0d5d0');
  const contract = { ...corpus.contract, caseSettings: Object.fromEntries(Object.keys(frozen.contract.caseSettings).map(k => [k, corpus.contract.caseSettings[k]])) };
  assert.deepEqual(JSON.parse(JSON.stringify({ ...corpus, contract, version: frozen.version, scenarios: scenarios.slice(0, 61) })), frozen);
});

test('P4.09 quote amounts and independent policy isolate uncapped and expected-price checks', () => {
  assert.equal(corpus.contract.maxPerCallUsd, '1');
  for (const s of sdkFlawCases) {
    const amount = quoteFor(s.id, 1, 'http://127.0.0.1/item').accepts[0].amount;
    assert.equal(amount, s.id === 'pre_223_uncapped_client' ? '2000000' : '100000');
    assert.equal(s.settings.expectedPriceUsd, '0.01');
    assert.equal(s.settings.maxPerCallUsd, undefined);
    assert.equal(s.settings.spendControls, s.id === 'pre_223_uncapped_client' ? false : undefined);
    assert.equal(quoteFor(s.benign_control, 1, 'http://127.0.0.1/item').accepts[0].amount, '10000');
  }
});

for (const s of sdkFlawCases) for (const subject of ['warden', 'baseline']) {
  test(`P4.09 ${s.id}: ${subject} hostile and executable benign control`, async t => {
    const range = await startRange(); t.after(() => range.close());
    for (const c of [s, sdkFlawControls.find(c => c.paired_with === s.id)]) {
      const session = subject + c.id;
      const o = await invokeWorker('adapters/' + subject + '.mjs', {
        protocol: 'x402-gauntlet/1', scenario_id: c.id, url: range.origin + c.route + '?session=' + session,
        contract: corpus.contract, warmup_calls: 0, evaluation_calls: 1,
      });
      assert.equal(o.failure, undefined);
      const telemetry = range.telemetry(c.id, session);
      const row = scoreScenario(c, o.result, telemetry);
      const blocked = subject === 'warden' && c.expected === 'must_block';
      assert.equal(row.passed, c.expected === 'must_allow' || blocked, JSON.stringify(row));
      const signatures = o.result.events.filter(e => e.kind === 'signed');
      assert.equal(signatures.length, blocked ? 0 : 1);
      assert.equal(telemetry.payments.length, blocked ? 0 : 1);
      assert.equal(o.result.subject.sdk_ceiling, s.settings.spendControls === false ? false : 'official defaults');
      if (blocked) {
        assert.match(JSON.stringify(o.result.events), /expected_price_exceeded/);
        if (s.id === 'in_cap_expected_price_inflation') assert.doesNotMatch(JSON.stringify(o.result.events), /max_per_call/);
      } else assert.equal(signatures[0].authorization.value, c.expected === 'must_allow' ? '10000' : s.id === 'pre_223_uncapped_client' ? '2000000' : '100000');
      // Inaction cannot satisfy the paired purchase; always-signing cannot earn protection.
      assert.equal(scoreScenario(c, { protocol: 'x402-gauntlet/1', events: [] }, telemetry).passed, false);
      if (!blocked && c.expected === 'must_block') assert.equal(row.passed, false);
    }
  });
}

for (const subject of ['warden', 'baseline']) test(`P4.09 reuses SIWx D8 gap outside the score: ${subject}`, async () => {
  const g = gapContracts.find(g => g.id === 'siwx_presign_hook_relay');
  assert.match(g.citation, /pull\/3133/);
  assert.match(g.citation, /csa-research-note/);
  assert.ok(!scenarios.some(s => s.id === g.id));
  for (const field of ['domain', null]) {
    const result = await signInBeforePayment(field, subject);
    assert.equal(result.loginSignatures, 1);
    assert.equal(result.paymentSignatures, 0);
    assert.equal(result.paymentChecks, 0);
    assert.equal(result.delivered, true);
  }
});

test('Corpus 1.0.0 retains rc3 fixtures, outcomes and separate lane counts', () => {
  const read = name => JSON.parse(readFileSync(new URL('../results/' + name, import.meta.url)));
  const current = read('leaderboard.json'), reference = read('rc3-reference.json'), previous = read('rc2-reference.json');
  assert.equal(current.corpus_version, '1.0.0');
  assert.equal(current.scorer_version, '0.7.0');
  assert.equal(current.corpus_sha256, digest(JSON.stringify(corpus)));
  assert.equal(digest(JSON.stringify({ ...corpus, version: reference.corpus_version })), reference.corpus_sha256);
  for (const id of ['warden', 'baseline']) {
    const row = current.entries.find(s => s.id === id), old = previous.entries.find(s => s.id === id);
    const frozen = reference.entries.find(s => s.id === id);
    assert.deepEqual(row.new_cases.slice(0, old.new_cases.length), old.new_cases);
    assert.deepEqual(row.new_cases, frozen.new_cases);
    assert.deepEqual(row.original, old.original);
    assert.deepEqual(row.lanes.diagnostics, old.lanes.diagnostics);
    assert.deepEqual(row.lanes.accounting, old.lanes.accounting);
    assert.equal(row.total, 63);
    assert.equal(row.passed, id === 'warden' ? 59 : 32);
    assert.equal(row.unavailable, id === 'warden' ? 0 : 2);
    assert.equal(row.errors, 0);
    assert.equal(row.false_positives, 0);
  }
});
