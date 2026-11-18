import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { digest } from '../fake-network.mjs';
import { buy } from './buyer.mjs';
import { CAP, cases } from './fixture.mjs';
import { observe } from './oracle.mjs';
import { startSeller } from './seller.mjs';

const read = location => readFile(new URL(location, import.meta.url));
const json = async location => JSON.parse(await read(location));
const { dependencies } = await json('package.json');
const { packages } = await json('package-lock.json');
const versions = {};
for (const [name, pin] of Object.entries(dependencies)) {
  const dir = 'node_modules/' + name;
  const { version } = await json(dir + '/package.json');
  if (version !== pin || packages[dir].version !== pin) throw new Error('Pilot dependency pin mismatch: ' + name);
  versions[name] = version;
}

const label = 'observation';
async function runCase(fixture, { tls = false, guard } = {}) {
  const seller = await startSeller(fixture, { tls });
  try {
    const buyer = await buy(seller.endpoint, guard);
    const server = seller.record;
    const oracle = buyer.guard?.status === 'not wired'
      ? { label, outcome: 'not wired', reason: buyer.guard.reason }
      : observe({ server, buyer });
    return {
      label, case: fixture.id, control: fixture.control ?? null, endpoint: seller.endpoint.href,
      seller: server, buyer, paidRetryReachedSeller: server.calls.some(call => call.attempt > 0 && call.hasPayment),
      oracle,
    };
  } finally {
    await seller.close();
  }
}

const wardenDir = '../../packages/x402-warden/';
const warden = { version: (await json(wardenDir + 'package.json')).version, distribution: 'checkout dist', probes: [] };
let guard;
let guardError;
try {
  ({ guard } = await import(wardenDir + 'dist/index.js'));
  if (typeof guard !== 'function') throw new Error('The existing dist does not export guard()');
  warden.sha256 = Object.fromEntries(await Promise.all(
    ['dist/index.js', 'dist/src/index.js', 'dist/src/reasons.js', 'dist/src/store.js'].map(async file =>
      [file, digest(await read(wardenDir + file))]),
  ));
} catch (error) {
  guardError = error.message;
}

const observations = [];
for (const fixture of cases) observations.push(await runCase(fixture));
for (const [configuration, tls] of [['mcp-resource', false], ['https-resource', true]]) {
  const probe = guardError
    ? { label, oracle: { label, outcome: 'not wired', reason: guardError } }
    : await runCase(cases[0], { tls, guard });
  warden.probes.push({ configuration, ...probe });
}

const report = {
  pilot: 'P4.03c', label, unscored: true, versions, node: process.version,
  command: 'node gauntlet/pilot-mcp/run.mjs',
  transport: { name: 'MCP Streamable HTTP', responseMode: 'JSON', protocolRevision: observations[0].buyer.protocol ?? null },
  configuration: { subject: 'official @x402/mcp with @x402/core', maxAmountPerPaymentUsd: CAP, signer: 'deterministic local fixture' },
  citations: [
    'https://github.com/x402-foundation/x402/blob/main/specs/transports-v2/mcp.md',
    '../CORPUS_1.0_PLAN.md#part-c-the-lane-5-ranked-cases-that-fit-a-buyer-benchmark',
  ],
  observations, warden,
  rivals: [
    { label, subject: 'Tanilo 0.2.0 (default and recommended)', availability: 'unavailable', reason: 'N/A for native parsing. Shared HTTP driver supplies core-hook requirements.' },
    { label, subject: 'Presidio 0.15.0 (defaults and documented controls)', availability: 'unavailable', reason: 'N/A for native parsing. Python ScreeningPipeline receives requirements already parsed and selected by Node.' },
    { label, subject: 'QuincyGB 0.2.0 (offline restricted)', availability: 'unavailable', reason: 'N/A for native parsing and full purchase. Python evaluates the URL and integer amount. The hosted-dependent purchase path is excluded.' },
  ],
};
await mkdir(new URL('results/', import.meta.url), { recursive: true });
await writeFile(new URL('results/pilot.json', import.meta.url), JSON.stringify(report, null, 2) + '\n');
for (const row of [...observations, ...warden.probes]) {
  console.log(row.label, row.configuration ?? row.case, row.oracle.outcome, row.oracle.amount ?? row.oracle.reason ?? '');
  if (row.oracle.outcome === 'insufficient_evidence') process.exitCode = 1;
}
