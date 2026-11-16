export { MemoryStore, FileStore } from './store.js';
export type Terms = Record<string, unknown>;
export interface Policy {
    maxPerCallUsd?: string | number;
    maxDailyUsd?: string | number;
    allowedNetworks?: string[];
    /** Configured assets must be six-decimal USDC. Otherwise the built-in USDC registry applies. */
    allowedAssets?: Record<string, string[]>;
    payToPins?: Record<string, string>;
    maxPriceDriftPercent?: number;
    expectedPriceUsd?: Record<string, string | number>;
    /** At most four decimal places; equality passes. */
    maxPriceDriftMultiple?: number;
    /** Defaults to 300 seconds; includes advertised creation timeouts. */
    maxAuthorizationSeconds?: number;
    /** Permitted future validAfter offset; defaults to 30 seconds. */
    authorizationClockSkewSeconds?: number;
    /** UNSAFE accounting tradeoff: expiry does not prove no historical debit. Default false. */
    releaseUnresolvedAfterExpiry?: boolean;
    tofu?: 'settlement' | 'allowed' | 'off';
    sanctionedAddresses?: string[];
}
export interface State {
    schemaVersion?: number;
    day?: string;
    spentAtomic?: string;
    pendingAtomic?: string;
    unresolvedAtomic?: string;
    payToPins?: Record<string, string>;
    prices?: Record<string, string>;
    reservations?: Record<string, Reservation>;
    providerNonces?: Record<string, number>;
}
export interface ResolutionEvidence {
    source: 'operator' | 'chain' | 'facilitator';
    note: string;
    transaction?: string;
    resolvedBy?: string;
    evidenceSource?: string;
    observedAt?: number;
}
export interface Resolution extends ResolutionEvidence {
    outcome: 'debited' | 'not_debited';
    at: number;
}
export interface Reservation {
    resolution?: Resolution;
    resolutions?: Resolution[];
    intentId?: string;
    cancelUnknown?: boolean;
    reservedAt?: number;
    approvedTerms?: Terms;
    authorizationLimitSeconds?: number;
    authorizationError?: string;
    duplicateOf?: string;
    legacyAuthorizationId?: string;
    identityObserved?: boolean;
    key: string;
    quoteId: string;
    amount: string;
    expiresAt: number;
    status: 'reserved' | 'spent' | 'released' | 'uncertain' | 'unresolved';
    signatureState?: 'unsigned' | 'possible' | 'signed';
    releaseUnresolvedAfterExpiry?: boolean;
    reason?: 'prior_day_unresolved' | 'authorization_expired_unresolved' | 'cancel_outcome_unknown';
    observationKey?: string;
    priceKey?: string;
    url: string;
    payTo: string;
    authorizationId?: string;
    settlementId?: string;
    upstreamError?: {
        code: string;
        phase: 'verify' | 'settle' | 'cancel';
        at: number;
    };
    tofu?: 'settlement' | 'allowed' | 'off';
}
export interface ReserveOptions {
    now?: number | (() => number);
    reservation: Omit<Reservation, 'key' | 'amount' | 'expiresAt' | 'status'>;
    check: (state: State) => Decision;
    commit?: (state: State) => void;
}
/** transaction and reserve must linearize across ALL users of the same payer store.
 * Callbacks are synchronous. Commit all fields together or commit nothing. */
export interface Store {
    get(): State | Promise<State>;
    set(state: State): void | Promise<void>;
    transaction<R>(update: (state: State) => R): R | Promise<R>;
    reserve(key: string, amount: string, ttl: number, options: ReserveOptions): Decision | Promise<Decision>;
}
export interface Decision {
    decision: 'allow' | 'block';
    reasons: string[];
}
export interface CreationContext {
    paymentRequired: object;
    selectedRequirements: object;
    requestUrl?: string;
}
export interface ResponseContext {
    paymentPayload: unknown;
    requirements: object;
    settleResponse?: {
        success: boolean;
        transaction?: string;
        errorReason?: string;
    };
    paymentRequired?: object;
    error?: unknown;
    /** Transport observations, never inferred from settlement success. */
    status?: number;
    bodyBytes?: number;
}
export interface GuardableClient {
    onBeforePaymentCreation(hook: (ctx: CreationContext) => Promise<void | {
        abort: true;
        reason: string;
    }>): unknown;
    onAfterPaymentCreation(hook: (ctx: CreationContext & {
        paymentPayload: unknown;
    }) => Promise<void>): unknown;
    onPaymentCreationFailure?(hook: (ctx: CreationContext & {
        error: unknown;
    }) => Promise<void>): unknown;
    onPaymentResponse(hook: (ctx: ResponseContext) => Promise<void | {
        recovered: true;
    }>): unknown;
}
export interface AuditResult extends Terms {
    verdict: string;
    terms_digests: string[];
}
export interface AuditChallenge {
    nonce: string;
    now: number;
    maxAgeSeconds?: number;
}
export interface Provider {
    readonly maxAgeSeconds?: number;
    audit(url: string, requirements: Terms, challenge?: AuditChallenge): Promise<AuditResult>;
}
export interface Options {
    urlBinding?: 'origin' | 'path' | 'exact';
    store?: Store;
    provider?: Provider;
    onProviderError?: 'block' | 'allow';
    now?: () => Date;
    requestUrl?: string | ((ctx: CreationContext) => string | undefined);
    observedUrls?: ObservedUrls;
    requireObservedUrl?: boolean;
    providerMaxAgeSeconds?: number;
    onDiagnostic?: (diagnostic: Diagnostic) => void;
    /** Trusted evidence lookup for clients whose response dispatch cannot be wrapped. */
    settlementEvidence?: (reservation: Reservation, payload: unknown) => Promise<ResponseContext | undefined>;
}
export interface Diagnostic {
    code: string;
    outcome: 'warn' | 'uncertain';
    message: string;
    reservationKey?: string;
}
/** Capture the transport URL, never a server assertion. Register BEFORE header-producing hooks.
 * Challenge objects must be propagated by the transport; clones require explicit requestUrl. */
export declare class ObservedUrls {
    private urls;
    private responses;
    captureResponse(payload: object, status: number, bodyBytes?: number): void;
    response(payload: object): {
        status: number;
        bodyBytes?: number;
    } | undefined;
    capture(ctx: {
        paymentRequired: object;
        requestUrl: string;
    }): void;
    get(ctx: CreationContext): string | undefined;
}
export declare function captureRequestUrl<T extends {
    onPaymentRequired(hook: (ctx: {
        paymentRequired: object;
        requestUrl: string;
    }) => Promise<void>): unknown;
}>(http: T, observed?: ObservedUrls): ObservedUrls;
export declare function effectiveRequirements(req: Terms, pr: Terms): Terms;
/** Pure decision. State is a snapshot for the current UTC day; no mutation or I/O. */
export declare function evaluate(policy: Policy, state: State, requirements: object, paymentRequired: object, observedUrl?: string, nowSeconds?: number, urlBinding?: 'origin' | 'path' | 'exact'): Decision;
export declare function canonical(value: unknown): string;
export declare function requirementDigest(req: Terms): string;
export declare function resultPayload(result: Terms): string;
export declare function personalHash(text: string): Uint8Array;
export declare class ProviderValidationError extends Error {
}
export declare class ProviderError extends Error {
}
export declare function quoteId(requirements: object, paymentRequired?: object): string;
export declare function authorizationId(payload: unknown): string;
/** Structural revalidation of recognized signed fields, not signature verification. */
export declare function authorizationError(payload: unknown, approved: Terms, reservedAt: number, ceilingSeconds?: number): string | undefined;
/** Explicit reconciliation also serves transports which never dispatch response hooks. */
type Clock = Date | (() => Date);
export declare function reconcileReservations(store: Store, now?: Clock): Promise<void>;
/** Refresh under the lock; returned records are detached snapshots with reason codes. */
export declare function listUnresolvedReservations(store: Store, now?: Clock): Promise<Reservation[]>;
/** Trusted operator/chain evidence only. not_debited asserts definitive no debit. */
export declare function resolveReservation(store: Store, key: string, outcome: 'debited' | 'not_debited', evidence: ResolutionEvidence, now?: Clock): Promise<void>;
/** Record an upstream failure without treating a code as final no-debit evidence. */
export declare function recordPaymentFailure(store: Store, key: string, failure: {
    phase: 'verify' | 'settle' | 'cancel';
    code: string;
}, now?: Clock): Promise<void>;
/** Caller-supplied final settlement evidence, for v1/skipped callbacks/block-height
 * validity. The caller is the trust boundary; never infer finality from a timeout. */
export declare function recordSettlement(store: Store, keyOrAuthorizationId: string, evidence: {
    final: true;
    success: boolean;
    transaction?: string;
}, now?: Clock): Promise<void>;
export declare function guard<T extends GuardableClient>(client: T, policy: Policy, options?: Options): T;
