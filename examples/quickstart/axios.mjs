import { demo, load, guard, captureRequestUrl } from './runtime.mjs';
const { x402Client, x402HTTPClient, wrapAxiosWithPayment } = await load('@x402/axios');
const { default: axios } = await load('axios');

await demo(async ({ scheme, network, policy, store }) => {
  const client = new x402Client().register(network, scheme);
  const http = new x402HTTPClient(client);
  const observedUrls = captureRequestUrl(http);
  guard(client, policy, { store, observedUrls });
  const paidAxios = wrapAxiosWithPayment(axios.create({ proxy: false }), http);
  return url => paidAxios.get(url);
});
