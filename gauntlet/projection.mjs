import { readFile } from 'node:fs/promises';
import path from 'node:path';

const pick = (value, keys) => Object.fromEntries(keys.filter(key => value?.[key] !== undefined).map(key => [key, value[key]]));
const outcome = row => pick(row, ['id', 'expected', 'passed', 'actual', 'unavailable', 'availability', 'false_positive', 'false_negative', 'signed', 'warned', 'blocked', 'delivered']);

// An explicit projection keeps volatile evidence out without masking result changes.
export function project({ manifest, leaderboard, subjects, knownGaps }) {
  const provenance = manifest.accounting_provenance;
  return {
    versions: pick(manifest, ['corpus_version', 'scorer_version', 'accounting_version', 'sdk']),
    hashes: { ...pick(manifest, ['corpus_sha256', 'accounting_corpus_sha256', 'original_corpus_projection_sha256', 'rc1_scenarios_sha256', 'original_scenarios_sha256']),
      files: pick(manifest.files, ['corpus.mjs', 'scorer.mjs', 'accounting.mjs', 'known-gaps.mjs']),
      accounting: pick(provenance, ['artifact_sha256', 'source_sha256', 'vector_set_sha256', 'sdk']) },
    leaderboard: leaderboard.entries,
    subjects: Object.fromEntries(subjects.map(subject => [subject.id, {
      versions: subject.observations.map(o => pick(o.result?.subject, ['name', 'package', 'version', 'core', 'fetch', 'build_sha256', 'artifact_sha256', 'source_sha256'])),
      overall: subject.score.overall,
      original: subject.score.original,
      lanes: Object.fromEntries(Object.entries(subject.score.lanes).map(([name, { scenarios, ...summary }]) => [name, {
        ...summary, ...(scenarios ? { scenarios: scenarios.map(row => ({ ...outcome(row),
          checks: row.checks?.map(check => pick(check, ['label', 'passed', 'actual', 'expected'])) })) } : {})
      }])),
      cases: subject.score.scenarios.map(outcome),
      dropped: subject.score.dropped_probes.map(outcome),
      signatures: Object.fromEntries(subject.observations.map(o => [o.id, {
        warmup: o.result?.events?.filter(e => e.kind === 'signed' && e.phase === 'warmup').length ?? 0,
        evaluation: o.result?.events?.filter(e => e.kind === 'signed' && e.phase === 'evaluation').length ?? 0,
        observed: o.telemetry?.payments?.length ?? 0
      }]))
    }])),
    knownGaps: knownGaps.results.map(({ id, subject, status, hostile, control }) => {
      const evidence = ({ authorizationIds, ...value }) => value;
      return { id, subject, status, hostile: evidence(hostile), control: evidence(control) };
    })
  };
}

export async function readRun(directory) {
  const read = async name => JSON.parse(await readFile(path.join(directory, name + '.json'), 'utf8'));
  const manifest = await read('manifest'), leaderboard = await read('leaderboard');
  return { manifest, leaderboard, subjects: await Promise.all(leaderboard.entries.map(entry => read(entry.id))), knownGaps: await read('known-gaps') };
}

export function diff(expected, actual, at = '$') {
  if (Object.is(expected, actual)) return [];
  if (expected && actual && typeof expected === 'object' && typeof actual === 'object')
    return [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort().flatMap(key => diff(expected[key], actual[key], `${at}.${key}`));
  return [`${at}: expected ${JSON.stringify(expected)}, actual ${JSON.stringify(actual)}`];
}
