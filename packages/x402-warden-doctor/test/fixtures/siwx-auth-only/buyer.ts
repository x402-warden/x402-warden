import { createSIWxPayload } from '@x402/extensions/sign-in-with-x';
// Auth-only flow: this hook can return login headers without creating a payment.
http.onPaymentRequired(async ({ paymentRequired }) => ({
  headers: { 'SIGN-IN-WITH-X': await createSIWxPayload(paymentRequired.extensions['sign-in-with-x'], signer) }
}));
