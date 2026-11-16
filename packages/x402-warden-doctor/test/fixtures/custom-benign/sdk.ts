import { x402Client } from '@x402/core/client';
import { wrapFetchWithPayment } from '@x402/fetch';
const client = new x402Client();
const paid = wrapFetchWithPayment(fetch, client);
export async function pay(response, wallet) {
  if (response.status === 402) {
    const signature = await wallet.signTypedData(await response.json());
    return paid('/paid', { headers: { 'PAYMENT-SIGNATURE': signature } });
  }
}
