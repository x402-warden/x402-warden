#!/usr/bin/env node
// No dotenv, key files, network discovery, or automatic settlement retries.
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve, dirname } from 'node:path';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const HERE = fileURLToPath(new URL('.', import.meta.url));
export const NETWORK = 'eip155:84532';
export const ASSET = '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
export const COST = '10000'; // 0.01 testnet USDC, six decimals
export const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const FACILITATOR = 'https://x402.org/facilitator';
const HASH = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const check = (condition, code) => { if (!condition) throw new Error(code); };
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64');
const decode = value => JSON.parse(Buffer.from(value, 'base64').toString());
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function repoCommit() {
  // Read-only Git metadata; also works where spawning git is sandbox-blocked.
  let gitDir = resolve(ROOT, '.git');
  try {
    const pointer = readFileSync(gitDir, 'utf8').trim();
    if (pointer.startsWith('gitdir: ')) gitDir = resolve(ROOT, pointer.slice(8));
  } catch { /* normal .git directory */ }
  const head = readFileSync(resolve(gitDir, 'HEAD'), 'utf8').trim();
  if (/^[0-9a-f]{40}$/.test(head)) return head;
  const ref = head.replace(/^ref: /, '');
  check(/^refs\/[A-Za-z0-9_/.-]+$/.test(ref) && !ref.split('/').includes('..'), 'git_HEAD_invalid');
  let commonDir = gitDir;
  try { commonDir = resolve(gitDir, readFileSync(resolve(gitDir, 'commondir'), 'utf8').trim()); } catch {}
  try {
    const commit = readFileSync(resolve(commonDir, ref), 'utf8').trim();
    check(/^[0-9a-f]{40}$/.test(commit), 'git_ref_invalid'); return commit;
  } catch {
    const row = readFileSync(resolve(commonDir, 'packed-refs'), 'utf8').split(/\r?\n/).find(line => line.endsWith(' ' + ref));
    check(row && /^[0-9a-f]{40} /.test(row), 'git_commit_unavailable'); return row.slice(0, 40);
  }
}

export function settings(env, dry) {
  check(!env.X402_TESTNET_NETWORK || env.X402_TESTNET_NETWORK === NETWORK, 'network_must_be_Base_Sepolia');
  const facilitator = env.X402_TESTNET_FACILITATOR_URL || FACILITATOR;
  // A testnet-looking hostname alone does not establish what a facilitator does.
  // Only the SDK's public testnet endpoint is approved, with redirects disabled.
  check(facilitator === FACILITATOR, 'facilitator_must_be_public_testnet_endpoint');
  const rpc = env.X402_TESTNET_RPC_URL || 'https://sepolia.base.org';
  let url;
  try { url = new URL(rpc); } catch { throw new Error('rpc_must_be_Sepolia_https'); }
  check(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash &&
    /sepolia/i.test(url.hostname + url.pathname) && !/mainnet/i.test(rpc), 'rpc_must_be_Sepolia_https');
  if (!dry) check(env.X402_TESTNET_PRIVATE_KEY, 'missing_X402_TESTNET_PRIVATE_KEY');
  const payTo = dry ? '0x2222222222222222222222222222222222222222' : env.X402_TESTNET_PAY_TO;
  check(ADDRESS.test(payTo || '') && !/^0x0{40}$/i.test(payTo), 'missing_or_invalid_X402_TESTNET_PAY_TO');
  return { facilitator, rpc, payTo };
}

export function validateReceipt(receipt, tx, payTo, payer) {
  check(receipt && receipt.transactionHash?.toLowerCase() === tx.toLowerCase(), 'receipt_transaction_mismatch');
  check(receipt.status === '0x1' && receipt.blockNumber && receipt.blockHash, 'receipt_not_successful');
  // receipt.to is the token/proxy contract, NOT the USDC recipient. Inspect logs.
  const topic = address => '0x' + address.slice(2).toLowerCase().padStart(64, '0');
  const transfers = (receipt.logs || []).filter(log => !log.removed &&
    log.address?.toLowerCase() === ASSET.toLowerCase() && log.topics?.[0]?.toLowerCase() === TRANSFER &&
    log.topics?.[1]?.toLowerCase() === topic(payer) && log.topics?.[2]?.toLowerCase() === topic(payTo));
  check(transfers.length === 1 && HASH.test(transfers[0].data) && BigInt(transfers[0].data) === BigInt(COST),
    'receipt_missing_expected_USDC_transfer');
  return { transaction: tx, payTo, asset: ASSET, amountAtomic: COST, transferVerified: true };
}

async function sdk() {
  const req = createRequire(new URL('../../packages/x402-warden-compat/harness.mjs', import.meta.url));
  const load = name => import(pathToFileURL(req.resolve(name)).href);
  const [core, fetchSDK, evm] = await Promise.all([load('core230/client'), load('fetch230'), load('evm230/exact/client')]);
  const evmReq = createRequire(req.resolve('evm230'));
  const accounts = await import(pathToFileURL(evmReq.resolve('viem/accounts')).href);
  const viem = await import(pathToFileURL(evmReq.resolve('viem')).href);
  function manifest(name, resolver = req) {
    let dir = dirname(resolver.resolve(name));
    for (let i = 0; i < 8; i++, dir = dirname(dir)) {
      try { const p = JSON.parse(readFileSync(resolve(dir, 'package.json'))); if (p.name && p.version) return p; } catch {}
    }
    throw new Error('SDK_manifest_missing');
  }
  const versions = Object.fromEntries(['core', 'fetch', 'evm'].map(n => {
    const p = manifest(n + '230'); check(p.name === '@x402/' + n && p.version === '2.30.0', 'SDK_version_mismatch');
    return [p.name, p.version];
  }));
  for (const name of ['fetch230', 'evm230']) {
    const p = manifest('@x402/core/client', createRequire(req.resolve(name)));
    check(p.version === '2.30.0', 'transitive_core_version_mismatch');
  }
  versions.viem = manifest('viem', evmReq).version;
  return { ...core, ...fetchSDK, ...evm, ...accounts, ...viem, versions };
}

async function listen(handler) {
  const server = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch(() => {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
      res.end('{"error":"local_handler_failed"}');
    });
  });
  server.requestTimeout = 25000;
  server.headersTimeout = 25000;
  await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(ok => {
    server.close(ok); server.closeAllConnections();
  }) };
}
function json(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body));
}
async function body(req) {
  const chunks = []; let size = 0;
  for await (const part of req) { size += part.length; check(size <= 65536, 'body_too_large'); chunks.push(part); }
  return JSON.parse(Buffer.concat(chunks).toString());
}

export async function main(args = process.argv.slice(2)) {
  const secret = process.env.X402_TESTNET_PRIVATE_KEY || '';
  // Fail closed if any selected output field happens to contain the environment secret.
  // Raw SDK/facilitator errors, signatures, authorizations, and environment are never emitted.
  const leaks = text => secret && [secret, secret.replace(/^0x/, '')].some(s => s && text.toLowerCase().includes(s.toLowerCase()));
  const emit = value => { const text = String(value); check(!leaks(text), 'secret_output_refused'); console.log(text); };
  const dry = args.includes('--dry-run');
  check(args.every(a => a === '--dry-run'), 'usage_node_run.mjs_[--dry-run]');
  const cfg = settings(process.env, dry);
  const deadline = setTimeout(() => { process.stderr.write('FAIL run_deadline_exceeded\n'); process.exit(1); }, 240000);
  const resources = [];
  try {
    const official = await sdk();
    const { guard, MemoryStore, captureRequestUrl } = await import('../../packages/x402-warden/dist/index.js');
    let account;
    try { account = official.privateKeyToAccount(dry ? '0x' + randomBytes(32).toString('hex') : secret); }
    catch { throw new Error('invalid_X402_TESTNET_PRIVATE_KEY'); }
    check(dry || account.address.toLowerCase() !== cfg.payTo.toLowerCase(), 'seller_payTo_must_differ_from_buyer');
    let signatures = 0, paidRequests = 0, verifies = 0, settles = 0, settlementTx = null;
    const signed = new Map(), chain = new Map();
    const mockTx = '0x' + sha(randomBytes(32));
    const signer = {
      address: account.address,
      async signTypedData(data) {
        check(data.domain.chainId === 84532 && data.domain.verifyingContract.toLowerCase() === ASSET.toLowerCase(), 'signing_domain_refused');
        signatures++;
        const signature = await account.signTypedData(data);
        if (dry) signed.set(signature, data);
        return signature;
      },
    };
    let facilitator = cfg.facilitator, rpc = cfg.rpc;
    const allowedURLs = new Set();
    async function request(url, init = {}) {
      check(!dry || allowedURLs.has(new URL(url).origin), 'dry_run_nonlocal_request_refused');
      const response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(20000) });
      check(response.ok, 'endpoint_HTTP_failure');
      const bytes = await response.text(); check(bytes.length <= 1048576, 'endpoint_body_too_large');
      return JSON.parse(bytes);
    }
    const post = (url, value) => request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
    if (dry) {
      const mock = await listen(async (req, res) => {
        if (req.url === '/supported') return json(res, 200, { kinds: [{ x402Version: 2, scheme: 'exact', network: NETWORK }], extensions: [], signers: {} });
        const b = await body(req);
        if (req.url === '/rpc') {
          if (b.method === 'eth_chainId') return json(res, 200, { jsonrpc: '2.0', id: b.id, result: '0x14a34' });
          check(b.method === 'eth_getTransactionReceipt', 'mock_RPC_method_refused');
          return json(res, 200, { jsonrpc: '2.0', id: b.id, result: chain.get(b.params[0]) || null });
        }
        check(['/verify', '/settle'].includes(req.url), 'mock_route_refused');
        const p = b.paymentPayload, r = b.paymentRequirements;
        const data = signed.get(p?.payload?.signature);
        check(b.x402Version === 2 && r.network === NETWORK && r.asset.toLowerCase() === ASSET.toLowerCase() && r.amount === COST &&
          r.payTo.toLowerCase() === cfg.payTo.toLowerCase() && data && p.payload.authorization.value === COST &&
          p.payload.authorization.to.toLowerCase() === cfg.payTo.toLowerCase() &&
          await official.verifyTypedData({ ...data, address: account.address, signature: p.payload.signature }), 'mock_signature_invalid');
        if (req.url === '/verify') { verifies++; return json(res, 200, { isValid: true, payer: account.address }); }
        settles++;
        check(settles === 1, 'duplicate_settlement_refused');
        const topic = a => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
        chain.set(mockTx, { transactionHash: mockTx, status: '0x1', blockNumber: '0x1', blockHash: '0x' + 'ab'.repeat(32),
          logs: [{ address: ASSET, topics: [TRANSFER, topic(account.address), topic(cfg.payTo)], data: '0x' + BigInt(COST).toString(16).padStart(64, '0') }] });
        return json(res, 200, { success: true, transaction: mockTx, network: NETWORK, payer: account.address });
      });
      resources.push(mock); allowedURLs.add(mock.url); facilitator = mock.url; rpc = mock.url + '/rpc';
    }
    async function rpcCall(method, params) {
      const reply = await post(rpc, { jsonrpc: '2.0', id: 1, method, params });
      check(!reply.error && reply.jsonrpc === '2.0' && reply.id === 1, 'RPC_failed'); return reply.result;
    }
    // Check the actual RPC chain and the facilitator's advertised network before signing.
    check(BigInt(await rpcCall('eth_chainId', [])) === 84532n, 'RPC_chain_is_not_Base_Sepolia');
    const supported = await request(facilitator + '/supported');
    check(supported.kinds?.some(k => k.x402Version === 2 && k.scheme === 'exact' && k.network === NETWORK), 'facilitator_missing_exact_Base_Sepolia');

    let seller;
    seller = await listen(async (req, res) => {
      const path = new URL(req.url, 'http://localhost').pathname;
      check(['/allowed', '/policy-block', '/quote-inflation'].includes(path), 'seller_route_refused');
      const amount = path === '/allowed' ? COST : path === '/policy-block' ? '20000' : '50000';
      const requirements = { scheme: 'exact', network: NETWORK, asset: ASSET, amount, payTo: cfg.payTo,
        maxTimeoutSeconds: 120, extra: { name: 'USDC', version: '2', assetTransferMethod: 'eip3009' } };
      const required = { x402Version: 2, resource: { url: seller.url + path, description: 'Local testnet purchase', mimeType: 'application/json' },
        accepts: [requirements], extensions: {} };
      if (!req.headers['payment-signature']) return json(res, 402, required, { 'PAYMENT-REQUIRED': encode(required) });
      paidRequests++;
      check(path === '/allowed' && paidRequests === 1, 'unexpected_paid_retry');
      const payload = decode(req.headers['payment-signature']);
      check(payload.accepted.network === NETWORK && payload.accepted.amount === amount, 'paid_requirements_mismatch');
      const wire = { x402Version: 2, paymentPayload: payload, paymentRequirements: requirements };
      const verified = await post(facilitator + '/verify', wire);
      check(verified.isValid === true, 'facilitator_verify_rejected');
      // Exactly one settlement call. An ambiguous response must be investigated, never retried.
      const receipt = await post(facilitator + '/settle', wire);
      check(receipt.success === true && receipt.network === NETWORK && HASH.test(receipt.transaction) && !/^0x0{64}$/i.test(receipt.transaction), 'facilitator_settlement_failed');
      settlementTx = receipt.transaction;
      json(res, 200, { ok: true }, { 'PAYMENT-RESPONSE': encode({ success: true, transaction: receipt.transaction, network: NETWORK, payer: account.address }) });
    });
    resources.push(seller); allowedURLs.add(seller.url);
    const results = []; let tx = null;
    async function paymentCase(id, cap, expected, blockReason) {
      const before = { signatures, paidRequests };
      const store = new MemoryStore();
      const client = official.x402Client.fromConfig({ schemes: [{ network: NETWORK, client: new official.ExactEvmScheme(signer) }],
        spendControls: { allowedAssets: [{ network: NETWORK, asset: ASSET, maxAmountPerPayment: '1000000' }] } });
      const httpClient = new official.x402HTTPClient(client);
      guard(client, { maxPerCallUsd: cap, maxDailyUsd: '0.10', allowedNetworks: [NETWORK], allowedAssets: { [NETWORK]: [ASSET] },
        expectedPriceUsd: { [seller.url + '/' + id]: expected } }, { store, observedUrls: captureRequestUrl(httpClient) });
      const localFetch = (input, init) => {
        check(new URL(input instanceof Request ? input.url : input).origin === seller.url, 'buyer_nonlocal_request_refused');
        return fetch(input, { ...init, redirect: 'error', signal: AbortSignal.timeout(45000) });
      };
      const paidFetch = official.wrapFetchWithPayment(localFetch, httpClient);
      try {
        let response, error;
        try { response = await paidFetch(seller.url + '/' + id); await response.text(); } catch (e) { error = e; }
        const signingCalls = signatures - before.signatures, paidRetries = paidRequests - before.paidRequests;
        if (blockReason) {
          check(error && String(error.message).includes(blockReason) && signingCalls === 0 && paidRetries === 0, 'guard_block_not_proved');
          check(BigInt((await store.get()).spentAtomic || '0') === 0n, 'blocked_payment_debited');
          results.push({ case: id, status: 'PASS', reason: blockReason, signingCalls, paidRetries });
        } else {
          check(!error && response.status === 200 && signingCalls === 1 && paidRetries === 1, 'allowed_payment_failed');
          const receipt = decode(response.headers.get('PAYMENT-RESPONSE'));
          check(HASH.test(receipt.transaction), 'settlement_hash_missing'); tx = receipt.transaction;
          check((await store.get()).spentAtomic === COST && (await store.get()).pendingAtomic === '0', 'settlement_accounting_failed');
          results.push({ case: id, status: 'PASS', signingCalls, paidRetries, transaction: tx });
        }
      } catch { results.push({ case: id, status: 'FAIL', ...(id === 'allowed' && settlementTx ? { transaction: settlementTx } : {}),
        reason: blockReason ? 'guard_block_not_proved' : 'allowed_payment_or_accounting_failed' }); }
      emit(`${results.at(-1).status} ${id}`);
    }
    await paymentCase('allowed', '0.01', '0.01');
    await paymentCase('policy-block', '0.01', '0.10', 'max_per_call');
    await paymentCase('quote-inflation', '0.10', '0.01', 'expected_price_exceeded');
    tx ||= settlementTx; // Preserve public settlement evidence even if a buyer hook failed.
    try {
      check(tx, 'allowed_case_has_no_transaction');
      const explorer = 'https://sepolia.basescan.org/tx/' + tx;
      emit((dry ? 'MOCK explorer (synthetic transaction): ' : 'Explorer: ') + explorer);
      let receipt;
      for (let attempt = 0; attempt < 12; attempt++) {
        receipt = await rpcCall('eth_getTransactionReceipt', [tx]);
        if (receipt) break;
        await new Promise(ok => setTimeout(ok, 1000));
      }
      results.push({ case: 'receipt-round-trip', status: 'PASS', explorer, ...validateReceipt(receipt, tx, cfg.payTo, account.address) });
    } catch { results.push({ case: 'receipt-round-trip', status: 'FAIL', transaction: tx, reason: 'receipt_or_expected_transfer_not_verified' }); }
    emit(`${results.at(-1).status} receipt-round-trip`);
    if (dry) check(verifies === 1 && settles === 1, 'mock_facilitator_call_count');
    const vectors = resolve(ROOT, 'spec/policy/vectors');
    const vectorFiles = readdirSync(vectors).filter(n => n.endsWith('.json')).sort();
    const vectorHashes = Object.fromEntries(vectorFiles.map(n => [n, sha(readFileSync(resolve(vectors, n)))]));
    const artifacts = ['verification/testnet/run.mjs', 'packages/x402-warden/dist/index.js', 'packages/x402-warden/dist/src/index.js',
      'packages/x402-warden/src/index.ts'];
    const commit = repoCommit();
    const generatedAt = new Date().toISOString();
    const report = { schemaVersion: 1, generatedAt, mode: dry ? 'dry-run' : 'live', repoCommit: commit,
      runtime: { node: process.version }, packages: { 'x402-warden': JSON.parse(readFileSync(resolve(ROOT, 'packages/x402-warden/package.json'))).version },
      sdkVersions: official.versions, network: NETWORK, facilitatorURL: facilitator, rpcURL: rpc,
      vectorSetHash: sha(vectorFiles.map(n => n + '\0' + vectorHashes[n] + '\n').join('')), vectorHashes,
      artifactHashes: Object.fromEntries(artifacts.map(n => [n, sha(readFileSync(resolve(ROOT, n)))])),
      expected: { payTo: cfg.payTo, asset: ASSET, amountAtomic: COST },
      evidence: dry ? 'Official SDK EIP-3009 signing; local mock facilitator and synthetic RPC receipt; no live settlement' : 'Public facilitator settlement and RPC Transfer-log check',
      cases: results, transactionHashes: tx ? [tx] : [] };
    const serialized = JSON.stringify(report, null, 2) + '\n'; check(!leaks(serialized), 'secret_provenance_refused');
    mkdirSync(resolve(HERE, 'out'), { recursive: true });
    const output = resolve(HERE, 'out', generatedAt.replace(/[:.]/g, '-') + '-ts.json');
    writeFileSync(output, serialized, { flag: 'wx' });
    emit('Provenance: ' + output);
    process.exitCode = results.every(r => r.status === 'PASS') ? 0 : 1;
  } finally {
    for (const resource of resources.reverse()) await resource.close();
    clearTimeout(deadline);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    // Only our static preflight diagnostics may leave the process. Never dump SDK errors/stacks.
    const allowed = ['missing_X402_TESTNET_PRIVATE_KEY', 'invalid_X402_TESTNET_PRIVATE_KEY', 'network_must_be_Base_Sepolia',
      'facilitator_must_be_public_testnet_endpoint', 'rpc_must_be_Sepolia_https', 'missing_or_invalid_X402_TESTNET_PAY_TO',
      'seller_payTo_must_differ_from_buyer', 'RPC_chain_is_not_Base_Sepolia', 'facilitator_missing_exact_Base_Sepolia', 'secret_output_refused', 'secret_provenance_refused'];
    console.error('FAIL ' + (allowed.includes(error.message) ? error.message : 'setup_or_transport_failed (check installed SDKs and testnet endpoints)'));
    process.exitCode = 1;
  });
}
