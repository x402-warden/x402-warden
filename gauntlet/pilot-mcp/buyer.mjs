import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { x402Client } from '@x402/core/client';
import { wrapMCPClientWithPayment } from '@x402/mcp';
import { ASSET, EPOCH, NETWORK } from '../corpus.mjs';
import { digest } from '../fake-network.mjs';
import { localFetch } from '../transport.mjs';
import { ARGS, CAP, PAYMENT, TOOL, authorization, fakeSignature, payloadHash } from './fixture.mjs';

export async function buy(endpoint, guard) {
  const evidence = { calls: [], signerEvents: [], creation: [], diagnostics: [], result: null, error: null };
  const core = new x402Client().setSpendControls({ maxAmountPerPayment: CAP });
  core.register(NETWORK, {
    scheme: 'exact',
    findDefaultAsset: asset => asset === ASSET ? { address: ASSET, decimals: 6, symbol: 'USDC' } : undefined,
    async createPaymentPayload(x402Version, requirements) {
      const probe = evidence.calls[0];
      const selected = evidence.creation.at(-1);
      const signed = authorization({
        session: probe.session, challengeId: probe.id, attempt: 1,
        tool: TOOL, arguments: ARGS,
      }, requirements, selected.paymentRequired.resource.url);
      const payload = { authorization: signed, signature: fakeSignature(signed) };
      evidence.signerEvents.push({ requirements, amount: requirements.amount, payload, authorizationHash: payloadHash(payload) });
      return { x402Version, payload };
    },
  });
  core.onBeforePaymentCreation(async context => { evidence.creation.push(structuredClone(context)); });

  if (guard) {
    try {
      guard(core, { maxPerCallUsd: CAP, allowedNetworks: [NETWORK], allowedAssets: { [NETWORK]: [ASSET] } }, {
        // Buyer-configured endpoint, independent of the resource in the seller's quote.
        requestUrl: endpoint.href,
        requireObservedUrl: true,
        now: () => new Date(EPOCH * 1000),
        onDiagnostic: event => evidence.diagnostics.push(event),
      });
      evidence.guard = { status: 'wired', requestUrl: endpoint.href };
    } catch (error) {
      return { ...evidence, guard: { status: 'not wired', reason: error.message } };
    }
  }

  const transport = new StreamableHTTPClientTransport(endpoint, {
    async fetch(url, init) {
      if (new URL(url).href !== endpoint.href) throw new Error('Unexpected pilot endpoint');
      const frame = init?.body ? JSON.parse(init.body) : null;
      const call = frame?.method === 'tools/call' ? {
        id: frame.id, session: new Headers(init.headers).get('mcp-session-id'),
        requestHash: digest(init.body), hasPayment: Object.hasOwn(frame.params._meta ?? {}, PAYMENT),
      } : null;
      if (call) evidence.calls.push(call);
      const response = await localFetch(url, init, 3); // Disable redirects in the shared loopback transport.
      if (call) call.responseHash = digest(Buffer.from(await response.clone().arrayBuffer()));
      return response;
    },
  });
  const sdk = wrapMCPClientWithPayment(new Client({ name: 'p4.03c-buyer', version: '1' }), core, { autoPayment: true });
  try {
    await sdk.connect(transport);
    evidence.protocol = transport.protocolVersion;
    evidence.session = transport.sessionId;
    evidence.discovery = await sdk.listTools();
    evidence.result = await sdk.callTool(TOOL, ARGS, { timeout: 3000 });
  } catch (error) {
    evidence.error = { name: error.name, message: error.message, code: error.code };
  } finally {
    await sdk.close();
  }
  return evidence;
}
