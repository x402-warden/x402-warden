import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, readdir, stat, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { mkdtempSync, openSync, closeSync, readFileSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';

// Usage (from repo root): node tools/ci/provenance.mjs JOB [BUILT_OUTPUT ...]
// Missing runtimes/outputs are explicit, so failed jobs still yield evidence.
const [job = 'local', ...outputs] = process.argv.slice(2);
const command = (exe, args, cwd) => {
  try { return execFileSync(exe, args, { cwd, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
  catch (error) {
    if (error.code !== 'EPERM' || process.platform !== 'win32') return null;
    // Managed Windows runners can deny anonymous pipes; inherit file handles.
    const directory = mkdtempSync(path.join(tmpdir(), 'warden-provenance-'));
    const stdout = path.join(directory, 'stdout'), stderr = path.join(directory, 'stderr');
    const fds = [openSync(stdout, 'w'), openSync(stderr, 'w')];
    try {
      execFileSync(exe, args, { cwd, timeout: 20000, windowsHide: true, stdio: ['ignore', ...fds] });
      return readFileSync(stdout, 'utf8').trim();
    } catch { return null; }
    finally { for (const fd of fds) closeSync(fd); rmSync(stdout, {force:true}); rmSync(stderr, {force:true}); rmdirSync(directory); }
  }
};
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
async function files(root) {
  try {
    if ((await stat(root)).isFile()) return [root];
    const result = [];
    for (const e of (await readdir(root, { withFileTypes: true })).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      if (e.isDirectory()) result.push(...await files(path.join(root, e.name)));
      else if (e.isFile()) result.push(path.join(root, e.name));
    }
    return result;
  } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}
async function hashes(names) {
  const result = {};
  for (const name of names) result[name.replaceAll('\\', '/')] = sha256(await readFile(name));
  return result;
}
const sdk = {};
async function modules(directory) {
  let entries;
  try { entries = await readdir(directory, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const location = path.join(directory, entry.name);
    if (entry.name.startsWith('@')) { await modules(location); continue; }
    const manifest = JSON.parse(await readFile(path.join(location, 'package.json'), 'utf8').catch(() => '{}'));
    if (manifest.name?.startsWith('@x402/')) sdk[location.replaceAll('\\', '/')] = { name: manifest.name, version: manifest.version };
    await modules(path.join(location, 'node_modules'));
  }
}
for (const root of ['packages/x402-warden', 'packages/x402-warden-compat', 'packages/x402-warden-doctor', 'gauntlet']) {
  await modules(`${root}/node_modules`);
}
const pySdk = command('python', ['-I', '-c', "from importlib.metadata import version; print(version('x402'))"]);
const goSdk = command('go', ['list', '-m', '-json', 'github.com/x402-foundation/x402/go/v2'], 'packages/x402-warden-go');
const built = {};
for (const output of outputs) {
  const contents = await hashes(await files(output));
  built[output] = { status: Object.keys(contents).length ? 'present' : 'missing', files: contents,
    // Sorted path/hash manifest; raw file bytes are never silently normalized.
    sha256: Object.keys(contents).length ? sha256(JSON.stringify(contents)) : null };
}
let correctness;
if (job.startsWith('p210-')) {
  const mode = job.slice(5);
  const differential = JSON.parse(await readFile('verification/differential/record.json', 'utf8').catch(() => 'null'));
  const counts = mode === 'differential'
    ? differential?.counts ?? { G1: 500, G2: 500, G3: 500, G4: 500, G5: 500, G6: 500 }
    : { G1: 2000, G2: 2000, G3: 2000, G4: 1000, G5: 1000, G6: 1000 };
  const npmVersion = async name => JSON.parse(await readFile(`packages/x402-warden/node_modules/${name}/package.json`, 'utf8').catch(() => '{}')).version ?? null;
  const pythonVersions = command(process.env.PYTHON ?? 'python', ['-c', "import json; from importlib.metadata import version; print(json.dumps({n:version(n) for n in ['hypothesis','coverage']}))"]);
  correctness = {
    mode, seeds: { fast_check: 402, hypothesis: { seed: 402, derandomize: true } },
    cases_per_generator_per_language: counts,
    additional_properties: mode === 'differential' ? {} : { provider_and_store_errors: 1000, persistence_fault_inputs: 100, write_boundaries_per_input: 9 },
    versions: { fast_check: await npmVersion('fast-check'), c8: await npmVersion('c8'), ...(pythonVersions ? JSON.parse(pythonVersions) : { hypothesis: null, coverage: null }) },
    differential,
    branch_gate_percent: 90,
    // Completion is determined by the required job status, including on failed runs.
    result_source: 'required CI job status and uploaded test/coverage reports',
  };
}
const record = {
  schema: 1, job, commit: process.env.GITHUB_SHA ?? command('git', ['rev-parse', 'HEAD']),
  runner_os: process.env.RUNNER_OS ?? process.platform, runner_arch: process.arch,
  run_url: process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : null,
  runtimes: { node: process.version, python: command('python', ['--version']), go: command('go', ['version']) },
  resolved_sdk_versions: { npm: sdk, python_x402: pySdk, go_x402: goSdk ? JSON.parse(goSdk) : null },
  vectors_sha256: await hashes((await files('spec/policy/vectors')).filter(name => name.endsWith('.json'))),
  built_output: built,
  ...(correctness ? { correctness } : {}),
};
await mkdir('tools/ci/artifacts', { recursive: true });
const destination = `tools/ci/artifacts/${job.replace(/[^a-zA-Z0-9_.-]/g, '_')}.json`;
await writeFile(destination, JSON.stringify(record, null, 2) + '\n');
console.log(`Provenance: ${destination}`);
