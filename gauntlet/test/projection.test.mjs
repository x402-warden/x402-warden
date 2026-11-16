import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { project, readRun, diff } from '../projection.mjs';
import { run } from '../run.mjs';

test('projection ignores run metadata and detects outcome, signature and provenance changes', async () => {
  const original = await readRun(fileURLToPath(new URL('../results/', import.meta.url)));
  const changed = structuredClone(original);
  changed.manifest.generated_at = 'different timestamp';
  changed.manifest.accounting_provenance.commit = 'different commit';
  changed.manifest.accounting_provenance.commit_error = 'different absolute path';
  changed.subjects[0].observations[0].telemetry.session = 'different random ID';
  assert.deepEqual(project(original), project(changed));
  changed.subjects[0].score.scenarios[0].passed = !changed.subjects[0].score.scenarios[0].passed;
  assert.ok(diff(project(original), project(changed)).some(line => line.includes('.cases.0.passed')));
  for (const mutate of [
    value => value.subjects[0].observations[0].result.events.push({ kind: 'signed', phase: 'evaluation' }),
    value => value.manifest.files['scorer.mjs'] = 'changed',
    value => value.manifest.accounting_provenance.artifact_sha256 = 'changed',
    value => value.knownGaps.results[0].hostile.signatures++
  ]) {
    const copy = structuredClone(original);
    mutate(copy);
    assert.notDeepEqual(project(original), project(copy));
  }
});

test('two real harness runs have identical projections; a changed case does not', { timeout: 600000 }, async () => {
  const root = fileURLToPath(new URL('../.tmp/', import.meta.url));
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(path.join(root, 'projection-test-'));
  try {
    const projections = [];
    for (const name of ['first', 'second']) {
      const out = path.join(directory, name);
      const outputs = await run(['baseline', 'warden'].map(id => ({ id, module: `adapters/${id}.mjs` })), { out });
      assert.ok(outputs.every(s => !s.score.overall.errors && !s.score.lanes.accounting.errors));
      projections.push(project(await readRun(out)));
    }
    assert.deepEqual(projections[0], projections[1]);
    projections[1].subjects.warden.cases[0].actual = 'block';
    assert.notDeepEqual(projections[0], projections[1]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
