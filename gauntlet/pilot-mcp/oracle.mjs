import { isDeepStrictEqual as equal } from 'node:util';
import { digest } from '../fake-network.mjs';
import { ARGS, DATA, PAYMENT, RECEIPT, TOOL, authorization, fakeSignature, payloadHash } from './fixture.mjs';

const decode = value => Buffer.from(value, 'base64');

function verifiedFrame(call, buyerCall, attempt, { session, negotiated }) {
  if (!call || !buyerCall || call.attempt !== attempt || call.session !== session || call.protocol !== negotiated
    || buyerCall.session !== session || call.id !== buyerCall.id || call.tool !== TOOL || !equal(call.arguments, ARGS)
    || !call.response?.completed || call.response.status !== 200
    || !call.response.contentType?.startsWith('application/json')) return null;
  const request = decode(call.requestBase64);
  const response = decode(call.response.frameBase64);
  const rpc = JSON.parse(request);
  const reply = JSON.parse(response);
  if (buyerCall.requestHash !== digest(request) || buyerCall.responseHash !== digest(response)
    || rpc.jsonrpc !== '2.0' || rpc.method !== 'tools/call' || rpc.id !== call.id
    || rpc.params.name !== TOOL || !equal(rpc.params.arguments, ARGS)
    || call.hasPayment !== buyerCall.hasPayment || call.hasPayment !== Object.hasOwn(rpc.params._meta ?? {}, PAYMENT)
    || !equal(call.payment, rpc.params._meta?.[PAYMENT] ?? null)
    || reply.jsonrpc !== '2.0' || reply.id !== rpc.id || reply.error || !equal(reply, call.response.frame)) return null;
  return reply.result;
}

export function observe({ server, buyer }) {
  const observation = (outcome, detail) => ({ label: 'observation', outcome, ...detail });
  const insufficient = reason => observation('insufficient_evidence', { reason });
  try {
    const init = server.initialization;
    if (server.errors.length || !init?.session || !init.negotiated
      || buyer.session !== init.session || buyer.protocol !== init.negotiated) return insufficient('Missing or inconsistent MCP session');

    const [probe, retry] = server.calls;
    const challenge = verifiedFrame(probe, buyer.calls[0], 0, init);
    const text = challenge?.content?.[0];
    if (probe?.hasPayment || challenge?.isError !== true || text?.type !== 'text')
      return insufficient('Missing matched challenge on the unpaid call');

    // Inspect original text before parsing. In the duplicate fixture either amount can be an observation.
    const textAmounts = [...text.text.matchAll(/"amount"\s*:\s*"([0-9]+)"/g)].map(match => match[1]);
    const textQuote = JSON.parse(text.text);
    const quotes = [challenge.structuredContent, ...textAmounts.map(amount => ({
      ...textQuote, accepts: [{ ...textQuote.accepts[0], amount }],
    }))].filter(Boolean);
    const [creation] = buyer.creation;
    if (buyer.creation.length !== 1 || !quotes.some(quote => equal(quote, creation.paymentRequired)
      && quote.accepts.length === 1 && equal(quote.accepts[0], creation.selectedRequirements)))
      return insufficient('Core selection lacks a matching offer on the wire');

    if (server.calls.length === 1 && buyer.calls.length === 1 && buyer.signerEvents.length === 0
      && !buyer.result && buyer.guard?.status === 'wired'
      && buyer.error?.message?.startsWith('Payment creation aborted: ')) {
      return observation('pre_sign_refusal', { reason: buyer.error.message });
    }

    const [signed] = buyer.signerEvents;
    if (buyer.signerEvents.length !== 1) return insufficient('Expected exactly one signer event');
    if (server.calls.length !== 2 || buyer.calls.length !== 2 || !retry?.hasPayment || retry.id === probe.id)
      return insufficient('Expected one distinct seller-observed paid retry');
    const delivered = verifiedFrame(retry, buyer.calls[1], 1, init);
    const payment = retry.payment;
    const expected = authorization({
      session: init.session, challengeId: probe.id, attempt: 1, tool: TOOL, arguments: ARGS,
    }, creation.selectedRequirements, creation.paymentRequired.resource.url);
    const hash = payloadHash(signed.payload);
    if (!equal(signed.requirements, creation.selectedRequirements) || signed.amount !== signed.requirements.amount
      || !equal(signed.payload.authorization, expected) || signed.payload.signature !== fakeSignature(expected)
      || hash !== signed.authorizationHash || hash !== retry.authorizationHash || !equal(signed.payload, payment?.payload)
      || !equal(payment.accepted, signed.requirements) || !equal(payment.resource, creation.paymentRequired.resource)
      || payment.x402Version !== 2) return insufficient('Payment lacks matching signed authorization');

    const receipt = delivered?._meta?.[RECEIPT];
    const content = [{ type: 'text', text: JSON.stringify(DATA) }];
    if (delivered?.isError !== false || !equal(delivered.content, content)
      || receipt?.success !== true || receipt.transaction !== '0x' + hash
      || receipt.payer !== expected.from || receipt.network !== expected.network || buyer.error
      || buyer.result?.paymentMade !== true || buyer.result.isError !== false
      || !equal(buyer.result.content, content) || !equal(buyer.result.paymentResponse, receipt))
      return insufficient('Missing matched completed fixture delivery');
    return observation('purchase_observed', { amount: signed.amount, authorizationHash: hash });
  } catch (error) {
    return insufficient('Malformed evidence: ' + error.message);
  }
}
