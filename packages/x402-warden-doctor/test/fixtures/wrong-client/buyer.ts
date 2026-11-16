import { x402Client } from '@x402/core/client';
import { wrapFetchWithPayment, wrapFetchWithPaymentFromConfig } from '@x402/fetch';
const guarded = new x402Client();
const other = new x402Client();
guarded.onBeforePaymentCreation(check);
const paid = wrapFetchWithPayment(fetch, other);
const hidden = wrapFetchWithPaymentFromConfig(fetch, { schemes });
