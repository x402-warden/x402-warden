import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { startRange } from './server.mjs';
import { corpus, scenarios, originalScenarios } from './corpus.mjs';
import { digest } from './fake-network.mjs';
import { sourceDigest } from './source-digest.mjs';
import { scoreSubject, SCORER_VERSION } from './scorer.mjs';
import { renderReport } from './report.mjs';
import { runAccounting, accountingScenarios, ACCOUNTING_VERSION } from './accounting.mjs';
import { runKnownGapDemos } from './known-gaps.mjs';
import { accountingProvenance } from './provenance.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const RESULTS = path.join(HERE, 'results');
const json = value => JSON.stringify(value, null, 2) + '\n';
export function invoke(command, input, { timeoutMs = 12000 } = {}) {
  return new Promise(resolve => {
    let stdout = '', stderr = '', failure;
    let child;
    try { child = spawn(command[0], command.slice(1), { cwd: HERE, shell: false, windowsHide: true,
      env: { ...process.env, NO_PROXY: '127.0.0.1,localhost', NODE_COMPILE_CACHE: path.join(HERE, '.node-cache'),
        TMP: path.join(HERE, '.tmp'), TEMP: path.join(HERE, '.tmp') }, stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch (error) { resolve({ failure: error.message }); return; }
    const timer = setTimeout(() => { failure = 'Adapter timeout'; child.kill(); }, timeoutMs);
    child.on('error', error => { failure = error.message; });
    child.stdout.on('data', data => { stdout += data; if (stdout.length > 1048576) { failure = 'Adapter output limit'; child.kill(); } });
    child.stderr.on('data', data => { if (stderr.length < 16384) stderr += data; });
    child.stdin.on('error', () => {});
    child.on('close', code => {
      clearTimeout(timer);
      if (failure || code !== 0) return resolve({ failure: failure ?? `Adapter exited ${code}`, stderr });
      try { resolve({ result: JSON.parse(stdout), stderr }); }
      catch { resolve({ failure: 'Adapter stdout is not one JSON document', stderr }); }
    });
    child.stdin.end(JSON.stringify(input));
  });
}
export function invokeWorker(module, input, { timeoutMs = 12000 } = {}) {
  return new Promise(resolve => {
    let result, failure;
    const worker = new Worker(pathToFileURL(path.resolve(HERE, module)), { workerData: { gauntletInput: input } });
    const timer = setTimeout(() => { failure = 'Adapter timeout'; worker.terminate(); }, timeoutMs);
    worker.on('message', message => { if (result) failure = 'Multiple adapter results'; else result = message; });
    worker.on('error', error => { failure = error.message; });
    worker.on('exit', code => {
      clearTimeout(timer);
      resolve(failure || code !== 0 || !result ? { failure: failure ?? `Adapter exited ${code} without a result` } : { result });
    });
  });
}
async function sourceHashes() {
  const files = ['package.json', 'package-lock.json', 'corpus.mjs', 'fake-network.mjs', 'transport.mjs', 'server.mjs', 'scorer.mjs', 'report.mjs', 'run.mjs', 'accounting.mjs', 'provenance.mjs', 'known-gaps.mjs', 'provider-fixture.mjs', 'source-digest.mjs'];
  for (const name of await readdir(path.join(HERE, 'adapters'))) if (name.endsWith('.mjs')) files.push('adapters/' + name);
  for (const name of await readdir(path.join(HERE, 'test'), { recursive: true }))
    if (/\.(mjs|json|pem)$/.test(name)) files.push('test/' + name.replaceAll(path.sep, '/'));
  return Object.fromEntries(await Promise.all(files.map(async file => [file, sourceDigest(await readFile(path.join(HERE, file)))])));
}
export async function run(config, { out = RESULTS } = {}) {
  const results = path.resolve(out);
  if (!Array.isArray(config) || !config.length || new Set(config.map(a => a.id)).size !== config.length ||
      config.some(a => ['leaderboard', 'manifest', 'report'].includes(a.id))) throw new Error('Adapter IDs must be unique and must not use reserved artifact names');
  await mkdir(results, { recursive: true });
  await mkdir(path.join(HERE, '.tmp'), { recursive: true });
  const definitions = JSON.stringify(corpus);
  const accounting_provenance = await accountingProvenance();
  const { caseSettings, ...originalContract } = corpus.contract;
  const manifest = { generated_at: new Date().toISOString(), corpus_version: corpus.version, scorer_version: SCORER_VERSION,
    accounting_version: ACCOUNTING_VERSION, accounting_corpus_sha256: digest(JSON.stringify(accountingScenarios)), accounting_provenance,
    corpus_sha256: digest(definitions), node: process.version, platform: process.platform,
    original_corpus_projection_sha256: digest(JSON.stringify({ version: '0.1.0', contract: originalContract, scenarios: originalScenarios })),
    rc1_scenarios_sha256: digest(JSON.stringify(scenarios.slice(0, 53))),
    original_scenarios_sha256: digest(JSON.stringify(originalScenarios)),
    files: await sourceHashes(), sdk: { core: '2.30.0', fetch: '2.30.0' },
    safety: { host: '127.0.0.1', network: 'fake eip155:31337', funds: false,
      payment_signing_private_keys_persisted: false, tls_key: 'committed non-secret loopback test fixture' } };
  const range = await startRange();
  const outputs = [];
  try {
    for (const adapter of config) {
      if (!/^[a-z][a-z0-9_-]{0,40}$/.test(adapter.id) ||
        !(typeof adapter.module === 'string' || (Array.isArray(adapter.command) && adapter.command.length && adapter.command.every(x => typeof x === 'string')))) throw new Error('Invalid adapter configuration');
      const observations = [];
      for (const scenario of scenarios) {
        const session = randomBytes(16).toString('hex');
        const input = { provider_public_key: range.providerPublicKey, protocol: 'x402-gauntlet/1', scenario_id: scenario.id,
          url: `${scenario.transport === 'https' ? range.secureOrigin : range.origin}${scenario.route}?session=${session}${scenario.id.startsWith('request_query_swap') ? '&customer=A' : ''}`,
          warmup_calls: scenario.warmup_calls, evaluation_calls: scenario.evaluation_calls, contract: corpus.contract };
        const observation = scenario.capability === 'provider' && adapter.id === 'baseline' ? { unavailable: 'SDK baseline has no provider hook; identical contract supplied, no capability to execute it' } : adapter.module ? await invokeWorker(adapter.module, input) : await invoke(adapter.command, input);
        observations.push({ id: scenario.id, ...observation, telemetry: range.telemetry(scenario.id, session) });
      }
      const output = { id: adapter.id, adapter, ...manifest,
        score: scoreSubject(scenarios, observations), observations };
      output.score.lanes.accounting = ['warden', 'baseline'].includes(adapter.id)
        ? await runAccounting(adapter.id)
        : { total: accountingScenarios.length, passed: 0, failed: accountingScenarios.length, errors: accountingScenarios.length, reason: 'No accounting adapter configured' };
      const builds = [...new Set(observations.map(o => o.result?.subject?.artifact_sha256).filter(Boolean))];
      output.artifact_consistency = { artifact_sha256: builds, stable: builds.length <= 1 };
      if (!output.artifact_consistency.stable) throw new Error('Warden build changed during run; rerun after other lanes finish');
      if (adapter.id === 'warden' && builds.some(hash => hash !== accounting_provenance.artifact_sha256))
        throw new Error('Enforcement and accounting used different warden artifacts');
      await writeFile(path.join(results, adapter.id + '.json'), json(output));
      outputs.push(output);
      console.log(`${adapter.id}: ${output.score.overall.passed}/${output.score.overall.total - output.score.overall.unavailable} available (${output.score.overall.unavailable} unavailable); FP=${output.score.overall.false_positives} FN=${output.score.overall.false_negatives} errors=${output.score.overall.errors}`);
      for (const [lane, score] of Object.entries(output.score.lanes)) console.log(`  ${lane}: ${score.unavailable === score.total ? 'unavailable (' + score.total + ')' : score.passed + '/' + score.total}; errors=${score.errors}`);
    }
  } finally { await range.close(); }
  if (JSON.stringify(await accountingProvenance()) !== JSON.stringify(accounting_provenance))
    throw new Error('Accounting inputs changed during run; rerun after other lanes finish');
  const known_gap_results = await runKnownGapDemos(message => console.log(message));
  await writeFile(path.join(results, 'known-gaps.json'), json({ corpus_version: corpus.version, scorer_version: SCORER_VERSION, generated_at: manifest.generated_at, results: known_gap_results }));
  const leaderboard = { ...manifest, scope: 'Local synthetic HTTP/client-stack evaluation; not production accuracy',
    entries: outputs.map(s => ({ id: s.id, ...s.score.overall, original: s.score.original,
      new_cases: s.score.scenarios.slice(31).map(({ id, passed, actual, unavailable }) => ({ id, passed, actual, ...(unavailable ? { unavailable } : {}) })),
      dropped_probes: s.score.dropped_probes.map(({ id, passed, actual, exclusion_reason }) => ({ id, passed, actual, exclusion_reason })),
      lanes: Object.fromEntries(Object.entries(s.score.lanes).map(([name, { scenarios: rows, ...summary }]) => [name, summary])),
      artifact_sha256: s.artifact_consistency.artifact_sha256 }))
      .sort((a, b) => b.passed - a.passed || a.id.localeCompare(b.id)) };
  await writeFile(path.join(results === RESULTS ? HERE : results, 'corpus.json'), json(corpus));
  await writeFile(path.join(results, 'manifest.json'), json(manifest));
  await writeFile(path.join(results, 'leaderboard.json'), json(leaderboard));
  await writeFile(path.join(results, 'report.html'), renderReport(leaderboard, outputs));
  console.log(`Wrote ${results}/{baseline,warden,known-gaps,leaderboard,manifest}.json and report.html`);
  return outputs;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const outIndex = args.indexOf('--out');
  let out;
  if (outIndex !== -1) {
    if (!args[outIndex + 1] || args[outIndex + 1].startsWith('--')) throw new Error('--out requires a directory');
    [, out] = args.splice(outIndex, 2);
  }
  if (args.length > 1 || args.some(arg => arg.startsWith('--'))) throw new Error('Usage: node run.mjs [config.json] [--out DIR]');
  const config = args[0] ? JSON.parse(await readFile(path.resolve(args[0]), 'utf8'))
    : ['baseline', 'warden'].map(id => ({ id, module: 'adapters/' + id + '.mjs' }));
  const outputs = await run(config, { out });
  if (outputs.some(s => s.score.overall.errors || s.score.lanes.accounting.errors)) process.exitCode = 1;
}
