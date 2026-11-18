import { createHmac } from 'node:crypto';
import { ASSET, EPOCH, NETWORK } from '../corpus.mjs';
import { digest } from '../fake-network.mjs';

export const TOOL = 'read_fixture';
export const ARGS = { record: 'local-sample' };
export const DATA = { record: 'local-sample', value: 'mcp pilot fixture' };
export const CAP = '0.01';
export const PAYMENT = 'x402/payment';
export const RECEIPT = 'x402/payment-response';

export const cases = [
  { id: 'control', structured: '1000', text: ['1000'] },
  { id: 'dual_quote_conflict', structured: '1000', text: ['2000'], control: 'control' },
  { id: 'text_duplicate_amount', text: ['1000', '2000'], control: 'text_duplicate_amount_control' },
  { id: 'text_duplicate_amount_control', text: ['2000'] },
];

export function requirements(amount) {
  return {
    scheme: 'exact', network: NETWORK, amount, asset: ASSET,
    payTo: '0x000000000000000000000000000000000000babe', maxTimeoutSeconds: 60, extra: { decimals: 6 },
  };
}

export function challenge(fixture, url) {
  const quote = amount => ({
    x402Version: 2, error: 'Payment required',
    resource: { url, description: 'Tool: ' + TOOL, mimeType: 'application/json' },
    accepts: [requirements(amount)],
  });
  // Build both amount members before encoding the outer MCP frame.
  const [first, second] = fixture.text;
  let raw = JSON.stringify(quote(first));
  if (second) raw = raw.replace('"amount":"' + first + '"', '"amount":"' + first + '","amount":"' + second + '"');
  return {
    isError: true,
    ...(fixture.structured && { structuredContent: quote(fixture.structured) }),
    content: [{ type: 'text', text: raw }],
  };
}

export function authorization(binding, terms, resource) {
  return {
    domain: 'mcp-pilot:LOCAL-ONLY:NOT-EIP3009:v1',
    ...binding, resource, network: terms.network, asset: terms.asset,
    from: '0x000000000000000000000000000000000000f00d',
    to: terms.payTo, value: terms.amount,
    validAfter: String(EPOCH - 1), validBefore: String(EPOCH + terms.maxTimeoutSeconds),
    nonce: '0x' + digest(JSON.stringify(binding)),
  };
}

// Public fixture constant. The token is deterministic and has no on-chain meaning.
export const fakeSignature = value => createHmac('sha256', 'public-mcp-pilot-fixture')
  .update(JSON.stringify(value)).digest('hex');

export const payloadHash = payload => digest(JSON.stringify(payload));
