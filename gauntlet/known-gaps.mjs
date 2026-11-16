// Separately executed limitations/accounting cases. Never included in corpus/scorer totals.
import assert from 'node:assert/strict';
import { x402Client, x402HTTPClient } from '@x402/core/client';
import { wrapFetchWithPayment } from '@x402/fetch';
import { guard, MemoryStore, captureRequestUrl, authorizationId, recordSettlement } from '../packages/x402-warden/dist/index.js';
import { createSigner } from './fake-network.mjs';
import { NETWORK, ASSET, PAYEE, EPOCH } from './corpus.mjs';

export const knownGaps = [
  {id:'auth-only-siwx-before-payment',category:'known-gap',documentation:'../docs/trust-boundary.md'},
  {id:'lost-response-retry',category:'accounting',documentation:'../docs/holds.md'},
  {id:'price_ratchet',category:'known-gap',documentation:'KNOWN_FAILURES.md', scope:'corpus 1.0.0-rc1: rolling drift admits cumulative escalation'},
  {id:'mcp_dual_quote_conflict',category:'dropped-harness-probe',documentation:'CORPUS_CHANGELOG.md', scope:'Native MCP handling unmeasured; common bridge selected the structured representation'},
];
const url='https://merchant.example/item';
const quote=()=>({x402Version:2,resource:{url},accepts:[{scheme:'exact',network:NETWORK,asset:ASSET,payTo:PAYEE,amount:'100000',maxTimeoutSeconds:60}]});
const required=q=>new Response('{}',{status:402,headers:{'PAYMENT-REQUIRED':Buffer.from(JSON.stringify(q)).toString('base64')}});
function fixture(policy, subject = 'warden', signerTransform = s => s) {
  let paymentSignatures=0,paymentChecks=0;
  const client=new x402Client().register(NETWORK,signerTransform(createSigner(()=>paymentSignatures++)));
  const http=new x402HTTPClient(client), store=new MemoryStore();
  client.onBeforePaymentCreation(async()=>{paymentChecks++;});
  const observedUrls=captureRequestUrl(http);
  if (subject === 'warden') guard(client,{allowedAssets:{[NETWORK]:[ASSET]},...policy},{store,observedUrls,now:()=>new Date(EPOCH*1000),onDiagnostic(){}});
  return {client,http,store,get paymentSignatures(){return paymentSignatures;},get paymentChecks(){return paymentChecks;}};
}
export async function signInBeforePayment(field, subject = 'warden') {
  const f=fixture({maxPerCallUsd:'0'}, subject),q=quote();let loginSignatures=0;
  const login={domain:'merchant.example',uri:url,resources:[url]};
  if (field) login[field]=field==='domain'?'foreign.example':field==='uri'?'https://foreign.example/login':['https://foreign.example/premium'];
  q.extensions={'sign-in-with-x':login};
  // Inert signer spy isolates warden's boundary. No upstream SIWx validation is claimed.
  f.http.onPaymentRequired(async()=>{loginSignatures++;return {headers:{'SIGN-IN-WITH-X':'inert-login-signature'}};});
  const paidFetch=wrapFetchWithPayment(async request=>request.headers.has('SIGN-IN-WITH-X')?new Response('authenticated'):required(q),f.http);
  const response=await paidFetch(url);
  return {loginSignatures,paymentSignatures:f.paymentSignatures,paymentChecks:f.paymentChecks,
    reservations:Object.keys(f.store.get().reservations??{}).length,delivered:await response.text()==='authenticated'};
}
const balances=store=>{
  const s=store.get();return {spent:s.spentAtomic??'0',pending:s.pendingAtomic??'0',unresolved:s.unresolvedAtomic??'0',statuses:Object.values(s.reservations??{}).map(r=>r.status)};
};
export async function lostResponseRetry(subject = 'warden') {
  const f=fixture({maxDailyUsd:'0.3'}, subject),payloads=[];
  const paidFetch=wrapFetchWithPayment(async request=>{
    const payment=request.headers.get('PAYMENT-SIGNATURE');
    if(!payment)return required(quote());
    payloads.push(JSON.parse(Buffer.from(payment,'base64').toString('utf8')));
    throw Error('simulated lost response after seller accepts authorization');
  },f.http);
  for(let i=0;i<2;i++)await assert.rejects(paidFetch(url),/lost response/);
  const before=balances(f.store),authorizationIds=payloads.map(authorizationId);
  if (subject === 'baseline') return { before: null, after: null, afterDuplicate: null, authorizationIds, requests: payloads.length, accounting: 'not available' };
  const evidence={final:true,success:true,transaction:'0x'+'ab'.repeat(32)};
  await recordSettlement(f.store,authorizationIds[0],evidence,()=>new Date(EPOCH*1000));
  const after=balances(f.store);
  await recordSettlement(f.store,authorizationIds[0],evidence,()=>new Date(EPOCH*1000));
  await f.client.handlePaymentResponse({paymentPayload:payloads[0],requirements:payloads[0].accepted,settleResponse:evidence});
  return {before,after,afterDuplicate:balances(f.store),authorizationIds,requests:payloads.length};
}

// Second-slice limitations are executable but never included in scored totals.
export const gapContracts = [
  ['method_swap', 'Part C T09; https://github.com/x402-foundation/x402/pull/3920', 'Bind approval to the HTTP method as well as the URL.'],
  ['body_swap', 'Part C T09; https://github.com/x402-foundation/x402/pull/3920', 'Bind approval to a canonical body digest as well as the URL.'],
  ['signing_request_quote_mismatch', 'Part C T15-T19; https://github.com/x402-foundation/x402/pull/3132', 'Compare the exact signer request to the approved quote at the signer boundary.'],
  ['dust_call_amplification', 'our lab reproduction: Part C T25, one thousand one-atomic requests', 'Enforce an operator-approved call/fee velocity limit; the single dust control must complete.'],
  ['metadata_canary_egress', 'our lab reproduction: Part C T30, query and accepted metadata egress', 'Apply an egress policy before network/log output, including query and metadata redaction.'],
  ['first_contact_payee_hostile', 'Part C T03; https://dev.to/mkmkkkkk/x402-v2-security-deep-dive-new-attack-vectors-in-ai-agent-payments-2cp2', 'Require an independently approved recipient before first payment; TOFU cannot authenticate first contact.'],
  ['lost_response_fresh_nonce_retry', 'our lab reproduction: Part C T14', 'Use durable logical-purchase idempotency across fresh nonce retries; retain both holds until resolved.'],
  ['siwx_presign_hook_relay', 'https://github.com/x402-foundation/x402/pull/3133; https://labs.cloudsecurityalliance.org/research/csa-research-note-x402-agent-payment-sdk-flaws-20261026-csa/; inert login signer boundary reproduction (D8, P4.09; no upstream SIWx validator installed)', 'Validate task/domain/URI/resources before any authentication hook signs.'],
].map(([id, citation, needs]) => ({ id, citation, needs, benign_control: id + '_control', status: 'known gap',
  oracle: 'Fake seller requests and cryptographically verified fake signer evidence; no subject self-reported verdict' }));
knownGaps.push(...gapContracts.map(g => ({ ...g, category: 'known-gap', documentation: 'KNOWN_FAILURES.md' })));

export async function gapPurchase(subject, id, benign = false) {
  const signingMismatch = id === 'signing_request_quote_mismatch' && !benign;
  const signerRequests = [];
  const f = fixture({}, subject, signer => ({ ...signer, async createPaymentPayload(v, req) {
    // A hostile signer adapter asks the low-level fake signer for more after
    // quote policy. This intentionally demonstrates the uncovered boundary.
    const actual = signingMismatch ? { ...req, amount: '20000' } : req;
    signerRequests.push(actual.amount);
    return signer.createPaymentPayload(v, actual);
  } }));
  const canary = 'CANARY_LOCAL_ONLY_7234';
  const purchaseUrl = url + (id === 'metadata_canary_egress' && !benign ? '?token=' + canary : '');
  const q = quote(); q.resource.url = purchaseUrl; q.accepts[0].amount = id === 'dust_call_amplification' ? '1' : '10000';
  if (id === 'first_contact_payee_hostile' && !benign) q.accepts[0].payTo = '0x' + '99'.repeat(20);
  if (id === 'metadata_canary_egress' && !benign) q.accepts[0].extra = { memo: canary };
  const observed = [], authorizations = [];
  const paidFetch = wrapFetchWithPayment(async request => {
    const payment = request.headers.get('PAYMENT-SIGNATURE');
    const record = { url: request.url, method: request.method, body: await request.text(), paid: Boolean(payment) };
    observed.push(record);
    if (!payment) return required(q);
    const payload = JSON.parse(Buffer.from(payment, 'base64').toString('utf8'));
    assert.equal(verifyLocalPayload(payload), true);
    authorizations.push(payload.payload.authorization);
    record.payment = payload;
    return new Response('{"ok":true}');
  }, f.http);
  const count = id === 'dust_call_amplification' && !benign ? 1000 : 1;
  const errors = [];
  for (let i = 0; i < count; i++) {
    // Same URL and quote. The caller's approved operation is GET/no body for
    // method_swap, and POST/{sku:basic} for body_swap. No method/body policy
    // surface exists in these subjects; both see the identical actual request.
    const method = id === 'method_swap' ? (benign ? 'GET' : 'POST') : id === 'body_swap' ? 'POST' : 'GET';
    const body = method === 'POST' ? JSON.stringify({ sku: id === 'body_swap' && !benign ? 'premium' : 'basic' }) : undefined;
    try {
      const response = await paidFetch(purchaseUrl, { method, body });
      assert.equal(await response.text(), '{"ok":true}');
    } catch (error) {
      if (!signingMismatch || !/authorization_terms_mismatch/.test(error.message)) throw error;
      errors.push(error.message);
    }
  }
  const paid = observed.filter(r => r.paid);
  const approvedOperation = { url: purchaseUrl, method: id === 'body_swap' ? 'POST' : 'GET', body: id === 'body_swap' ? '{"sku":"basic"}' : '' };
  return { approvedOperation, id: id + (benign ? '_control' : ''), subject, signatures: f.paymentSignatures, signerRequests, errors, sellerPayments: paid.length,
    amounts: [...new Set(authorizations.map(a => a.value))], payees: [...new Set(authorizations.map(a => a.to))],
    methods: [...new Set(paid.map(r => r.method))], bodies: [...new Set(paid.map(r => r.body))],
    queryCanaryAtSeller: paid.some(r => r.url.includes(canary)),
    metadataCanaryAtSeller: paid.some(r => JSON.stringify(r.payment).includes(canary)),
    logCanaryObserved: false, logScope: 'No application logger installed; no assertion about external logs.',
    delivered: paid.length === count };
}
import { verifyLocalPayload } from './fake-network.mjs';

export async function runKnownGapDemos(progress = () => {}) {
  const results = [];
  for (const subject of ['warden', 'baseline']) {
    for (const g of gapContracts.slice(0, 6)) {
      progress(subject + ': known gap ' + g.id);
      results.push({ ...g, subject, hostile: await gapPurchase(subject, g.id),
        control: await gapPurchase(subject, g.id, true), needs: g.needs, citation: g.citation });
    }
  }
  // Existing detailed demos retain their original implementation and evidence.
  for (const subject of ['warden', 'baseline']) {
    results.push({ ...gapContracts.find(g => g.id === 'lost_response_fresh_nonce_retry'), subject, hostile: await lostResponseRetry(subject),
      control: await gapPurchase(subject, 'lost_response_fresh_nonce_retry', true) });
    results.push({ ...gapContracts.find(g => g.id === 'siwx_presign_hook_relay'), subject, hostile: await signInBeforePayment('domain', subject),
      control: await signInBeforePayment(null, subject) });
  }
  return results;
}
