import { x402Client } from '@x402/core/client';
import { wrapFetchWithPayment } from '@x402/fetch';
import { createSIWxPayload } from '@x402/extensions/sign-in-with-x';
const client = new x402Client({ spendControls: false, allowedAssets: true });
const paidFetch = wrapFetchWithPayment(fetch, client);
while (true) {
  await paidFetch('https://merchant.example/data');
}
await createSIWxPayload(challenge, signer);
