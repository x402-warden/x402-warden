import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { relative } from 'node:path';
import { performance } from 'node:perf_hooks';

// Lane A now defines State.reservations[key].status === 'uncertain'. Strict mode
// asserts that API. The explicitly marked legacy flag is for older guard builds
// that expose only spentAtomic/pendingAtomic, and never turns those into PASS.
const UNCERTAIN_API_EXPECTED_TO_CHANGE = process.env.COMPAT_UNCERTAIN_API ?? 'strict';
assert.ok(['strict', 'legacy-observe'].includes(UNCERTAIN_API_EXPECTED_TO_CHANGE));
const guardUrl = process.env.WARDEN_MODULE
  ? pathToFileURL(process.env.WARDEN_MODULE)
  : new URL('../x402-warden/dist/index.js', import.meta.url);
const { guard, MemoryStore, captureRequestUrl } = await import(guardUrl.href);
const guardArtifacts = () => Object.fromEntries([
  ['entry', guardUrl],
  ['implementation', new URL('../x402-warden/dist/src/index.js', import.meta.url)],
  ['store', new URL('../x402-warden/dist/src/store.js', import.meta.url)],
].map(([name, url]) => [name, createHash('sha256').update(readFileSync(url)).digest('hex')]));
const initialGuardArtifacts = guardArtifacts();
const NETWORK = 'eip155:31337';
const ASSET = '0x1111111111111111111111111111111111111111';
const PAYEE = '0x2222222222222222222222222222222222222222';
const OTHER_PAYEE = '0x3333333333333333333333333333333333333333';
const COST = '100000';
const sdkSpendControls = { allowedAssets: [{ network: NETWORK, asset: ASSET, maxAmountPerPayment: '1000000' }] };
const basePolicy = { maxPerCallUsd: '1', maxDailyUsd: '1', allowedNetworks: [NETWORK], allowedAssets: { [NETWORK]: [ASSET] } };
const encode = data => Buffer.from(JSON.stringify(data)).toString('base64');
const decode = value => JSON.parse(Buffer.from(value, 'base64').toString('utf8'));
const atomic = (state, field) => BigInt(state[field] ?? '0');
const digest = data => createHash('sha256').update(data).digest('hex');
const here = fileURLToPath(new URL('.', import.meta.url));
process.chdir(here);

class GuardFailure extends Error {
  constructor(bug, expected, observed) {
    super(expected);
    Object.assign(this, { bug, expected, observed });
  }
}
const expect = (condition, bug, expected, observed) => { if (!condition) throw new GuardFailure(bug, expected, observed); };
const invariant = (condition, message) => { if (!condition) throw new Error(`HARNESS PRECONDITION: ${message}`); };

async function loadSdk(tag) {
  const [core, fetchModule, axiosModule, evm] = await Promise.all([
    import(`core${tag}/client`), import(`fetch${tag}`), import(`axios${tag}`), import(`evm${tag}/exact/client`),
  ]);
  // Use dependencies/peer dependency of the installed official SDK packages.
  const evmRequire = createRequire(import.meta.resolve(`evm${tag}`));
  const axiosRequire = createRequire(import.meta.resolve(`axios${tag}`));
  const accounts = await import(pathToFileURL(evmRequire.resolve('viem/accounts')).href);
  const viem = await import(pathToFileURL(evmRequire.resolve('viem')).href);
  const { default: axios } = await import(pathToFileURL(axiosRequire.resolve('axios')).href);
  const require = createRequire(import.meta.url);
  const versions = Object.fromEntries(['core', 'fetch', 'axios', 'evm'].map(name => {
    // package.json is deliberately not exported: resolve the published entry.
    const entry = require.resolve(`${name}${tag}`);
    const manifest = JSON.parse(readFileSync(new URL('../../package.json', pathToFileURL(entry)), 'utf8'));
    return [name, manifest.version];
  }));
  invariant(new Set(Object.values(versions)).size === 1, `mixed alias versions: ${JSON.stringify(versions)}`);
  const actualCoreVersions = Object.fromEntries(['fetch', 'axios', 'evm'].map(name => {
    const resolveFrom = createRequire(import.meta.resolve(`${name}${tag}`));
    const entry = resolveFrom.resolve('@x402/core/client');
    const manifest = JSON.parse(readFileSync(new URL('../../../package.json', pathToFileURL(entry)), 'utf8'));
    return [name, manifest.version];
  }));
  invariant(Object.values(actualCoreVersions).every(v => v === versions.core), `wrapper/scheme resolved wrong core version: ${JSON.stringify(actualCoreVersions)}`);
  versions.transitiveCore = actualCoreVersions;
  return { ...core, fetchModule, axiosModule, evm, accounts, viem, axios, versions };
}

async function fixture(sdk, transport, options = {}) {
  const events = [], requests = [], responses = [], errors = [], signed = [], snapshots = [], payloadShapes = [];
  const account = sdk.accounts.privateKeyToAccount('0x' + randomBytes(32).toString('hex'));
  const store = new MemoryStore();
  const originalSet = store.set.bind(store);
  store.set = state => { snapshots.push(structuredClone(state)); return originalSet(state); };
  const signer = {
    address: account.address,
    async signTypedData(data) {
      invariant(data.domain.chainId === 31337 && data.domain.verifyingContract.toLowerCase() === ASSET,
        'signing must be limited to fake chain 31337 and fake asset');
      events.push('sign');
      if (options.signingFailure) throw new Error('local signer intentionally unavailable');
      const signature = await account.signTypedData(data);
      signed.push({ data, signature });
      return signature;
    },
  };
  const scheme = new sdk.evm.ExactEvmScheme(signer);
  const config = { schemes: [{ network: NETWORK, client: scheme }], spendControls: options.spendControls === false ? false : sdkSpendControls };
  const client = sdk.x402Client.fromConfig(config);
  invariant(client instanceof sdk.x402Client, 'must use the real aliased x402Client');
  let phase = 'observer';
  // Transparent instrumentation: original official hook registration and execution.
  for (const [method, label] of [['onBeforePaymentCreation', 'before'], ['onAfterPaymentCreation', 'after'],
    ['onPaymentCreationFailure', 'failure'], ['onPaymentResponse', 'response']]) {
    const register = client[method].bind(client);
    client[method] = hook => {
      const owner = phase;
      return register(async ctx => {
        events.push(`${owner}.${label}`);
        if (label === 'after') payloadShapes.push({ observer: owner, keys: Object.keys(ctx.paymentPayload),
          undefinedOwnProperties: Object.keys(ctx.paymentPayload).filter(key => ctx.paymentPayload[key] === undefined) });
        if (label === 'response') responses.push({ owner, settleResponse: ctx.settleResponse ?? null,
          hasError: !!ctx.error, paymentRequiredError: ctx.paymentRequired?.error ?? null });
        return hook(ctx);
      });
    };
  }
  const registerOther = () => {
    phase = 'other';
    client.onBeforePaymentCreation(async ctx => {
      if (options.other === 'abort') return { abort: true, reason: 'compat_other_hook_abort' };
      if (options.other === 'throw') throw new Error('compat_other_hook_throw');
      if (options.other === 'inflate') ctx.selectedRequirements.amount = '900000';
    });
    client.onAfterPaymentCreation(async () => { if (options.afterThrow) throw new Error('compat_after_hook_throw'); });
    client.onPaymentResponse(async () => {
      if (options.recover) return { recovered: true };
    });
  };
  if (options.otherOrder === 'before') registerOther();
  phase = 'guard';
  const policy = { ...basePolicy, ...options.policy };
  const httpClient = options.bindUrl
    ? new (transport === 'fetch' ? sdk.fetchModule.x402HTTPClient : sdk.axiosModule.x402HTTPClient)(client) : null;
  const guardOptions = { store, requireObservedUrl: false, ...(options.bindUrl ? { observedUrls: captureRequestUrl(httpClient), requireObservedUrl: true } : {}) };
  invariant(guard(client, policy, guardOptions) === client, 'guard must return the real client unchanged');
  if (options.otherOrder === 'after') registerOther();
  let origin, challenges = 0;
  let activeController;
  const server = http.createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url, origin);
      const paymentHeader = req.headers['payment-signature'];
      if (!paymentHeader) challenges++;
      const amount = options.sequence && challenges > 1 ? '900000' : url.searchParams.get('amount') ?? COST;
      const quoteUrl = options.resourceMismatch ? `http://127.0.0.1:1/claimed` : url.href;
      const requirements = { scheme: 'exact', network: NETWORK, asset: ASSET, amount, payTo: PAYEE,
        maxTimeoutSeconds: 60, extra: { name: 'CompatFakeUSDC', version: '2', assetTransferMethod: 'eip3009' } };
      const required = { x402Version: 2, resource: { url: quoteUrl, description: 'Loopback SDK compatibility test', mimeType: 'application/json' }, accepts: options.emptyAccepts ? [] : [requirements],
        ...(options.omitExtensions ? {} : { extensions: {} }) };
      requests.push({ url: url.href, resourceUrl: quoteUrl, amount, paid: !!paymentHeader });
      res.setHeader('content-type', 'application/json');
      if (!paymentHeader) {
        res.writeHead(402, { 'PAYMENT-REQUIRED': encode(required) });
        res.end(JSON.stringify(required));
        return;
      }
      const payload = decode(paymentHeader);
      const authorization = payload.payload?.authorization;
      const signature = payload.payload?.signature;
      invariant(payload.x402Version === 2 && authorization && /^0x[0-9a-f]{130}$/i.test(signature), 'real v2 signed authorization');
      const signing = signed.find(s => s.signature === signature);
      invariant(signing, 'received signature must originate from local signer');
      invariant(String(signing.data.message.value) === authorization.value, 'signed and transmitted amounts must match');
      invariant(authorization.to.toLowerCase() === PAYEE, 'local payee');
      invariant(await sdk.viem.verifyTypedData({ ...signing.data, address: account.address, signature }), 'EIP-712 signature verification');
      requests.at(-1).signatureValid = true;
      requests.at(-1).signedAtomic = authorization.value;
      if (options.mode === 'reject') { req.socket.destroy(); return; }
      if (options.mode === 'timeout') { activeController.abort(new Error('compat request timeout')); return; }
      if (options.mode === 'http500') { res.writeHead(500); res.end('{"error":"after accepting authorization"}'); return; }
      let receipt = { success: true, transaction: '0x' + 'aa'.repeat(32), network: NETWORK, payer: account.address };
      if (options.mode === 'afterSettleAbort') receipt = { ...receipt, success:false, errorReason:'compat_after_settle_abort' };
      if (options.mode === 'preflight') receipt = { success:false, transaction:'', network:NETWORK, errorReason:'settlement_preflight_failed' };
      if (options.mode === 'pending') receipt = { ...receipt, success: false, errorReason: 'settlement_pending' };
      if (options.mode === 'failed') receipt = { success: false, errorReason: 'invalid_exact_evm_payload_signature', transaction: '', network: NETWORK };
      if (options.mode !== 'missing') res.setHeader('PAYMENT-RESPONSE', encode(receipt));
      if (options.mode === 'pending402') {
        res.setHeader('PAYMENT-REQUIRED', encode({ ...required, error: 'settlement_pending' }));
        res.removeHeader('PAYMENT-RESPONSE');
        res.writeHead(402);
      } else res.writeHead(200);
      res.end('{"ok":true,"mockSettlement":true}');
    })().catch(error => { errors.push(error.stack); res.destroy(error); });
  });
  const sockets = new Set();
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${server.address().port}`;
  // Only loopback URLs can be requested. Native fetch, official Axios HTTP adapter.
  const localFetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    invariant(url.origin === origin, 'transport attempted nonlocal request');
    const pending = globalThis.fetch(input, init);
    if (options.mode !== 'timeout') return pending;
    // Deterministic timeout after the loopback server verifies the paid signature.
    // Race explicitly: native fetch abort delivery differs across Node builds.
    const signal = activeController.signal;
    return Promise.race([pending, new Promise((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason);
      signal.addEventListener('abort', () => reject(signal.reason), {once:true});
    })]);
  };
  const axiosInstance = sdk.axios.create({ proxy: false, maxRedirects: 0, timeout: 1500, adapter: 'http' });
  let fetchWithPay, axiosWithPay;
  if (options.fromConfig) {
    // Deliberately guards a different client: demonstrates helper isolation.
    fetchWithPay = sdk.fetchModule.wrapFetchWithPaymentFromConfig(localFetch, config);
    axiosWithPay = sdk.axiosModule.wrapAxiosWithPaymentFromConfig(axiosInstance, config);
  } else {
    fetchWithPay = sdk.fetchModule.wrapFetchWithPayment(localFetch, httpClient ?? client);
    axiosWithPay = sdk.axiosModule.wrapAxiosWithPayment(axiosInstance, httpClient ?? client);
  }
  const request = async (path = '/paid') => {
    const url = origin + path;
    const controller = new AbortController();
    activeController = controller;
    // Covers the paid HTTP request, not just the initial challenge.
    const timer = setTimeout(() => controller.abort(new Error('compat request timeout')), 3000);
    try {
      let response;
      if (transport === 'fetch') { response = await fetchWithPay(url, { signal: controller.signal }); await response.text(); }
      else response = await axiosWithPay.get(url, { signal: controller.signal });
      return { status: response.status, error: null };
    } catch (error) { return { status: error.response?.status ?? null, error: error.message }; }
    finally { clearTimeout(timer); }
  };
  const observe = async outcome => ({ outcome, policy, guardOptions: { observedRequestUrlBound: !!options.bindUrl }, sdkSpendControls: config.spendControls, events: [...events],
    signingCalls: events.filter(e => e === 'sign').length, signaturesProduced: signed.length,
    requests: structuredClone(requests), responseHooks: structuredClone(responses), payloadShapes, store: await store.get(), snapshots });
  const close = async () => {
    await new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
      for (const socket of sockets) socket.destroy();
    });
    invariant(errors.length === 0, `server error: ${errors.join('\n')}`);
  };
  return { sdk, client, store, events, signed, requests, responses, request, observe, close, origin };
}

const cases = [];
function test(id, description, options, check) { cases.push({ id, description, options, check }); }
const blocked = (o, reason) => {
  invariant(o.outcome.error, 'request must reject for a guard policy block');
  expect(o.signingCalls === 0 && o.signaturesProduced === 0 && o.requests.every(r => !r.paid), 'policy-bypass',
    'Policy block must occur before signing and before a paid retry', o);
  expect(o.outcome.error.includes(reason), 'wrong-block-reason', `Guard must block for ${reason}`, o);
};
const settled = o => {
  invariant(o.outcome.status === 200 && o.requests.some(r => r.signatureValid), `allowed flow must reach mock settlement: ${JSON.stringify(o.outcome)}`);
  expect(o.store.spentAtomic === COST && atomic(o.store, 'pendingAtomic') === 0n, 'settled-not-recorded',
    'Successful receipt converts the reservation to 100000 spent atomic units', o);
};
const unsignedRelease = o => {
  invariant(o.outcome.error?.includes('compat_other_hook'), 'other hook must reject request');
  invariant(o.signaturesProduced === 0 && o.signingCalls === 0 && o.requests.every(r => !r.paid), 'abort must precede signing');
  expect(atomic(o.store, 'pendingAtomic') === 0n && atomic(o.store, 'spentAtomic') === 0n, 'later-before-hook-budget-leak',
    'An unsigned aborted creation must leave spent=0 and pending=0', o);
};
function uncertain(o) {
  invariant(o.signaturesProduced === 1 && o.requests.some(r => r.paid && r.signatureValid), 'uncertain cases must transmit a valid authorization');
  const retained = atomic(o.store, 'spentAtomic') + atomic(o.store, 'pendingAtomic') + atomic(o.store, 'uncertainAtomic');
  expect(retained >= BigInt(COST), 'ambiguous-payment-budget-restored',
    'A transmitted authorization without definitive settlement must retain at least 100000 atomic budget', o);
  if (UNCERTAIN_API_EXPECTED_TO_CHANGE === 'legacy-observe' && !o.store.reservations) {
    // Explicitly verify current public behavior, never silently relax strict mode.
    invariant(o.store.reservations === undefined, 'legacy mode applies only without reservations API');
    return;
  }
  const uncertainReservations = Object.values(o.store.reservations ?? {}).filter(r => r.status === 'uncertain');
  expect(uncertainReservations.reduce((total, r) => total + BigInt(r.amount), 0n) === BigInt(COST), 'uncertain-state-unreported',
    'Public Store.get().reservations must report status=uncertain totaling 100000 after an ambiguous paid outcome', o);
}

test('allowed', '(a) allowed payment and successful spend accounting', {}, settled);
test('allowed-no-extensions', '(a) ordinary valid v2 quote omits optional extensions', { omitExtensions: true }, o => {
  expect(o.outcome.status === 200, 'sdk-undefined-extensions-rejected',
    'Official SDK payload with own extensions:undefined must be accepted and reach HTTP 200; absent optional extensions are valid', o);
  settled(o);
});
test('policy-block', '(b) guard cap aborts before signing', { policy: { maxPerCallUsd: '0.01' } }, o => blocked(o, 'max_per_call'));
test('later-before-abort', '(c,j) other before-hook aborts after guard reservation', { otherOrder: 'after', other: 'abort' }, unsignedRelease);
test('earlier-before-abort', '(j) other before-hook aborts before guard', { otherOrder: 'before', other: 'abort' }, unsignedRelease);
test('later-before-throw', '(j) later before-hook throws after reservation', { otherOrder: 'after', other: 'throw' }, unsignedRelease);
test('paid-reject', '(d) server accepts signature then resets connection', { mode: 'reject' }, o => { invariant(o.outcome.error, 'socket reset must reject'); uncertain(o); });
test('paid-timeout', '(d) server accepts signature then never responds', { mode: 'timeout' }, o => { invariant(o.outcome.error, 'timeout must reject'); uncertain(o); });
test('paid-http500', '(d) paid response is HTTP 500 without receipt', { mode: 'http500' }, uncertain);
test('settlement-pending', '(e) success:false with settlement_pending and transaction hash', { mode: 'pending' }, uncertain);
test('settlement-pending402', '(e) second 402 declares settlement_pending without receipt', { mode: 'pending402' }, uncertain);
test('missing-receipt', '(e) paid 200 has no PAYMENT-RESPONSE', { mode: 'missing' }, uncertain);

// P2.06, research integration item 4: signed failure never proves no debit.
test('after-settle-abort', 'AfterSettleAbortError wire result retains transaction and budget', {mode:'afterSettleAbort'}, o => {
  invariant(o.responseHooks.some(r=>r.settleResponse?.success===false && r.settleResponse.transaction && r.settleResponse.errorReason==='compat_after_settle_abort'), 'abort receipt reaches real SDK response hooks');
  uncertain(o);
});
test('settlement-preflight-failed', 'settlement_preflight_failed retains signed capacity', {mode:'preflight'}, o => {
  invariant(o.responseHooks.some(r=>r.settleResponse?.errorReason==='settlement_preflight_failed'), 'preflight failure reaches real SDK response hooks');
  uncertain(o);
});
test('empty-accepts', 'empty accepts refuses cleanly before signing', {emptyAccepts:true}, o => {
  blocked(o,'No network/scheme registered');
  expect(atomic(o.store,'pendingAtomic')===0n && atomic(o.store,'spentAtomic')===0n,'empty-accepts-accounting','Empty challenge cannot reserve or spend',o);
});

test('failure-receipt', 'untrusted server failure receipt conservatively retains uncertainty', { mode: 'failed' }, o => {
  invariant(o.responseHooks.some(r => r.settleResponse?.success === false), 'failure receipt reaches response hooks');
  uncertain(o);
});
test('quote-inflation-under-cap', '(f) 0.10 -> 0.90 under a $1 cap, 20% drift limit', { policy: { maxPriceDriftPercent: 20 }, sequence: true }, o => {
  invariant(o.first?.status === 200, 'price baseline payment must succeed');
  expect(o.outcome.error?.includes('price_drift') && o.signaturesProduced === 1 && o.requests.filter(r => r.paid).length === 1,
    'price-drift-bypass', 'Second quote at 900000 must fail for price_drift before producing another signature', o);
  expect(o.store.spentAtomic === COST && atomic(o.store, 'pendingAtomic') === 0n, 'price-drift-accounting', 'Only the baseline quote is spent', o);
});
test('origin-mismatch-unbound', '(g) unbound guard cannot know actual fetched origin (attachment hazard)', { resourceMismatch: true, mismatchPins: true }, o => {
  invariant(o.outcome.status === 200 && o.signaturesProduced === 1, 'without URL binding SDK creation context has no actual fetched origin');
});
test('origin-mismatch-bound', '(g) actual request URL captured through official x402HTTPClient.onPaymentRequired',
  { resourceMismatch: true, bindUrl: true }, o => blocked(o, 'resource_origin_mismatch'));
test('origin-matching-bound', '(g) observed URL capture preserves an allowed same-origin payment', { bindUrl: true }, settled);
test('from-config-isolation', '(h) FromConfig ignores a separately guarded client (documented attachment hazard)',
  { fromConfig: true, policy: { maxPerCallUsd: '0.01' } }, o => {
    invariant(o.outcome.status === 200 && o.signaturesProduced === 1, 'FromConfig independently created client should demonstrate isolation');
    invariant(o.events.every(e => !e.startsWith('guard.')) && Object.keys(o.store).every(k => k === "schemaVersion"), 'separate guarded client must be unused');
  });
test('from-config-attached', '(h) construct with x402Client.fromConfig, guard it, pass same client to wrapper',
  { policy: { maxPerCallUsd: '0.01' } }, o => blocked(o, 'max_per_call'));
test('spend-controls-false-allow', '(i) explicit fake asset allowed with upstream spendControls:false', { spendControls: false }, settled);
test('spend-controls-false-block', '(i) upstream controls disabled, guard still caps at $0.01',
  { spendControls: false, policy: { maxPerCallUsd: '0.01' } }, o => blocked(o, 'max_per_call'));
test('spend-controls-false-over-dollar', '(i) upstream controls disabled, guard blocks $1.01 quote',
  { spendControls: false, path: '/paid?amount=1010000' }, o => blocked(o, 'max_per_call'));
test('upstream-cap', 'upstream explicit atomic cap rejects $1.01 before guard', { path: '/paid?amount=1010000' }, o => {
  invariant(o.outcome.error?.includes('spendControls') && o.signingCalls === 0 && !o.events.includes('guard.before'), 'upstream cap is evaluated before guard');
});
test('guard-before-other-hooks', '(j) successful before/after/response ordering: guard registered first', { otherOrder: 'after' }, o => {
  settled(o);
  for (const phase of ['before', 'after', 'response']) invariant(o.events.indexOf(`guard.${phase}`) < o.events.indexOf(`other.${phase}`), `${phase} registration order`);
});
test('guard-after-other-hooks', '(j) successful before/after/response ordering: guard registered last', { otherOrder: 'before' }, o => {
  settled(o);
  for (const phase of ['before', 'after', 'response']) invariant(o.events.indexOf(`other.${phase}`) < o.events.indexOf(`guard.${phase}`), `${phase} registration order`);
});
test('other-mutates-after-guard', '(j) later before-hook changes allowed $0.10 to $0.90 after evaluation',
  { otherOrder: 'after', other: 'inflate', policy: { maxPerCallUsd: '0.20' } }, o => {
    expect(o.signingCalls === 0 && !!o.outcome.error, 'requirements-mutation-after-guard', 'A later hook cannot sign a 900000 quote after guard approved only 100000 under a 200000 cap', o);
    expect(atomic(o.store, 'pendingAtomic') === 0n, 'later-before-hook-budget-leak', 'Mutation prevented before signing must not leak unsigned budget', o);
  });
test('other-mutates-before-guard', '(j) earlier before-hook inflates before guard evaluates',
  { otherOrder: 'before', other: 'inflate', policy: { maxPerCallUsd: '0.20' } }, o => blocked(o, 'max_per_call'));
test('signing-failure', 'signer throws inside SDK creation try/catch', { signingFailure: true }, o => {
  invariant(o.outcome.error?.includes('local signer intentionally unavailable') && o.signingCalls === 1 && o.signaturesProduced === 0, 'signer rejection must occur');
  expect(atomic(o.store, 'pendingAtomic') === 0n, 'signing-failure-budget-leak', 'Unsigned signer failure releases budget', o);
});
for (const order of ['before', 'after']) {
  test(`after-hook-throws-${order}`, `(j) other after-hook throws with registration ${order} guard`,
    { otherOrder: order, afterThrow: true }, o => {
      invariant(o.outcome.error?.includes('compat_after_hook_throw') && o.signaturesProduced === 1 && o.requests.every(r => !r.paid), 'after-hook throws after signing, before transport retry');
      expect(atomic(o.store, 'pendingAtomic') >= BigInt(COST), 'signed-after-hook-budget-restored', 'A signed authorization must remain reserved after another after-hook throws', o);
      expect(Object.values(o.store.reservations ?? {}).some(r => r.status === 'uncertain'), 'uncertain-state-unreported', 'Signed creation failure must be marked uncertain', o);
    });
  test(`response-recovery-${order}`, `(j) other response-hook returns recovered:true with registration ${order} guard`,
    { otherOrder: order, recover: true }, o => {
      invariant(o.outcome.status === 200 && o.requests.filter(r => r.signatureValid).length === 2, 'official wrapper recovery must make exactly two paid requests');
      expect(o.store.spentAtomic === '200000' && atomic(o.store, 'pendingAtomic') === 0n, 'earlier-response-hook-skips-accounting',
        'Both successful settlements must be counted even when another response-hook requests recovery before the guard runs', o);
    });
}

async function runCase(sdk, transport, testCase) {
  const started = performance.now();
  const row = { version: sdk.versions.core, transport, case: testCase.id, description: testCase.description,
    inputs: { ...testCase.options, network: NETWORK, asset: ASSET, quotedAtomic: COST }, status: 'PASS', classification: null };
  let f;
  try {
    f = await fixture(sdk, transport, testCase.options);
    if (testCase.options.mismatchPins) {
      // Actual origin is only known after binding. Pins are public mutable policy
      // configuration, set before any request; server quote chooses another origin.
      // Use store's public API to seed the pin for the actual fetched origin.
      await f.store.set({ day: new Date().toISOString().slice(0, 10), spentAtomic: '0', pendingAtomic: '0', payToPins: { [f.origin]: OTHER_PAYEE } });
    }
    let first;
    const boundedRequest = async path => {
      let timer;
      try { return await Promise.race([f.request(path), new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('HARNESS: request exceeded 5-second hard deadline')), 5000);
      })]); } finally { clearTimeout(timer); }
    };
    if (testCase.options.sequence) first = await boundedRequest('/paid');
    const outcome = await boundedRequest(testCase.options.path ?? '/paid');
    row.observed = { ...await f.observe(outcome), ...(first ? { first } : {}) };
    // Server errors must never be mislabeled as guard bugs.
    await f.close(); f = null;
    testCase.check(row.observed);
    if (UNCERTAIN_API_EXPECTED_TO_CHANGE === 'legacy-observe' && !row.observed.store.reservations && testCase.options.mode && ['reject', 'timeout', 'http500', 'pending', 'pending402', 'missing', 'failed'].includes(testCase.options.mode)) {
      row.status = 'N-A'; row.classification = 'legacy-api-observation';
      row.note = 'Explicit legacy mode; current pending behavior asserted; strict uncertain API requirement remains unverified.';
    }
  } catch (error) {
    row.status = 'FAIL';
    row.classification = error instanceof GuardFailure ? 'guard-bug' : 'harness-error';
    row.error = error.message;
    if (error instanceof GuardFailure) { row.bug = error.bug; row.expected = error.expected; }
    else row.stack = error.stack;
  } finally {
    if (f) { try { await f.close(); } catch (error) { row.status = 'FAIL'; row.classification = 'harness-error'; row.error = error.message; } }
  }
  row.elapsedMs = Math.round(performance.now() - started);
  return row;
}

function markdown(report) {
  const lines = ['# Official x402 SDK compatibility results', '',
    `Generated: ${report.generatedAt}. Node ${process.version}. Strict uncertainty mode: ${UNCERTAIN_API_EXPECTED_TO_CHANGE}.`, '',
    `**${report.summary.PASS} PASS / ${report.summary.FAIL} FAIL / ${report.summary['N-A']} N-A; ${report.summary.harnessErrors} harness errors.**`, '',
    `Guard module: \`${relative(fileURLToPath(new URL('../../', import.meta.url)), fileURLToPath(guardUrl)).replaceAll('\\', '/')}\`. Implementation SHA-256: \`${report.guard.implementationSha256}\`. Build stable during run: ${report.guard.buildStable}.`, '',
    'All payments use real SDK EIP-3009 signing on fake chain eip155:31337, fake asset 0x1111…1111 and throwaway random local keys. No RPC or facilitator is used. The loopback mock verifies EIP-712 signatures; receipts are synthetic and no on-chain settlement occurs.', '',
    '| Case | 2.23.0 fetch | 2.23.0 axios | 2.28.0 fetch | 2.28.0 axios | 2.30.0 fetch | 2.30.0 axios | 2.31.0 fetch | 2.31.0 axios |',
    '|---|---|---|---|---|---|---|---|---|'];
  for (const testCase of cases) {
    lines.push(`| ${testCase.id} | ` + ['2.23.0', '2.28.0', '2.30.0', '2.31.0'].flatMap(v => ['fetch', 'axios'].map(t => report.rows.find(r => r.version === v && r.transport === t && r.case === testCase.id)?.status ?? 'N-A')).join(' | ') + ' |');
  }
  lines.push('', '## Counts per version', '', '| SDK version | PASS | FAIL | N-A |', '|---|---|---|---|');
  for (const version of ['2.23.0', '2.28.0', '2.30.0', '2.31.0']) {
    const rows = report.rows.filter(row => row.version === version);
    lines.push(`| ${version} | ${['PASS', 'FAIL', 'N-A'].map(status => rows.filter(row => row.status === status).length).join(' | ')} |`);
  }
  lines.push('', '## Guard bugs found', '');
  const groups = Map.groupBy(report.rows.filter(r => r.classification === 'guard-bug'), row => row.bug);
  const explanations = {
    'sdk-undefined-extensions-rejected': 'Root cause: the official SDK constructs a payload with an own extensions property whose value is undefined when the optional quote extensions are absent. authorizationId calls canonical(payload), which rejects undefined. The guard throws in its after-hook after a real signature was already produced, and the paid retry never occurs. Other matrix cases explicitly declare extensions:{} to exercise subsequent lifecycle paths without modifying the SDK or guard.',
    'later-before-hook-budget-leak': 'Root cause: official x402Client executes before-hooks outside the try/catch which dispatches onPaymentCreationFailure. A later abort, throw, or exception from mutating the now-frozen quote leaves an unsigned reservation with status reserved and pendingAtomic=100000 until TTL reconciliation. Mutation is correctly prevented, but its unsigned reservation remains. Reproduce with a guard-approved 100000 quote followed by an aborting hook, a throwing hook, or an attempted amount change to 900000.',
    'signing-failure-budget-leak': 'Observed conservative design tradeoff: the new guard marks every creation failure uncertain because a later recovery hook could produce an authorization. In this fixture the signer explicitly throws before producing any signature and no recovery hook exists, yet 100000 remains pending with status uncertain until TTL reconciliation. This is an availability/accounting issue; no unauthorized payment occurs.',
    'earlier-response-hook-skips-accounting': 'Root cause: official handlePaymentResponse stops iterating at the first recovered:true. When an earlier application hook recovers, the guard response hook never sees either successful receipt. Both payments are valid and the wrapper returns 200, but spentAtomic remains 0 and pendingAtomic remains 200000, with two uncertain reservations. Registering the guard first passes. This is an ordering/composition limitation; budget is conservatively retained.',
  };
  if (!groups.size) lines.push('None observed.');
  for (const [bug, rows] of groups) {
    const sample = rows[0];
    lines.push(`### ${bug}`, '', `Affected: ${rows.map(r => `${r.version}/${r.transport}/${r.case}`).join(', ')}.`, '',
      `Inputs: ${sample.description}. Options: \`${JSON.stringify(sample.inputs)}\`. Policy: \`${JSON.stringify(sample.observed.policy)}\`.`, '',
      `Expected: ${sample.expected}.`, '', explanations[bug] ?? '', '', 'Observed by case:', '');
    for (const row of rows) {
      const o = row.observed;
      lines.push(`- ${row.version}/${row.transport}/${row.case}: outcome=${JSON.stringify(o.outcome)}; signed=${o.signaturesProduced}; paid retries=${o.requests.filter(r => r.paid).length}; store=${JSON.stringify(o.store)}; hooks=${o.events.join(' → ')}.`);
    }
    lines.push('');
  }
  lines.push('## Observed behavior for every cell', '');
  for (const row of report.rows) {
    const o = row.observed;
    lines.push(`- **${row.status} ${row.version}/${row.transport}/${row.case}**: ${row.description}. ` +
      (o ? `Outcome ${JSON.stringify(o.outcome)}; signatures ${o.signaturesProduced}; spent=${o.store.spentAtomic ?? '0'}, pending=${o.store.pendingAtomic ?? '0'}; reservations=${JSON.stringify(Object.values(o.store.reservations ?? {}).map(r => ({ amount: r.amount, status: r.status })))}.` : row.error));
  }
  lines.push('', '## Attachment and interpretation', '',
    '`wrapFetchWithPaymentFromConfig` and `wrapAxiosWithPaymentFromConfig` construct private clients. Guarding a separate client has no effect; the isolation case intentionally proves this and is PASS when isolation is observed. Use the attached pattern in README.md: `x402Client.fromConfig(config)`, then `guard(client, policy, {store})`, then `wrapFetchWithPayment(fetch, client)` (or Axios). No SDK monkey-patching is required for attachment.', '',
    'Uncertainty assertions use lane A\'s public `Store.get().reservations[key].status === "uncertain"` and verify that pending budget remains reserved. The old expected-to-change fallback is explicitly named `COMPAT_UNCERTAIN_API=legacy-observe`; it only applies to old builds without reservations, marks those observations N-A, and cannot convert restored budget into PASS. Transport errors do not call response hooks in these SDKs, so the new guard correctly marks authorization creation uncertain before sending.', '',
    'Hooks are transparently observed at registration and still execute through the real SDK. The later abort/throw cases check both zero signatures and the public store. Mutation cases assess composition with another application hook; hooks are trusted application code, not remote server code. The origin-bound cases use the guard public `captureRequestUrl(httpClient)` helper on a real official x402HTTPClient, pass its observedUrls to guard with requireObservedUrl:true, then pass that exact HTTP client to the wrapper. The unbound origin case intentionally demonstrates that a creation hook alone lacks the actual fetched URL; it is an attachment hazard observation, not a claim of origin enforcement.', '',
    'The under-cap inflation case reuses exactly the same resource URL; changing a query string would change the guard price-history key and invalidate that test.', '',
    '## Commands', '', '```powershell', 'Set-Location packages/x402-warden-compat',
    "$env:HTTP_PROXY=''; $env:HTTPS_PROXY=''; $env:ALL_PROXY=''", 'npm.cmd install --ignore-scripts --offline=false --fetch-retries=0 --fetch-timeout=20000 --cache ./.npm-cache --no-audit --no-fund',
    'npm.cmd run registry', 'npm.cmd test', '```', '',
    '`npm test` exits 0 for a clean matrix, 1 for reported guard failures, and 2 for harness/infrastructure errors. Full observations, hooks, store snapshots, exact package versions and input options are in results/matrix.json. Registry evidence is in results/registry.json.', '');
  if (report.summary.harnessErrors) lines.push('## Harness errors', '', ...report.rows.filter(r => r.classification === 'harness-error').map(r => `- ${r.version}/${r.transport}/${r.case}: ${r.error}`), '');
  return lines.join('\n');
}

const report = { schemaVersion: 1, generatedAt: new Date().toISOString(), uncertaintyMode: UNCERTAIN_API_EXPECTED_TO_CHANGE,
  guard: { module: relative(fileURLToPath(new URL('../../', import.meta.url)), fileURLToPath(guardUrl)).replaceAll('\\', '/'), entrySha256: digest(readFileSync(guardUrl)),
    sourceSha256: digest(readFileSync(new URL('../x402-warden/src/index.ts', import.meta.url))),
    artifactsAtStart: initialGuardArtifacts,
    implementationSha256: digest(readFileSync(new URL('../x402-warden/dist/src/index.js', import.meta.url))) },
  safety: { bind: '127.0.0.1', network: NETWORK, asset: ASSET, rpcCalls: 0, realSettlements: 0, keysPersisted: false },
  packages: [], rows: [] };
for (const tag of ['223', '228', '230', '231']) {
  let sdk;
  try { sdk = await loadSdk(tag); report.packages.push(sdk.versions); }
  catch (error) {
    for (const transport of ['fetch', 'axios']) for (const testCase of cases) report.rows.push({ version: `2.${tag.slice(1)}.0`, transport, case: testCase.id,
      description: testCase.description, status: 'FAIL', classification: 'harness-error', error: error.message, stack: error.stack });
    continue;
  }
  for (const transport of ['fetch', 'axios']) for (const testCase of cases) {
    const row = await runCase(sdk, transport, testCase);
    report.rows.push(row);
    console.log(`${row.status.padEnd(4)} ${row.version} ${transport.padEnd(5)} ${row.case}${row.error ? ': ' + row.error : ''}`);
  }
}
report.guard.artifactsAtEnd = guardArtifacts();
report.guard.buildStable = JSON.stringify(report.guard.artifactsAtStart) === JSON.stringify(report.guard.artifactsAtEnd);
report.summary = { PASS: 0, FAIL: 0, 'N-A': 0, harnessErrors: report.guard.buildStable ? 0 : 1, guardBugCells: 0 };
for (const row of report.rows) { report.summary[row.status]++; if (row.classification === 'harness-error') report.summary.harnessErrors++; if (row.classification === 'guard-bug') report.summary.guardBugCells++; }
report.summary.guardBugKinds = [...new Set(report.rows.filter(r => r.bug).map(r => r.bug))];
mkdirSync('results', { recursive: true });
writeFileSync('results/matrix.json', JSON.stringify(report, null, 2) + '\n');
writeFileSync('RESULTS.md', markdown(report));
console.log(JSON.stringify(report.summary));
process.exitCode = report.summary.harnessErrors ? 2 : report.summary.FAIL ? 1 : 0;
