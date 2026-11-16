// Guard-independent control for the compat harness's intermittent fetch deadline.
// All traffic is loopback; the fake scheme creates no real authorization.
import http from 'node:http';
import { once } from 'node:events';

const reports = [];
for (const tag of ['223', '228', '230']) {
  const core = await import(`../../x402-warden-compat/node_modules/core${tag}/dist/esm/client/index.mjs`);
  const sdk = await import(`../../x402-warden-compat/node_modules/fetch${tag}/dist/esm/index.mjs`);
  for (let attempt = 0; attempt < 4; attempt++) {
    const row = { tag, attempt, signingCalls: 0, paidRequests: 0 };
    const network = 'eip155:31337', asset = '0x' + '11'.repeat(20);
    const requirements = { scheme: 'exact', network, asset, amount: '100000', payTo: '0x' + '22'.repeat(20), maxTimeoutSeconds: 60 };
    const client = core.x402Client.fromConfig({ schemes: [{ network, client: { scheme: 'exact',
      async createPaymentPayload() { row.signingCalls++; return { x402Version: 2, payload: { localFakeOnly: true } }; },
    } }], spendControls: false });
    const server = http.createServer((req, res) => {
      if (req.headers['payment-signature']) { row.paidRequests++; return; }
      const challenge = { x402Version: 2, resource: { url: `http://127.0.0.1:${server.address().port}/paid` }, accepts: [requirements], extensions: {} };
      res.writeHead(402, { 'PAYMENT-REQUIRED': Buffer.from(JSON.stringify(challenge)).toString('base64') });
      res.end(JSON.stringify(challenge));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const controller = new AbortController();
    const abort = setTimeout(() => controller.abort(Error('control abort')), 250);
    let deadline;
    const start = performance.now();
    try {
      const fetch = sdk.wrapFetchWithPayment(globalThis.fetch, client);
      row.result = await Promise.race([
        fetch(`http://127.0.0.1:${server.address().port}/paid`, { signal: controller.signal }).then(() => 'unexpected-response', e => e.message),
        new Promise(resolve => { deadline = setTimeout(() => resolve('hard-deadline-without-guard'), 1500); }),
      ]);
      row.signalAborted = controller.signal.aborted;
      row.elapsedMs = Math.round(performance.now() - start);
    } finally {
      clearTimeout(abort); clearTimeout(deadline);
      const closed = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      await closed;
    }
    reports.push(row);
  }
}
console.log(JSON.stringify({ node: process.version, guardInstalled: false, reports }, null, 2));
