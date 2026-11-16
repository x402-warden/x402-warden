import { x402Client } from '@x402/core/client';
import { wrapFetchWithPayment } from '@x402/fetch';
import { guard } from 'x402-warden';
import { createSIWxPayload } from '@x402/extensions/sign-in-with-x';
const client = new x402Client();
const policy = {
  maxPerCallUsd: '0.10', maxDailyUsd: '5', maxPriceDriftPercent: 5,
  payToPins: { 'https://merchant.example': '0x1234567890123456789012345678901234567890' }
};
guard(client, policy);
const sameClient = client;
const paidFetch = wrapFetchWithPayment(fetch, sameClient);
for (let attempt = 0; attempt < 3; attempt++) {
  await paidFetch('https://merchant.example/data');
}
await createSIWxPayload(challenge, signer, response.url);
const privateKey = process.env.PRIVATE_KEY;
// spendControls: false; createSIWxPayload(challenge, signer);
const prose = 'spendControls: false, allowedAssets: true';
