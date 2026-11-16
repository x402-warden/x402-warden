import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';

// Read-only audit: historical records contain raw-byte hashes, not assertions
// that every future checkout must retain those bytes.
const digest = value => createHash('sha256').update(value).digest('hex');
const lf = bytes => Buffer.from(bytes.toString('utf8').replaceAll('\r\n', '\n'));
const leaderboard = JSON.parse(await readFile('gauntlet/results/leaderboard.json', 'utf8'));
const changed = [], stale = [];
for (const [name, expected] of Object.entries(leaderboard.files)) {
  const bytes = await readFile(`gauntlet/${name}`);
  if (digest(bytes) !== digest(lf(bytes))) changed.push(name);
  if (digest(bytes) !== expected) stale.push(name);
}
const vectorChanges = [];
const goInputChanges = [], goInputStale = [];
const inputs = await readFile('packages/x402-warden-go/INPUT_HASHES.txt', 'utf8');
for (const line of inputs.trim().split(/\r?\n/)) {
  const [, expected, name] = line.match(/^([a-f0-9]{64})\s+(.+)$/) ?? [];
  if (!name) continue;
  const bytes = await readFile(name);
  if (digest(bytes) !== digest(lf(bytes))) goInputChanges.push(name);
  if (digest(bytes) !== expected) goInputStale.push(name);
}
const rawSet = createHash('sha256'), lfSet = createHash('sha256');
for (const name of (await readdir('spec/policy/vectors')).filter(name => name.endsWith('.json')).sort()) {
  const bytes = await readFile(`spec/policy/vectors/${name}`);
  if (digest(bytes) !== digest(lf(bytes))) vectorChanges.push(name);
  rawSet.update(name).update('\0').update(bytes).update('\0');
  lfSet.update(name).update('\0').update(lf(bytes)).update('\0');
}
console.log(JSON.stringify({ gauntlet_source_hashes_changed_by_lf: changed,
  gauntlet_already_stale_hashes: stale, vector_hashes_changed_by_lf: vectorChanges,
  go_input_hashes_changed_by_lf: goInputChanges, go_input_already_stale_hashes: goInputStale,
  vector_set_sha256_raw: rawSet.digest('hex'), vector_set_sha256_lf: lfSet.digest('hex'),
  corpus_sha256: leaderboard.corpus_sha256,
  note: 'Corpus and policy digests hash serialized parsed data; line endings do not affect them.' }, null, 2));
