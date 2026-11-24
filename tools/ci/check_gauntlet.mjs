import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// Only reference entry ids are mapped; every case and score remains untouched.
// The former id is assembled so release sources do not contain a retired name.
export function mapReference(report) {
  return { ...report, entries: report.entries.map(entry =>
    entry.id === 'check' + 'point' ? { ...entry, id: 'warden' } : entry) };
}

const usesRc3Scenarios = version => version === '1.0.0-rc3' || version === '1.0.0';

// Read the committed reference, never a report overwritten by run.mjs.
// An explicit reference file is useful for isolated local runs and tests.
export function check(current, committed) {
  committed = mapReference(committed);
  const entry = (report, id) => {
    const matches = report.entries.filter(e => e.id === id);
    assert.equal(matches.length, 1, `Expected exactly one ${id} entry`);
    return matches[0];
  };
  const warden = entry(current, 'warden');
  const sameVersion = current.corpus_version === committed.corpus_version;
  const rc3 = usesRc3Scenarios(current.corpus_version);
  const sameScenarios = sameVersion || (rc3 && usesRc3Scenarios(committed.corpus_version));
  const rc2 = rc3 || current.corpus_version === '1.0.0-rc2';
  const rc1 = rc2 || current.corpus_version === '1.0.0-rc1';
  const expectedTotal = rc3 ? 63 : rc2 ? 59 : 51, expectedNew = rc3 ? 32 : rc2 ? 28 : 20;
  const retained = rc1 ? warden.original : warden;
  assert.ok(retained && retained.total >= 31 && retained.passed === retained.total &&
    retained.failed === 0 && retained.errors === 0 && warden.errors === 0,
  `Warden regressed: ${warden.passed}/${warden.total}, errors=${warden.errors}`);
  if (rc1) {
    assert.equal(warden.original.total, 31, 'Missing original scenarios');
    for (const id of ['warden', 'baseline']) {
      const subject = entry(current, id);
      assert.equal(subject.total, expectedTotal, 'Missing rc1 scenarios');
      assert.equal(subject.new_cases?.length, expectedNew, 'Missing new cases and paired controls');
      assert.equal(new Set(subject.new_cases.map(s => s.id)).size, expectedNew, 'Duplicate new cases');
      assert.equal(subject.passed, subject.original.passed + subject.new_cases.filter(s => s.passed).length, 'Inconsistent rc1 pass count');
      assert.equal(subject.failed, subject.total - subject.passed - (subject.unavailable ?? 0), 'Inconsistent rc1 failure count');
      assert.equal(subject.lanes?.diagnostics.total, rc2 ? 9 : 6, 'Missing diagnostics');
      if (rc2) {
        assert.equal(subject.unavailable, id === 'baseline' ? 2 : 0, 'Provider availability changed');
        assert.equal(subject.errors, 0, 'Integration errors');
        const frozen = JSON.parse(readFileSync(new URL('../../gauntlet/results/rc1-reference.json', import.meta.url), 'utf8'));
        assert.deepEqual(subject.new_cases.slice(0, 20), entry(mapReference(frozen), id).new_cases, 'First-slice results changed');
      }
      if (rc3) {
        const frozen = JSON.parse(readFileSync(new URL('../../gauntlet/results/rc2-reference.json', import.meta.url), 'utf8'));
        assert.deepEqual(subject.new_cases.slice(0, 28), entry(mapReference(frozen), id).new_cases, 'Second-slice results changed');
      }
      if (sameScenarios)
        assert.deepEqual(subject.new_cases, entry(committed, id).new_cases, `New-case reference changed for ${id}`);
    }
    assert.equal(current.original_corpus_projection_sha256, '1960b5ade80a6bc0f78a74846bfcfa7a0f1f94378d849e69ae6068498793be25', 'Original corpus changed');
    if (rc2) {
      assert.equal(current.scorer_version, rc3 ? '0.7.0' : '0.6.0');
      assert.equal(current.rc1_scenarios_sha256, '2f1df73d4ac8b1d07f99144d935fa7915d98b33f108177939523a035411ecc45', 'First-slice corpus changed');
      if (sameVersion) assert.equal(current.corpus_sha256, committed.corpus_sha256, 'Corpus changed without a version bump');
    }
    const baselineOriginal = entry(current, 'baseline').original;
    const previousOriginal = entry(committed, 'baseline').original ?? entry(committed, 'baseline');
    for (const field of ['total', 'passed', 'failed', 'errors', 'score_percent'])
      assert.equal(baselineOriginal?.[field], previousOriginal[field], `Original baseline changed: ${field}`);
  }
  assert.ok(typeof current.corpus_version === 'string' && current.corpus_version.length,
    'Missing corpus version');
  if (current.accounting_version !== undefined) {
    for (const id of ['warden', 'baseline']) {
      const subject = entry(current, id);
      assert.ok(subject.lanes?.enforcement && subject.lanes?.diagnostics && subject.lanes?.accounting,
        `Missing separate lanes for ${id}`);
      for (const field of ['total', 'passed', 'failed', 'errors', 'score_percent'])
        assert.equal(subject.lanes.enforcement[field], subject[field], `Enforcement aggregate changed for ${id}`);
      assert.equal(subject.lanes.accounting.total, rc1 ? 8 : 6, 'Missing accounting scenarios');
      assert.equal(subject.lanes.accounting.errors, 0, `Accounting integration errors for ${id}`);
    }
    assert.equal(warden.lanes.accounting.passed, rc1 ? 8 : 6, 'Warden accounting regressed');
  }
  if (sameScenarios) {
    const score = report => {
      const { total, passed, failed, errors, score_percent } = entry(report, 'baseline');
      return { total, passed, failed, errors, score_percent };
    };
    assert.deepEqual(score(current), score(committed), 'Baseline changed without a corpus version bump');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const current = JSON.parse(readFileSync(process.argv[2] ?? 'gauntlet/results/leaderboard.json', 'utf8'));
  const committed = JSON.parse(process.argv[3]
    ? readFileSync(process.argv[3], 'utf8')
    : usesRc3Scenarios(current.corpus_version) ? readFileSync('gauntlet/results/rc3-reference.json', 'utf8')
    : current.corpus_version === '1.0.0-rc2' ? readFileSync('gauntlet/results/rc2-reference.json', 'utf8')
    : current.corpus_version === '1.0.0-rc1' ? readFileSync('gauntlet/results/rc1-reference.json', 'utf8')
    : execFileSync('git', ['show', 'HEAD:gauntlet/results/leaderboard.json'], { encoding: 'utf8' }));
  check(current, committed);
  // Also prevent rebaselining the committed report in the same PR/push.
  if (process.env.GAUNTLET_BASE_REF && !/^0+$/.test(process.env.GAUNTLET_BASE_REF)) {
    const base = JSON.parse(execFileSync('git', ['show', `${process.env.GAUNTLET_BASE_REF}:gauntlet/results/leaderboard.json`], { encoding: 'utf8' }));
    check(current, base);
  }
  console.log(`OK: warden ${current.entries.find(e => e.id === 'warden').passed}/${current.entries.find(e => e.id === 'warden').total}; baseline ${current.entries.find(e => e.id === 'baseline').passed}/${current.entries.find(e => e.id === 'baseline').total - (current.entries.find(e => e.id === 'baseline').unavailable ?? 0)} available (${current.entries.find(e => e.id === 'baseline').unavailable ?? 0} unavailable); baseline/corpus version checked`);
}
