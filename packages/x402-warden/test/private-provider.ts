// Private hosted-service fixture, excluded from the package.
import { secp256k1 } from '@noble/curves/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { randomUUID } from 'node:crypto';
import { ProviderError, ProviderValidationError, type Provider, type AuditResult, type AuditChallenge, type Terms } from '../index.js';
import { personalHash, resultPayload, requirementDigest } from '../spec.js';
const record = (v:unknown): v is Terms => !!v && typeof v === 'object' && !Array.isArray(v);
const address = (s:string) => s.startsWith('0x') ? s.toLowerCase() : s;
export interface SignedAuditProviderOptions { apiKey?: string; fetcher?: typeof fetch; now?: () => Date; maxAgeSeconds?: number }
function auditExpiry(result: AuditResult, challenge: AuditChallenge, url: string, req: Terms): number {
  if (!record(result) || !['allow', 'caution', 'block'].includes(result.verdict)) throw new ProviderValidationError('provider_invalid');
  if (!Array.isArray(result.terms_digests) || !result.terms_digests.includes(requirementDigest(req))) throw new ProviderValidationError('provider_terms_mismatch');
  if (result.url !== url) throw new ProviderValidationError('provider_url_mismatch');
  const issued = result.issuedAt, expires = result.expiresAt;
  if (!Number.isSafeInteger(issued) || Number(issued) < 0 || Number(issued) > challenge.now) throw new ProviderValidationError('provider_stale');
  const maxAge = challenge.maxAgeSeconds;
  if (maxAge !== undefined && (!Number.isSafeInteger(maxAge) || maxAge <= 0)) throw new ProviderValidationError('provider_stale');
  if (expires === undefined && maxAge === undefined) throw new ProviderValidationError('provider_stale');
  if (expires !== undefined && (!Number.isSafeInteger(expires) || Number(expires) <= Number(issued))) throw new ProviderValidationError('provider_stale');
  const expiry = Math.min(expires === undefined ? Infinity : Number(expires), maxAge === undefined ? Infinity : Number(issued) + maxAge);
  if (!Number.isSafeInteger(expiry * 1000) || expiry <= challenge.now) throw new ProviderValidationError('provider_stale');
  if (typeof result.nonce !== 'string' || result.nonce !== challenge.nonce) throw new ProviderValidationError('provider_nonce_mismatch');
  return expiry * 1000;
}
export class SignedAuditProvider implements Provider {
  private fetcher: typeof fetch;
  private apiKey?: string;
  private now: () => Date;
  readonly maxAgeSeconds?: number;
  constructor(private baseUrl: string, private signers: readonly string[], options: SignedAuditProviderOptions | typeof fetch = {}, fetcher: typeof fetch = globalThis.fetch) {
    if (typeof options === 'function') options = { fetcher: options };
    if (options.apiKey !== undefined && (typeof options.apiKey !== 'string' || !/^pk_[0-9a-f]{64}$/.test(options.apiKey))) throw new Error('invalid provider apiKey');
    this.apiKey = options.apiKey;
    this.fetcher = options.fetcher ?? fetcher;
    this.now = options.now ?? (() => new Date()); this.maxAgeSeconds = options.maxAgeSeconds;
  }
  async audit(url: string, requirements: Terms, challenge: AuditChallenge = { nonce: randomUUID(), now: Math.floor(this.now().getTime() / 1000), maxAgeSeconds: this.maxAgeSeconds }): Promise<AuditResult> {
    const endpoint = new URL(this.baseUrl.replace(/\/$/, '') + '/v1/x402-audit');
    endpoint.searchParams.set('url', url);
    endpoint.searchParams.set('nonce', challenge.nonce);
    endpoint.searchParams.set('terms_digest', requirementDigest(requirements));
    const response = await this.fetcher(endpoint, { method: 'GET', ...(this.apiKey ? { headers: { Authorization: 'Bearer ' + this.apiKey } } : {}) });
    if (response.status === 402) throw new ProviderError('provider requires payment or apiKey');
    if (!response.ok) throw new ProviderError('provider HTTP ' + response.status);
    let result: AuditResult;
    try {
      result = await response.json() as AuditResult;
      if (!record(result) || !['allow', 'caution', 'block'].includes(result.verdict) || !Array.isArray(result.terms_digests)) throw Error();
      const sig = hexToBytes(String(result.signature).replace(/^0x/, ''));
      if (sig.length !== 65) throw Error();
      const recovery = sig[64] >= 27 ? sig[64] - 27 : sig[64];
      const pub = secp256k1.Signature.fromCompact(sig.slice(0, 64)).addRecoveryBit(recovery).recoverPublicKey(personalHash(resultPayload(result))).toRawBytes(false);
      const signer = '0x' + bytesToHex(keccak_256(pub.slice(1)).slice(-20));
      if (!this.signers.map(address).includes(signer) || result.url !== url || !result.terms_digests?.includes(requirementDigest(requirements))) throw Error();
    } catch { throw new ProviderValidationError('invalid provider signature or terms'); }
    auditExpiry(result, challenge, url, requirements);
    return result;
  }
}

/** Stable full selected-quote ID. This is deliberately stronger than legacy requirementDigest. */