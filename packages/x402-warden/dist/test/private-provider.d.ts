import { type Provider, type AuditResult, type AuditChallenge, type Terms } from '../index.js';
export interface SignedAuditProviderOptions {
    apiKey?: string;
    fetcher?: typeof fetch;
    now?: () => Date;
    maxAgeSeconds?: number;
}
export declare class SignedAuditProvider implements Provider {
    private baseUrl;
    private signers;
    private fetcher;
    private apiKey?;
    private now;
    readonly maxAgeSeconds?: number;
    constructor(baseUrl: string, signers: readonly string[], options?: SignedAuditProviderOptions | typeof fetch, fetcher?: typeof fetch);
    audit(url: string, requirements: Terms, challenge?: AuditChallenge): Promise<AuditResult>;
}
/** Stable full selected-quote ID. This is deliberately stronger than legacy requirementDigest. */ 
