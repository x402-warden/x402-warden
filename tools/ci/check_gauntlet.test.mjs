import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { check, mapReference } from './check_gauntlet.mjs';

const report = () => ({ corpus_version: '0.1.0', entries: [
  { id: 'warden', total: 31, passed: 31, failed: 0, errors: 0, score_percent: 100 },
  { id: 'baseline', total: 31, passed: 12, failed: 19, errors: 0, score_percent: 38.71 },
] });
test('unchanged scores pass; timestamp/hash changes do not change scores', () => {
  check({ ...report(), generated_at: 'new', files: { source: 'new hash' } }, report());
});
test('warden regressions, errors, missing cases and missing subjects fail', () => {
  for (const values of [{ passed: 30 }, { errors: 1 }, { total: 30, passed: 30 }]) {
    const current = report(); Object.assign(current.entries[0], values);
    assert.throws(() => check(current, report()), /Warden regressed/);
  }
  assert.throws(() => check({ ...report(), entries: [] }, report()), /warden/);
});
test('baseline changes require a corpus version bump', () => {
  const current = report(); Object.assign(current.entries[1], { passed: 13, failed: 18, score_percent: 41.94 });
  assert.throws(() => check(current, report()), /Baseline changed/);
  current.corpus_version = '0.2.0'; check(current, report());
});
test('a corpus bump cannot hide a warden regression', () => {
  const current = report(); current.corpus_version = '0.2.0'; current.entries[0].passed = 30;
  assert.throws(() => check(current, report()), /Warden regressed/);
});

test('accounting failures cannot hide behind unchanged enforcement scores', () => {
  const current = report(); current.accounting_version = '0.1.0';
  for (const subject of current.entries) subject.lanes = {
    enforcement: { ...subject }, diagnostics: { total: 5 },
    accounting: { total: 6, passed: subject.id === 'warden' ? 6 : 0, errors: 0 },
  };
  check(current, report());
  current.entries[0].lanes.accounting.passed = 5;
  assert.throws(() => check(current, report()), /accounting regressed/);
  current.entries[0].lanes.accounting.passed = 6;
  current.entries[1].lanes.accounting.errors = 1;
  assert.throws(() => check(current, report()), /integration errors/);
  current.entries[1].lanes.accounting.errors = 0;
  current.entries[0].lanes.enforcement.total = 37;
  assert.throws(() => check(current, report()), /aggregate changed/);
});

const rc1Report = () => {
  const current = report();
  current.corpus_version = '1.0.0-rc1';
  current.accounting_version = '0.2.0-rc1';
  current.original_corpus_projection_sha256 = '1960b5ade80a6bc0f78a74846bfcfa7a0f1f94378d849e69ae6068498793be25';
  for (const subject of current.entries) {
    subject.original = { ...subject };
    subject.new_cases = Array.from({ length: 20 }, (_, i) => ({ id: 'new-' + i, passed: i < 19, actual: 'allow' }));
    subject.total = 51; subject.passed += 19; subject.failed = 51 - subject.passed;
    subject.score_percent = Math.round(10000 * subject.passed / 51) / 100;
    subject.lanes = { enforcement: Object.fromEntries(['total','passed','failed','errors','score_percent'].map(k => [k, subject[k]])),
      diagnostics: { total: 6 }, accounting: { total: 8, passed: subject.id === 'warden' ? 8 : 0, errors: 0 } };
  }
  return current;
};
test('rc1 retains measured gaps while rejecting original regressions, missing cases and changed outcomes', () => {
  const reference = rc1Report();
  check(rc1Report(), reference);
  for (const mutate of [
    r => { r.entries[0].original.passed--; },
    r => { r.entries[0].total--; },
    r => { r.entries[0].new_cases[0].actual = 'block'; },
    r => { r.entries[0].new_cases[0].passed = false; },
    r => { r.entries[0].lanes.accounting.total--; },
    r => { r.original_corpus_projection_sha256 = 'changed'; },
  ]) { const current = rc1Report(); mutate(current); assert.throws(() => check(current, reference)); }
});

test('rc2 protects the frozen slices, availability, lane counts and exact measured reference', () => {
  const reference = JSON.parse(readFileSync(new URL('../../gauntlet/results/rc2-reference.json', import.meta.url), 'utf8'));
  check(mapReference(structuredClone(reference)), reference);
  for (const mutate of [
    r => { r.entries[0].original.passed--; },
    r => { r.entries[0].new_cases[0].actual = 'changed'; },
    r => { r.entries[0].new_cases.at(-1).actual = 'changed'; },
    r => { r.entries[1].unavailable = 0; },
    r => { r.entries[1].new_cases.at(-1).unavailable = false; },
    r => { r.entries[0].lanes.diagnostics.total--; },
    r => { r.entries[0].lanes.accounting.total--; },
    r => { r.entries[1].errors++; },
    r => { r.rc1_scenarios_sha256 = 'changed'; },
    r => { r.corpus_sha256 = 'changed'; },
    r => { r.scorer_version = '0.5.0'; },
  ]) { const current = mapReference(structuredClone(reference)); mutate(current); assert.throws(() => check(current, reference)); }
});

test('rc3 protects retained rc2 outcomes and the expanded measured reference', () => {
  const read = name => JSON.parse(readFileSync(new URL(`../../gauntlet/results/${name}-reference.json`, import.meta.url), 'utf8'));
  const reference = read('rc3');
  const previous = read('rc2');
  check(mapReference(structuredClone(reference)), reference);
  check(mapReference(structuredClone(reference)), previous);
  check(mapReference(structuredClone(reference)), read('rc1'));
  for (const mutate of [
    r => { r.entries[0].original.passed--; },
    r => { r.entries[1].original.passed++; },
    r => { r.entries[0].total--; },
    r => { r.entries[1].new_cases.pop(); },
    r => { r.entries[0].new_cases.at(-1).id = r.entries[0].new_cases[0].id; },
    r => { r.entries[0].new_cases[0].actual = 'changed'; },
    r => { r.entries[1].new_cases[27].actual = 'changed'; },
    r => { r.entries[0].new_cases.at(-1).actual = 'changed'; },
    r => { r.entries[1].new_cases.at(-1).passed = false; },
    r => { r.entries[0].passed--; },
    r => { r.entries[1].failed++; },
    r => { r.entries[1].unavailable = 0; },
    r => { r.entries[1].new_cases[27].unavailable = false; },
    r => { r.entries[0].lanes.diagnostics.total--; },
    r => { r.entries[0].lanes.accounting.total--; },
    r => { r.entries[0].lanes.accounting.passed--; },
    r => { r.entries[1].errors++; },
    r => { r.original_corpus_projection_sha256 = 'changed'; },
    r => { r.rc1_scenarios_sha256 = 'changed'; },
    r => { r.corpus_sha256 = 'changed'; },
    r => { r.scorer_version = '0.6.0'; },
    r => { r.entries[1].score_percent++; },
  ]) {
    const current = mapReference(structuredClone(reference)); mutate(current);
    assert.throws(() => check(current, reference));
  }
  // A previous-version comparison must still protect both historical slices.
  for (const index of [0, 20, 27]) for (const subject of [0, 1]) {
    const current = mapReference(structuredClone(reference));
    current.entries[subject].new_cases[index].actual = 'changed';
    assert.throws(() => check(current, previous), index < 20 ? /First-slice/ : /Second-slice/);
  }
});

test('1.0.0 preserves rc3 outcomes while allowing the versioned corpus digest to change', () => {
  const reference = JSON.parse(readFileSync(new URL('../../gauntlet/results/rc3-reference.json', import.meta.url), 'utf8'));
  const release = mapReference(structuredClone(reference));
  release.corpus_version = '1.0.0';
  release.corpus_sha256 = 'release corpus digest';
  check(release, reference);
  const changedCase = structuredClone(release);
  changedCase.entries[0].new_cases.at(-1).actual = 'changed';
  assert.throws(() => check(changedCase, reference), /New-case reference changed/);
  const changedScore = structuredClone(release);
  changedScore.entries[1].score_percent++;
  changedScore.entries[1].lanes.enforcement.score_percent++;
  assert.throws(() => check(changedScore, reference), /Baseline changed/);
  assert.throws(() => check({ ...release, corpus_sha256: 'different digest' }, release), /Corpus changed/);
});

test('frozen reference id mapping changes only the subject id, without mutating evidence', () => {
  for (const version of ['rc1', 'rc2', 'rc3']) {
    const reference = JSON.parse(readFileSync(new URL(`../../gauntlet/results/${version}-reference.json`, import.meta.url), 'utf8'));
    for (const entry of reference.entries) if (entry.id === 'warden') entry.id = 'check' + 'point';
    const before = structuredClone(reference);
    const current = mapReference(reference);
    assert.deepEqual(reference, before);
    assert.deepEqual(current, { ...reference, entries: reference.entries.map(e =>
      e.id === 'check' + 'point' ? { ...e, id: 'warden' } : e) });
    check(current, reference);
    for (const subject of current.entries) for (let i = 0; i < subject.new_cases.length; i++) {
      const changed = structuredClone(current);
      changed.entries.find(e => e.id === subject.id).new_cases[i].actual = 'changed';
      assert.throws(() => check(changed, reference));
    }
    const duplicate = structuredClone(reference);
    duplicate.entries.push(current.entries.find(e => e.id === 'warden'));
    assert.throws(() => check(current, duplicate), /exactly one/);
    assert.throws(() => check(reference, reference), /warden/);
  }
});
