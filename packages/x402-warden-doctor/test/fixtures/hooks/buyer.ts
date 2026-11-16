import { x402Client } from '@x402/core/client';
import { wrapFetchWithPayment as wrapPaid } from '@x402/fetch';
const client = new x402Client({ spendControls: {
  maxAmountPerPayment: '0.10', allowedAssets: true, maxCumulativeSpend: '5',
  expectedPrice: '0.01', allowedPayees: ['merchant']
} });
client.onBeforePaymentCreation(check);
client.onPaymentResponse(accounting);
const paid = wrapPaid(fetch, client);
for (const url of urls) { await paid(url); }
