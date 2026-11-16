import { demo, load, guard, captureRequestUrl } from './runtime.mjs';
const { x402Client, x402HTTPClient, wrapFetchWithPayment } = await load('@x402/fetch');

await demo(async ({ scheme, network, policy, store }) => {
  const client = new x402Client().register(network, scheme);
  const http = new x402HTTPClient(client);
  const observedUrls = captureRequestUrl(http);
  guard(client, policy, { store, observedUrls });
  const paidFetch = wrapFetchWithPayment(fetch, http);
  return url => paidFetch(url);
});
