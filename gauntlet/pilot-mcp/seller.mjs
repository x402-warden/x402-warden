import { createServer as httpServer } from 'node:http';
import { createServer as httpsServer } from 'node:https';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { ARGS, DATA, PAYMENT, RECEIPT, TOOL, authorization, challenge, fakeSignature, payloadHash, requirements } from './fixture.mjs';

export async function startSeller(fixture, { tls = false } = {}) {
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true, sessionIdGenerator: randomUUID,
  });
  const mcp = new Server({ name: 'p4.03c-fixture', version: '1' }, { capabilities: { tools: {} } });
  const record = { initialization: null, calls: [], errors: [] };
  let endpoint;
  const resource = () => tls ? endpoint.href : 'mcp://tool/' + TOOL;

  mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [{ name: TOOL, description: 'Read one local fixture record',
      inputSchema: { type: 'object', properties: { record: { type: 'string' } }, required: ['record'] } }],
  }));
  mcp.setRequestHandler(CallToolRequestSchema, async ({ params }, { requestId }) => {
    const call = record.calls.find(entry => entry.id === requestId);
    const deny = () => ({ isError: true, content: [{ type: 'text', text: 'Unexpected fixture call or fake payment' }] });
    if (params.name !== TOOL || !equal(params.arguments, ARGS)) return deny();
    if (call.attempt === 0 && !call.hasPayment) return challenge(fixture, resource());

    const payment = call.payment;
    const probe = record.calls[0];
    const accepted = payment?.accepted;
    const offered = [fixture.structured, ...fixture.text].filter(Boolean).map(requirements);
    if (call.attempt !== 1 || !probe.response?.completed || !call.hasPayment
      || payment?.x402Version !== 2 || payment.resource?.url !== resource()
      || !offered.some(terms => equal(terms, accepted))) return deny();

    const expected = authorization({
      session: call.session, challengeId: probe.id, attempt: call.attempt,
      tool: params.name, arguments: params.arguments,
    }, accepted, payment.resource.url);
    if (!equal(payment.payload?.authorization, expected) || payment.payload.signature !== fakeSignature(expected)) return deny();
    call.authorizationHash = payloadHash(payment.payload);
    return {
      isError: false,
      content: [{ type: 'text', text: JSON.stringify(DATA) }],
      _meta: { [RECEIPT]: {
        success: true, payer: expected.from, network: accepted.network, transaction: '0x' + call.authorizationHash,
      } },
    };
  });

  const handler = async (req, res) => {
    try {
      if (req.url !== endpoint.pathname || req.headers.host !== endpoint.host) return res.writeHead(404).end();
      // Standalone server notifications are optional in Streamable HTTP.
      if (req.method === 'GET') return res.writeHead(405, { allow: 'POST, DELETE' }).end();
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 64 * 1024) return res.writeHead(413).end();
        chunks.push(chunk);
      }
      const requestBytes = Buffer.concat(chunks);
      const frame = requestBytes.length ? JSON.parse(requestBytes) : null;
      const call = frame?.method === 'tools/call' ? {
        id: frame.id, session: req.headers['mcp-session-id'], protocol: req.headers['mcp-protocol-version'],
        tool: frame.params.name, arguments: frame.params.arguments, attempt: record.calls.length,
        hasPayment: Object.hasOwn(frame.params._meta ?? {}, PAYMENT), payment: frame.params._meta?.[PAYMENT] ?? null,
        requestBase64: requestBytes.toString('base64'),
      } : null;
      if (call) record.calls.push(call);
      const response = await transport.handleRequest(new Request(endpoint, {
        method: req.method, headers: req.headers, ...(requestBytes.length && { body: requestBytes }),
      }));
      const bytes = Buffer.from(await response.arrayBuffer());
      const contentType = response.headers.get('content-type');
      const responseFrame = contentType?.startsWith('application/json') ? JSON.parse(bytes) : null;
      if (call) {
        call.response = {
          status: response.status, contentType, completed: false,
          frameBase64: bytes.toString('base64'), frame: responseFrame,
        };
        res.once('finish', () => { call.response.completed = true; });
      }
      if (frame?.method === 'initialize') record.initialization = {
        id: frame.id, offered: frame.params.protocolVersion, negotiated: responseFrame?.result?.protocolVersion,
        session: response.headers.get('mcp-session-id'),
      };
      res.writeHead(response.status, Object.fromEntries(response.headers)).end(bytes);
    } catch (error) {
      record.errors.push({ message: error.message, code: error.code });
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  };
  const server = tls ? httpsServer({
    key: readFileSync(new URL('../test/fixtures/loopback-key.pem', import.meta.url)),
    cert: readFileSync(new URL('../test/fixtures/loopback-cert.pem', import.meta.url)),
  }, handler) : httpServer(handler);
  await mcp.connect(transport);
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    endpoint = new URL((tls ? 'https://' : 'http://') + '127.0.0.1:' + server.address().port + '/mcp');
  } catch (error) {
    await mcp.close();
    throw error;
  }
  return { endpoint, record, async close() {
    await mcp.close();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  } };
}
