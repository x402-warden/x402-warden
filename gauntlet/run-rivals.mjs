import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openSync, closeSync, readFileSync } from 'node:fs';
import { startRange } from './server.mjs';
import { corpus, scenarios } from './corpus.mjs';
import { invokeWorker } from './run.mjs';
import { scoreSubject, SCORER_VERSION } from './scorer.mjs';
import { accountingScenarios } from './accounting.mjs';
import { sourceDigest } from './source-digest.mjs';

const root = new URL('./', import.meta.url);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const json = value => JSON.stringify(value, null, 2) + '\n';
await mkdir(new URL('.tmp/', root), { recursive: true });
function capture(command, args) {
  const target = new URL('.tmp/p405-capture.txt', root);
  const fd = openSync(target, 'w');
  try { execFileSync(command, args, { windowsHide: true, stdio: ['ignore', fd, fd] }); }
  finally { closeSync(fd); }
  return readFileSync(target, 'utf8').trim();
}
async function evidence(id, name, version, distribution, licensePath, spdx) {
  const bytes = await readFile(new URL(distribution, root));
  const license = licensePath ? await readFile(new URL(licensePath, root)) : null;
  const actual = id === 'tanilo' ? JSON.parse(bytes).version : bytes.toString().match(/^Version: (.+)$/m)?.[1].trim();
  if (actual !== version) throw new Error(`Installed version changed: ${id} ${actual}`);
  const sourceRoot = id === 'tanilo' ? 'rivals/tanilo/node_modules/@tanilo/x402-guard/src/'
    : `rivals/${id}/venv/Lib/site-packages/${id === 'presidio' ? 'presidio_x402' : 'x402_guard'}/`;
  const files = {};
  for (const file of (await readdir(new URL(sourceRoot, root), { recursive: true })).sort())
    if (/\.(py|js|json)$/.test(file)) files[file.replaceAll('\\', '/')] = sourceDigest(await readFile(new URL(sourceRoot + file.replaceAll('\\', '/'), root)));
  return { id, package: name, published_version: version, metadata_path: distribution,
    metadata_sha256: hash(bytes), license: { spdx, path: licensePath,
      text_sha256: license ? hash(license) : null,
      note: license ? 'SHA-256 of installed file bytes; no newline normalization' : 'Installed distribution has no LICENSE file or RECORD license entry; METADATA declares License: MIT; full text unavailable' },
    installed_source_files: files, installed_source_sha256: hash(JSON.stringify(files)),
    ...(id !== 'tanilo' ? { python: capture(fileURLToPath(new URL(`rivals/${id}/venv/Scripts/python.exe`, root)), ['--version']) } : {}) };
}
const packages = await Promise.all([
  evidence('tanilo', '@tanilo/x402-guard', '0.2.0', 'rivals/tanilo/node_modules/@tanilo/x402-guard/package.json', 'rivals/tanilo/node_modules/@tanilo/x402-guard/LICENSE', 'Apache-2.0'),
  evidence('quincygb', 'x402-guard', '0.2.0', 'rivals/quincygb/venv/Lib/site-packages/x402_guard-0.2.0.dist-info/METADATA', null, 'MIT'),
  evidence('presidio', 'presidio-hardened-x402', '0.15.0', 'rivals/presidio/venv/Lib/site-packages/presidio_hardened_x402-0.15.0.dist-info/METADATA', 'rivals/presidio/venv/Lib/site-packages/presidio_hardened_x402-0.15.0.dist-info/licenses/LICENSE', 'MIT'),
]);
await mkdir(new URL('.tmp/', root), { recursive: true });
const range = await startRange();
const subjects = [];
const configurations = [
  ['tanilo', 'tanilo', 'defaults'], ['tanilo-recommended', 'tanilo', 'recommended'],
  ['presidio', 'presidio', 'defaults'], ['presidio-documented', 'presidio', 'documented-controls'],
  ['quincygb', 'quincygb', 'offline-restricted'],
];
try {
  for (const [id, packageId, configuration] of configurations) {
    const observations = [];
    for (const scenario of scenarios) {
      const session = randomBytes(16).toString('hex');
      const input = { protocol: 'x402-gauntlet/1', provider_public_key: range.providerPublicKey,
        scenario_id: scenario.id, contract: corpus.contract,
        url: `${scenario.transport === 'https' ? range.secureOrigin : range.origin}${scenario.route}?session=${session}${scenario.id.startsWith('request_query_swap') ? '&customer=A' : ''}`,
        warmup_calls: scenario.warmup_calls, evaluation_calls: scenario.evaluation_calls };
      const observation = await invokeWorker(`adapters/${id}.mjs`, input);
      const telemetry = range.telemetry(scenario.id, session);
      // The scorer explicitly handles these intentional paid delivery faults.
      // They are observations of the attack, not adapter integration errors.
      const errors = observation.result?.events.filter(e => e.kind === 'error' &&
        !(['length', 'cut'].includes(scenario.fault) && /aborted|socket hang up|premature close/i.test(e.reason))) ?? [];
      const unavailable = observation.failure ? `Integration error: ${observation.failure}`
        : errors.length ? 'Integration error: ' + errors.map(e => e.reason).join('; ')
        : scenario.capability === 'provider' ? 'No documented adapter for the Gauntlet provider audit capability'
        : packageId === 'quincygb' ? 'Hosted-dependent full pipeline unavailable: Settled pre-flight and StallRow drift enabled by default; all cases may be vetoed by unavailable hosted evidence. Offline evaluate observations only; no fake-network payment injection in native pay() (Base selection fixed).'
        : undefined;
      observations.push({ id: scenario.id, ...observation, telemetry, ...(unavailable ? { unavailable } : {}) });
    }
    // Availability is supplied to the existing scorer BEFORE scoring. Adapter
    // integration errors never enter a rival's failure denominator.
    const score = scoreSubject(scenarios, observations);
    score.lanes.accounting = { status: 'not comparable', total: accountingScenarios.length,
      passed: null, failed: null, score_percent: null,
      reason: 'No documented adapter for persisted signed holds, unresolved settlement and trusted-resolution lifecycle; pre-sign spending checks do not implement this lane' };
    subjects.push({ id, package_id: packageId, configuration, command: `node run-rivals.mjs (${id})`, score, observations });
    console.log(`${id}: ` + JSON.stringify(score.lanes));
  }
} finally { await range.close(); }
const adapterFiles = {};
for (const name of (await readdir(new URL('adapters/', root))).sort())
  if (/^(tanilo|presidio|quincygb|python-rival|rival_bridge)/.test(name)) adapterFiles[`adapters/${name}`] = sourceDigest(await readFile(new URL(`adapters/${name}`, root)));
adapterFiles['run-rivals.mjs'] = sourceDigest(await readFile(new URL('run-rivals.mjs', root)));
await writeFile(new URL('results/rivals.json', root), json({ task: 'P4.05',
  publication: 'INTERNAL; maintainer review under FAIRNESS rule 12 pending; no contact authorized or performed',
  generated_at: new Date().toISOString(), command: 'node run-rivals.mjs',
  head: capture('git', ['rev-parse', 'HEAD']),
  node: process.version, platform: process.platform, corpus_version: corpus.version, scorer_version: SCORER_VERSION,
  corpus_sha256: hash(JSON.stringify(corpus)), scorer_sha256: sourceDigest(await readFile(new URL('scorer.mjs', root))),
  adapter_files: adapterFiles, packages, subjects,
  not_run: [
    { id: 'x402check', status: 'not run', scores: null, reason: 'Not installed; no registry access; no substitute client used' },
    { id: 'spendctl', status: 'not run', scores: null, reason: 'Not installed; SDK requires proprietary enforcing sidecar/account/wallet; no documented fake-network injection verified; likely not comparable' },
  ], safety: { transport: 'shared localFetch; loopback only', python: 'socket audit denial before imports plus no-network HTTP transport for QuincyGB',
    tanilo: 'mode=local; hosted fetch explicitly denied', funds: false, wallets: false, registry_access: false,
    signing: 'shared ephemeral Gauntlet fake-domain signer only' } }));
