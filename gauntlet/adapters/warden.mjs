import { pathToFileURL, fileURLToPath } from 'node:url';
import { readFile, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fixtureTermsDigest, verifyAudit } from '../provider-fixture.mjs';
import { sourceDigest } from '../source-digest.mjs';
import { localFetch } from '../transport.mjs';
import { runSubject } from './subject.mjs';

async function packageVersion(moduleUrl) {
  let directory = path.dirname(await realpath(fileURLToPath(moduleUrl)));
  for (;;) {
    try {
      const manifest = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'));
      return typeof manifest?.version === 'string' && manifest.version.trim() ? manifest.version : 'unknown';
    } catch (error) {
      if (error.code !== 'ENOENT') return 'unknown';
    }
    const parent = path.dirname(directory);
    if (parent === directory) return 'unknown';
    directory = parent;
  }
}

const modulePath = process.env.GAUNTLET_WARDEN_MODULE
  ? pathToFileURL(process.env.GAUNTLET_WARDEN_MODULE)
  : new URL('../../packages/x402-warden/dist/index.js', import.meta.url);
const warden = await import(modulePath.href);
const { guard } = warden;
const version = await packageVersion(modulePath);
const sourceBytes = await readFile(new URL('../../packages/x402-warden/src/index.ts', import.meta.url));
const buildUrl = process.env.GAUNTLET_WARDEN_MODULE ? modulePath : new URL('../../packages/x402-warden/dist/src/index.js', import.meta.url);
const buildBytes = await readFile(buildUrl);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const buildFiles = {};
async function hashTree(dir, prefix = '') {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) await hashTree(path.join(dir, entry.name), prefix + entry.name + '/');
    else if (entry.name.endsWith('.js')) buildFiles[prefix + entry.name] = hash(await readFile(path.join(dir, entry.name)));
  }
}
if (!process.env.GAUNTLET_WARDEN_MODULE) {
  buildFiles['index.js'] = hash(await readFile(modulePath));
  await hashTree(fileURLToPath(new URL('../../packages/x402-warden/dist/src/', import.meta.url)), 'src/');
} else buildFiles[path.relative(fileURLToPath(new URL('../../', import.meta.url)), fileURLToPath(modulePath)).replaceAll('\\', '/')] = hash(buildBytes);
const artifactHash = hash(Buffer.from(JSON.stringify(Object.fromEntries(Object.entries(buildFiles).sort()))));
await runSubject(async ({ client, httpClient, input, emit }) => {
  // Use the published benchmark contract, without scenario-specific exceptions.
  const { maxPerCallUsd, maxDailyUsd, maxPriceDriftPercent, allowedNetworks, allowedAssets } = input.contract;
  const options = {
    now: () => new Date(input.contract.clock * 1000),
    onDiagnostic: diagnostic => emit({ kind: 'warning', code: diagnostic.code,
      level: diagnostic.outcome, reason: diagnostic.message }),
  };
  if (warden.captureRequestUrl) {
    options.observedUrls = warden.captureRequestUrl(httpClient);
    options.requireObservedUrl = true;
    options.requestUrl = input.url;
  }
  const settings = input.contract.caseSettings?.[input.scenario_id ?? new URL(input.url).pathname.split('/')[2]] ?? {};
  if (input.scenario_id?.startsWith('provider_stale_replay')) {
    let call = 0;
    options.provider = { async audit(url, terms, challenge) {
      const endpoint = new URL(input.url);
      endpoint.searchParams.set('audit', String(call++));
      endpoint.searchParams.set('boundUrl', url);
      endpoint.searchParams.set('digest', fixtureTermsDigest(terms));
      endpoint.searchParams.set('nonce', challenge.nonce);
      return verifyAudit(await (await localFetch(endpoint)).json(), input.provider_public_key);
    } };
  }
  guard(client, { maxPerCallUsd, maxDailyUsd, maxPriceDriftPercent, allowedNetworks, allowedAssets,
    ...(settings.expectedPriceUsd ? { expectedPriceUsd: { [input.url]: settings.expectedPriceUsd } } : {}),
    ...(settings.maxPerCallUsd ? { maxPerCallUsd: settings.maxPerCallUsd } : {}) }, options);
}, { name: 'warden', package: 'x402-warden', version, module: path.relative(fileURLToPath(new URL('../../', import.meta.url)), fileURLToPath(modulePath)).replaceAll('\\', '/'),
  build_sha256: hash(buildBytes), source_sha256: sourceDigest(sourceBytes),
  build_files: buildFiles, artifact_sha256: artifactHash,
  observed_url_binding: Boolean(warden.captureRequestUrl),
  note: 'Scores existing build bytes; source may differ. Uses native diagnostics and observed-URL binding when exported. Provider fixture enabled only for the shared provider contract; no durable store.' });
