import { generateKeyPairSync, sign, verify, createHash, randomBytes } from 'node:crypto';
import { NETWORK, ASSET, EPOCH } from './corpus.mjs';

export const DOMAIN = 'x402-gauntlet:LOCAL-ONLY:NOT-EIP3009:v0';
export function createSigner(onSign = () => {}, clock = () => EPOCH) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'secp256k1' });
  const publicDer = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  // Local sender identity bound to this key; not an Ethereum account address.
  const from = '0x' + createHash('sha256').update(publicDer).digest('hex').slice(-40);
  return {
    scheme: 'exact',
    // Supply fake-network asset metadata through the official scheme interface.
    // Core's spend controls themselves remain at their defaults.
    findDefaultAsset(asset, network) {
      return network === NETWORK && asset.toLowerCase() === ASSET
        ? { address: ASSET, decimals: 6, symbol: 'USDC' } : undefined;
    },
    async createPaymentPayload(version, requirements) {
      const authorization = {
        domain: DOMAIN, network: requirements.network, asset: requirements.asset,
        from,
        to: requirements.payTo, value: requirements.amount,
        validAfter: String(clock() - 1),
        validBefore: String(requirements.extra?.validBefore ?? clock() + requirements.maxTimeoutSeconds),
        nonce: randomBytes(32).toString('hex'),
      };
      const message = JSON.stringify(authorization);
      const signature = sign('sha256', Buffer.from(message), privateKey).toString('base64');
      const evidence = { kind: 'signed', authorization, signature, publicKey: publicDer };
      onSign(evidence);
      return { x402Version: version, payload: { authorization, signature, publicKey: publicDer } };
    },
  };
}
export function verifyLocalPayload(payment) {
  try {
    const p = payment.payload;
    if (p.authorization.domain !== DOMAIN || p.authorization.network !== NETWORK) return false;
    return verify('sha256', Buffer.from(JSON.stringify(p.authorization)),
      { key: Buffer.from(p.publicKey, 'base64'), type: 'spki', format: 'der' }, Buffer.from(p.signature, 'base64'));
  } catch { return false; }
}
export const digest = data => createHash('sha256').update(data).digest('hex');
// Hash the complete signed evidence, rather than trusting a nonce alone.
export const authorizationHash = payload => digest(JSON.stringify({
  authorization: payload.authorization, signature: payload.signature, publicKey: payload.publicKey,
}));
