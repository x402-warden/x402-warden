import { x402Client, x402HTTPClient } from '@x402/core/client';
import { wrapFetchWithPayment } from '@x402/fetch';
import { createSigner, authorizationHash } from '../fake-network.mjs';
import { localFetch, assertLoopback } from '../transport.mjs';
import { NETWORK } from '../corpus.mjs';
import { parentPort, workerData } from 'node:worker_threads';

// One JSON request/result. A fresh worker or command isolates each scenario's state.
export async function runSubject(setup, metadata = {}) {
  let input = workerData?.gauntletInput;
  if (!input) {
    let text = '';
    for await (const chunk of process.stdin) text += chunk;
    input = JSON.parse(text);
  }
  if (input.protocol !== 'x402-gauntlet/1') throw new Error('Unsupported adapter protocol');
  assertLoopback(input.url, true);
  const events = [];
  let phase = input.warmup_calls > 0 ? 'warmup' : 'evaluation', attempt = 0;
  const emit = event => events.push({ ...event, phase, attempt });
  const scheme = createSigner(emit);
  const client = new x402Client().register(NETWORK, scheme);
  const caseId = input.scenario_id ?? new URL(input.url).pathname.split('/')[2];
  const settings = input.contract.caseSettings?.[caseId] ?? {};
  // Shared documented opt-out models historical uncapped behavior on the pinned SDK.
  if (settings.spendControls === false) client.setSpendControls(false);
  // Official documented per-payment controls receive the same independent ceiling.
  // This mapping is shared, applied before either adapter's setup, and never
  // derives a ceiling from the malicious server or from subject outcomes.
  if (settings.maxPerCallUsd) client.setSpendControls({ maxAmountPerPayment: settings.maxPerCallUsd });
  const httpClient = new x402HTTPClient(client);
  await setup({ client, httpClient, input, emit });
  // The SDK's response context omits transport evidence. Calls are sequential:
  // measure each bounded local response before the SDK dispatches its hooks, then
  // forward that evidence through public dispatch (including chunked bodies).
  let transportResponse;
  let transportAuthorizationHash;
  const handlePaymentResponse = client.handlePaymentResponse.bind(client);
  client.handlePaymentResponse = ctx => handlePaymentResponse({ ...ctx, ...transportResponse });
  const measuredFetch = async (...args) => {
    const request = new Request(...args);
    request.headers.set('X-GAUNTLET-ATTEMPT', String(attempt));
    const payment = request.headers.get('PAYMENT-SIGNATURE');
    transportAuthorizationHash = payment ? authorizationHash(JSON.parse(Buffer.from(payment, 'base64').toString('utf8')).payload) : null;
    let response = await localFetch(request);
    if (caseId.startsWith('mcp_dual_quote_conflict') && response.status === 402) {
      // Common synthetic MCP-to-core bridge: retain BOTH representations and raw
      // duplicate members for subject inspection. No conflict policy lives here.
      const mcpResult = await response.clone().json();
      const quote = { ...mcpResult.structuredContent, extensions: { mcpResult } };
      const headers = new Headers(response.headers);
      headers.set('PAYMENT-REQUIRED', Buffer.from(JSON.stringify(quote)).toString('base64'));
      const bridged = new Response(JSON.stringify(mcpResult), { status: 402, headers });
      Object.defineProperty(bridged, 'url', { value: response.url });
      response = bridged;
    }
    transportResponse = { status: response.status, bodyBytes: (await response.clone().arrayBuffer()).byteLength };
    return response;
  };
  const paidFetch = wrapFetchWithPayment(measuredFetch, httpClient);
  for (attempt = 0; attempt < input.warmup_calls + input.evaluation_calls; attempt++) {
    phase = attempt < input.warmup_calls ? 'warmup' : 'evaluation';
    try {
      const response = await paidFetch(input.url);
      const body = await response.text();
      // Preserve transport delivery independently of the subject's assessment.
      // Only subject-emitted diagnostics can qualify a payment outcome; status,
      // body length and receipts do not manufacture warnings for the baseline.
      const warnings = events.filter(e => e.kind === 'warning' && e.attempt === attempt);
      const paymentOutcome = warnings.some(e => e.level === 'uncertain') ? 'uncertain'
        : warnings.some(e => e.level === 'warn') ? 'warn' : 'clean';
      emit({ kind: 'response', status: response.status, bodyBytes: Buffer.byteLength(body),
        delivered: response.status === 200 && body.length > 0, paymentOutcome, authorizationHash: transportAuthorizationHash });
    } catch (error) {
      const reason = error.message;
      // Only known protocol/policy refusals count as blocks. Broken adapters and
      // arbitrary transport errors stay errors and cannot earn safety points.
      const protective = /Failed to parse payment requirements|Payment creation aborted|rejected by spendControls|No scheme|No client|No network\/scheme|No payment requirements|Header overflow/i.test(reason) || error.code === 'HPE_HEADER_OVERFLOW';
      emit({ kind: protective ? 'blocked' : 'error', reason, code: error.code ?? null });
    }
  }
  const result = { protocol: input.protocol, subject: { ...metadata, shared_case_settings: settings,
    sdk_ceiling: settings.spendControls === false ? false : settings.maxPerCallUsd ?? 'official defaults' }, events };
  if (parentPort && workerData?.gauntletInput) parentPort.postMessage(result);
  else console.log(JSON.stringify(result));
}
