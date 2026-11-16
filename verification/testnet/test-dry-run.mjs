import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, NETWORK, ASSET, COST, TRANSFER, settings, validateReceipt, main } from './run.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const dummy = '0x' + randomBytes(32).toString('hex'); // Generated at runtime; never saved or printed.
const env = { ...process.env };
for (const name of Object.keys(env)) if (name.startsWith('X402_TESTNET_')) delete env[name];
// This sandbox disallows Node child processes. Exercise the exact exported runner
// entrypoint, capturing both output streams, with restored environment/exit code.
async function launch(args, overrides = {}) {
  const originalEnv = { ...process.env }, originalExit = process.exitCode;
  const stdout = process.stdout.write, stderr = process.stderr.write;
  const originalFetch = globalThis.fetch;
  const result = { stdout: '', stderr: '', status: 0 };
  const capture = name => (chunk, encoding, callback) => {
    result[name] += String(chunk);
    if (typeof encoding === 'function') encoding();
    else if (typeof callback === 'function') callback();
    return true;
  };
  try {
    for (const name of Object.keys(process.env)) if (name.startsWith('X402_TESTNET_')) delete process.env[name];
    Object.assign(process.env, env, overrides);
    process.exitCode = 0;
    globalThis.fetch = (input, init) => {
      assert.equal(new URL(input instanceof Request ? input.url : input).hostname, '127.0.0.1', 'test attempted external network');
      return originalFetch(input, init);
    };
    process.stdout.write = capture('stdout'); process.stderr.write = capture('stderr');
    try { await main(args); result.status = process.exitCode || 0; }
    catch (error) { result.status = 1; result.stderr += 'FAIL ' + error.message; }
    return result;
  } finally {
    process.stdout.write = stdout; process.stderr.write = stderr;
    globalThis.fetch = originalFetch;
    for (const name of Object.keys(process.env)) if (!(name in originalEnv)) delete process.env[name];
    Object.assign(process.env, originalEnv); process.exitCode = originalExit;
  }
}
const noSecret = value => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  // Do not let assertion diagnostics include the secret or the inspected output.
  for (const s of [dummy, dummy.slice(2)]) assert.equal(text.toLowerCase().includes(s.toLowerCase()), false, 'secret appeared in output');
};

test('official SDK dry run: four PASS, provenance, zero environment-key leakage', { timeout: 60000 }, async () => {
  const result = await launch(['--dry-run'], { X402_TESTNET_PRIVATE_KEY: dummy });
  noSecret(result.stdout + result.stderr);
  assert.equal(result.error, undefined, 'runner timed out or failed to start');
  assert.equal(result.status, 0, 'runner failed; inspect static PASS/FAIL output');
  assert.equal(result.stderr, '');
  const cases = ['allowed', 'policy-block', 'quote-inflation', 'receipt-round-trip'];
  for (const name of cases) assert.ok(result.stdout.includes('PASS ' + name), 'missing PASS');
  assert.ok(result.stdout.includes('MOCK explorer (synthetic transaction): https://sepolia.basescan.org/tx/'));
  const filename = result.stdout.match(/^Provenance: (.+)$/m)?.[1].trim();
  assert.ok(filename && filename.startsWith(resolve(HERE, 'out')), 'output escaped testnet/out');
  assert.ok(filename.endsWith('-ts.json'));
  const raw = readFileSync(filename, 'utf8'); noSecret(raw);
  const report = JSON.parse(raw);
  assert.equal(report.mode, 'dry-run'); assert.equal(report.network, NETWORK);
  assert.match(report.repoCommit, /^[0-9a-f]{40}$/);
  assert.equal(report.sdkVersions['@x402/core'], '2.30.0');
  assert.equal(report.sdkVersions['@x402/fetch'], '2.30.0');
  assert.equal(report.sdkVersions['@x402/evm'], '2.30.0');
  assert.match(report.runtime.node, /^v/);
  assert.match(report.facilitatorURL, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(report.rpcURL, /^http:\/\/127\.0\.0\.1:\d+\/rpc$/);
  assert.deepEqual(report.cases.map(c => c.case), cases);
  assert.ok(report.cases.every(c => c.status === 'PASS'));
  assert.equal(report.cases[0].signingCalls, 1); assert.equal(report.cases[0].paidRetries, 1);
  for (const c of report.cases.slice(1, 3)) {
    assert.equal(c.signingCalls, 0); assert.equal(c.paidRetries, 0);
  }
  assert.equal(report.cases[1].reason, 'max_per_call');
  assert.equal(report.cases[2].reason, 'expected_price_exceeded');
  assert.equal(report.cases[3].transferVerified, true);
  assert.equal(report.cases[3].amountAtomic, COST);
  assert.equal(report.cases[3].transaction, report.cases[0].transaction);
  assert.deepEqual(report.transactionHashes, [report.cases[0].transaction]);
  const names = readdirSync(resolve(ROOT, 'spec/policy/vectors')).filter(n => n.endsWith('.json')).sort();
  const sha = b => createHash('sha256').update(b).digest('hex');
  const hashes = Object.fromEntries(names.map(n => [n, sha(readFileSync(resolve(ROOT, 'spec/policy/vectors', n)))]));
  assert.deepEqual(report.vectorHashes, hashes);
  assert.equal(report.vectorSetHash, sha(names.map(n => n + '\0' + hashes[n] + '\n').join('')));
  for (const [name, hash] of Object.entries(report.artifactHashes)) assert.equal(hash, sha(readFileSync(resolve(ROOT, name))));
  // Scan every retained provenance file, including earlier dry runs.
  for (const name of readdirSync(resolve(HERE, 'out'))) {
    noSecret(name); if (name.endsWith('.json')) noSecret(readFileSync(resolve(HERE, 'out', name), 'utf8'));
  }
});

test('real mode refuses missing private key before any network or SDK initialization', async () => {
  const result = await launch([]);
  noSecret(result.stdout + result.stderr);
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes('missing_X402_TESTNET_PRIVATE_KEY'));
  assert.equal(result.stdout, '');
});

test('entrypoint rejects mainnet networks, facilitator URLs, and RPC URLs before network', async () => {
  const configurations = [
    { X402_TESTNET_NETWORK: 'eip155:8453' },
    { X402_TESTNET_NETWORK: 'solana:mainnet' },
    { X402_TESTNET_FACILITATOR_URL: 'https://api.cdp.coinbase.com/platform/v2/x402' },
    { X402_TESTNET_FACILITATOR_URL: 'https://mainnet.example/facilitator' },
    { X402_TESTNET_RPC_URL: 'https://mainnet.base.org' },
    { X402_TESTNET_RPC_URL: 'http://127.0.0.1:1/sepolia' },
    { X402_TESTNET_RPC_URL: 'https://sepolia.example@mainnet.base.org' },
  ];
  for (const config of configurations) for (const args of [[], ['--dry-run']]) {
    const result = await launch(args, { X402_TESTNET_PRIVATE_KEY: dummy, ...config });
    noSecret(result.stdout + result.stderr);
    assert.equal(result.status, 1); assert.equal(result.stdout, '');
    assert.match(result.stderr, /FAIL (network_must_be_Base_Sepolia|facilitator_must_be_public_testnet_endpoint|rpc_must_be_Sepolia_https)/);
  }
  assert.throws(() => settings({ X402_TESTNET_NETWORK: 'eip155:1' }, true), /Base_Sepolia/);
});

test('receipt verifier rejects absent, failed, wrong-token, wrong-payee, wrong-payer, wrong-amount receipts', () => {
  const tx = '0x' + 'aa'.repeat(32), payer = '0x' + '33'.repeat(20), payTo = '0x' + '22'.repeat(20);
  const topic = a => '0x' + a.slice(2).padStart(64, '0');
  const good = { transactionHash: tx, status: '0x1', blockNumber: '0x1', blockHash: tx,
    logs: [{ address: ASSET, topics: [TRANSFER, topic(payer), topic(payTo)], data: '0x' + BigInt(COST).toString(16).padStart(64, '0') }] };
  assert.equal(validateReceipt(good, tx, payTo, payer).transferVerified, true);
  assert.throws(() => validateReceipt(null, tx, payTo, payer));
  for (const mutate of [
    r => { r.status = '0x0'; }, r => { r.transactionHash = '0x' + 'bb'.repeat(32); }, r => { r.logs = []; },
    r => { r.logs[0].address = payer; }, r => { r.logs[0].topics[1] = topic(payTo); },
    r => { r.logs[0].topics[2] = topic(payer); }, r => { r.logs[0].data = '0x' + '00'.repeat(32); },
    r => { r.logs[0].removed = true; },
  ]) {
    const receipt = structuredClone(good); mutate(receipt);
    assert.throws(() => validateReceipt(receipt, tx, payTo, payer));
  }
});
