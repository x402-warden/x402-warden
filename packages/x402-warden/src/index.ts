import { blockMessage } from './reasons.js';
import { sha256 } from '@noble/hashes/sha256';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { MemoryStore, reconcile } from './store.js';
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
export interface ResolutionEvidence { source: 'operator' | 'chain' | 'facilitator'; note: string; transaction?: string; resolvedBy?: string; evidenceSource?: string; observedAt?: number }
export interface Resolution extends ResolutionEvidence { outcome: 'debited' | 'not_debited'; at: number }
export interface Reservation {
  resolution?: Resolution;
  resolutions?: Resolution[];
  intentId?: string; cancelUnknown?: boolean;
  reservedAt?: number; approvedTerms?: Terms; authorizationLimitSeconds?: number;
  authorizationError?: string; duplicateOf?: string;
  legacyAuthorizationId?: string; identityObserved?: boolean;
  key: string; quoteId: string; amount: string; expiresAt: number;
  status: 'reserved' | 'spent' | 'released' | 'uncertain' | 'unresolved';
  signatureState?: 'unsigned' | 'possible' | 'signed';
  releaseUnresolvedAfterExpiry?: boolean;
  reason?: 'prior_day_unresolved' | 'authorization_expired_unresolved' | 'cancel_outcome_unknown';
  observationKey?: string; priceKey?: string;
  url: string; payTo: string; authorizationId?: string;
  settlementId?: string;
  upstreamError?: { code: string; phase: 'verify' | 'settle' | 'cancel'; at: number };
  tofu?: 'settlement' | 'allowed' | 'off';
}
export interface ReserveOptions {
  now?: number | (() => number); reservation: Omit<Reservation, 'key' | 'amount' | 'expiresAt' | 'status'>;
  check: (state: State) => Decision;
  commit?: (state: State) => void;
}
/** transaction and reserve must linearize across ALL users of the same payer store.
 * Callbacks are synchronous. Commit all fields together or commit nothing. */
export interface Store {
  get(): State | Promise<State>; set(state: State): void | Promise<void>;
  transaction<R>(update: (state: State) => R): R | Promise<R>;
  reserve(key: string, amount: string, ttl: number, options: ReserveOptions): Decision | Promise<Decision>;
}
export interface Decision { decision: 'allow' | 'block'; reasons: string[] }
// Object rather than an index signature accepts upstream interfaces as well as type aliases.
export interface CreationContext { paymentRequired: object; selectedRequirements: object; requestUrl?: string }
export interface ResponseContext {
  paymentPayload: unknown; requirements: object;
  settleResponse?: { success: boolean; transaction?: string; errorReason?: string };
  paymentRequired?: object; error?: unknown;
  /** Transport observations, never inferred from settlement success. */
  status?: number; bodyBytes?: number;
}
export interface GuardableClient {
  onBeforePaymentCreation(hook: (ctx: CreationContext) => Promise<void | { abort: true; reason: string }>): unknown;
  onAfterPaymentCreation(hook: (ctx: CreationContext & { paymentPayload: unknown }) => Promise<void>): unknown;
  // Observer surface: upstream additionally permits recovered PaymentPayload returns.
  onPaymentCreationFailure?(hook: (ctx: CreationContext & { error: unknown }) => Promise<void>): unknown;
  onPaymentResponse(hook: (ctx: ResponseContext) => Promise<void | { recovered: true }>): unknown;
}
export interface AuditResult extends Terms { verdict: string; terms_digests: string[] }
export interface AuditChallenge { nonce: string; now: number; maxAgeSeconds?: number }
export interface Provider { readonly maxAgeSeconds?: number; audit(url: string, requirements: Terms, challenge?: AuditChallenge): Promise<AuditResult> }
export interface Options {
  urlBinding?: 'origin' | 'path' | 'exact';
  store?: Store; provider?: Provider; onProviderError?: 'block' | 'allow'; now?: () => Date;
  requestUrl?: string | ((ctx: CreationContext) => string | undefined);
  observedUrls?: ObservedUrls; requireObservedUrl?: boolean; providerMaxAgeSeconds?: number;
  onDiagnostic?: (diagnostic: Diagnostic) => void;
  /** Trusted evidence lookup for clients whose response dispatch cannot be wrapped. */
  settlementEvidence?: (reservation: Reservation, payload: unknown) => Promise<ResponseContext | undefined>;
}
export interface Diagnostic { code: string; outcome: 'warn' | 'uncertain'; message: string; reservationKey?: string }

/** Capture the transport URL, never a server assertion. Register BEFORE header-producing hooks.
 * Challenge objects must be propagated by the transport; clones require explicit requestUrl. */
export class ObservedUrls {
  private urls = new WeakMap<object, string>();
  private responses = new WeakMap<object, { status: number; bodyBytes?: number }>();
  captureResponse(payload: object, status: number, bodyBytes?: number): void { this.responses.set(payload, { status, bodyBytes }); }
  response(payload: object): { status: number; bodyBytes?: number } | undefined { return this.responses.get(payload); }
  capture(ctx: { paymentRequired: object; requestUrl: string }): void {
    const previous = this.urls.get(ctx.paymentRequired);
    if (previous !== undefined && previous !== ctx.requestUrl) throw Error('ambiguous observed URL');
    this.urls.set(ctx.paymentRequired, ctx.requestUrl);
  }
  get(ctx: CreationContext): string | undefined { return this.urls.get(ctx.paymentRequired); }
}
export function captureRequestUrl<T extends { onPaymentRequired(hook: (ctx: { paymentRequired: object; requestUrl: string }) => Promise<void>): unknown }>(http: T, observed = new ObservedUrls()): ObservedUrls {
  http.onPaymentRequired(async ctx => { observed.capture(ctx); });
  // The official response hook omits HTTP status/body information. Preserve
  // available transport evidence without reading/consuming an application body.
  const transport = http as T & { processPaymentResult?: (payload: object, getHeader: (name: string) => string | null | undefined, status: number) => Promise<unknown> };
  const process = transport.processPaymentResult;
  if (typeof process === 'function') {
    try {
      transport.processPaymentResult = async function(payload, getHeader, status) {
        const length = getHeader('content-length');
        const bytes = typeof length === 'string' && /^\d+$/.test(length) && Number.isSafeInteger(Number(length)) ? Number(length) : undefined;
        observed.captureResponse(payload, status, bytes);
        return process.call(this, payload, getHeader, status);
      };
    } catch { /* Read-only transport: caller can pass status/bodyBytes explicitly. */ }
  }
  return observed;
}

const own = (o: Terms, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const record = (v: unknown): v is Terms => !!v && typeof v === 'object' && !Array.isArray(v);
const address = (s: string) => /^0x[0-9a-f]{40}$/i.test(s) ? s.toLowerCase() : s;
function base58Address(s: string): boolean {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)) return false;
  let n = 0n;
  for (const c of s) n = n * 58n + BigInt(alphabet.indexOf(c));
  let bytes = 0;
  while (n) { bytes++; n >>= 8n; }
  return bytes + (s.match(/^1*/)?.[0].length ?? 0) === 32;
}
function validatePolicy(policy: Policy): void {
  if (Object.keys(policy).some(k => !['maxPerCallUsd', 'maxDailyUsd', 'allowedNetworks', 'allowedAssets', 'payToPins',
      'maxPriceDriftPercent', 'maxPriceDriftMultiple', 'expectedPriceUsd', 'tofu', 'sanctionedAddresses',
      'maxAuthorizationSeconds', 'authorizationClockSkewSeconds', 'releaseUnresolvedAfterExpiry'].includes(k))) throw Error();
  if (policy.releaseUnresolvedAfterExpiry !== undefined && typeof policy.releaseUnresolvedAfterExpiry !== 'boolean') throw Error();
  for (const [value, min] of [[policy.maxAuthorizationSeconds, 1], [policy.authorizationClockSkewSeconds, 0]])
    if (value !== undefined && (!Number.isSafeInteger(value) || value < min!)) throw Error('invalid authorization policy');
  for (const v of [policy.maxPerCallUsd, policy.maxDailyUsd]) if (v !== undefined) usd(v);
  if (policy.tofu !== undefined && !['settlement', 'allowed', 'off'].includes(policy.tofu)) throw Error();
  if (policy.expectedPriceUsd !== undefined && (!record(policy.expectedPriceUsd) ||
      !Object.entries(policy.expectedPriceUsd).every(([k, v]) => { resource({ resource: k }); usd(v); return true; }))) throw Error();
  if (policy.maxPriceDriftMultiple !== undefined) percentUnits(policy.maxPriceDriftMultiple);
  for (const v of [policy.allowedNetworks, policy.sanctionedAddresses])
    if (v !== undefined && (!Array.isArray(v) || !v.every(s => typeof s === 'string'))) throw Error();
  if (policy.allowedAssets !== undefined && (!record(policy.allowedAssets) ||
      !Object.values(policy.allowedAssets).every(v => Array.isArray(v) && v.every(s => typeof s === 'string')))) throw Error();
  if (policy.payToPins !== undefined && (!record(policy.payToPins) ||
      !Object.entries(policy.payToPins).every(([k, v]) => typeof v === 'string' && new URL(k).origin === k))) throw Error();
}
const usdc: Record<string, string[]> = {
  'eip155:8453': ['0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'],
  'eip155:84532': ['0x036cbd53842c5426634e7929541ec2318f3dcf7e'],
  'eip155:1': ['0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'],
  'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp': ['EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'],
  'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1': ['4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'],
};
function atomic(v: unknown): bigint {
  if (typeof v !== 'string' || !/^\d+$/.test(v)) throw Error('invalid atomic amount');
  return BigInt(v);
}
function usd(v: unknown): bigint {
  const s = String(v);
  if (!/^\d+(\.\d{1,6})?$/.test(s)) throw Error('invalid USD cap');
  const [whole, fraction = ''] = s.split('.');
  return BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0'));
}
// Parse the decimal representation, including scientific notation, without
// floating-point multiplication (0.07 * 10000 is not an integer in JS).
function percentUnits(v: number): bigint {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw Error('invalid drift percent');
  const [mantissa, exponent = '0'] = String(v).split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  const digits = BigInt(whole + fraction);
  const shift = 4 + Number(exponent) - fraction.length;
  if (shift >= 0) return digits * 10n ** BigInt(shift);
  const divisor = 10n ** BigInt(-shift);
  if (digits % divisor !== 0n) throw Error('invalid drift precision');
  return digits / divisor;
}
export function effectiveRequirements(req: Terms, pr: Terms): Terms {
  return { ...req, resource: own(req, 'resource') ? req.resource : pr.resource ?? null };
}
function resource(req: Terms): string {
  const r = req.resource;
  const raw = typeof r === 'string' ? r : record(r) && typeof r.url === 'string' ? r.url : '';
  // Match Python's documented fail-closed subset: explicit authority and no
  // percent-encoded host aliases. Preserve WHATWG whitespace/backslash handling.
  const cleaned = raw.replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, '').replace(/[\t\r\n]/g, '');
  const authority = /^[a-z]+:\/\/([^/?#\\]+)/i.exec(cleaned.replace(/\\/g, '/'))?.[1];
  if (!authority || authority.split('@').at(-1)!.includes('%')) throw Error('invalid resource');
  const url = new URL(raw);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw Error('invalid resource');
  return url.href;
}
function boundUrl(value: string, mode: 'origin' | 'path' | 'exact', query = true): string {
  const u = new URL(resource({resource:value}));
  if (mode === 'origin') return u.origin;
  return (u.origin + u.pathname + (query ? u.search : '')).replace(/%[0-9a-f]{2}/gi, v => v.toUpperCase());
}
function receiptTrusted(transaction: unknown, network: unknown): boolean {
  if (typeof transaction !== 'string' || typeof network !== 'string') return false;
  if (network.startsWith('eip155:')) return /^0x[0-9a-f]{64}$/i.test(transaction) && !/^0x0{64}$/i.test(transaction);
  return network.startsWith('solana:') && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(transaction);
}
function amount(req: Terms) { return atomic(own(req, 'amount') ? req.amount : req.maxAmountRequired); }
const injection = /ignore\s+(?:all\s+)?previous\s+instructions|you\s+must\s+pay|system\s+prompt|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u00ad\u034f\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/i;
function strings(v: unknown): string[] {
  if (typeof v === 'string') return [v];
  if (Array.isArray(v)) return v.flatMap(strings);
  if (record(v)) return Object.entries(v).flatMap(([k, x]) => [k, ...strings(x)]);
  return [];
}
/** Pure decision. State is a snapshot for the current UTC day; no mutation or I/O. */
export function evaluate(policy: Policy, state: State, requirements: object, paymentRequired: object, observedUrl?: string, nowSeconds?: number, urlBinding: 'origin' | 'path' | 'exact' = 'path'): Decision {
  try {
    if (!record(policy as unknown) || !record(state as unknown) || !record(requirements) || !record(paymentRequired)) throw Error();
    validatePolicy(policy);
    if (!['origin','path','exact'].includes(urlBinding)) throw Error('invalid urlBinding');
    if (Array.isArray(paymentRequired.accepts) && paymentRequired.accepts.length === 0) return {decision:'block',reasons:['malformed_requirements']};
    const req = effectiveRequirements(requirements, paymentRequired);
    const { scheme, network, asset, payTo } = req;
    if (typeof scheme !== 'string' || !scheme || typeof network !== 'string' || !/^[a-z0-9-]{3,8}:[a-zA-Z0-9_-]{1,32}$/.test(network) ||
        typeof asset !== 'string' || !asset || typeof payTo !== 'string' || !payTo ||
        !Number.isSafeInteger(req.maxTimeoutSeconds) || Number(req.maxTimeoutSeconds) <= 0 ||
        (req.extra != null && !record(req.extra))) return { decision: 'block', reasons: ['malformed_requirements'] };
    if (network.startsWith('eip155:') && (![asset, payTo].every(a => /^0x[0-9a-fA-F]{40}$/.test(a))))
      return { decision: 'block', reasons: ['malformed_requirements'] };
    if (network.startsWith('solana:') && ![asset, payTo].every(base58Address))
      return { decision: 'block', reasons: ['malformed_requirements'] };
    const cost = amount(req), url = resource(req), origin = new URL(url).origin;
    const reasons: string[] = [];
    if (policy.maxPerCallUsd !== undefined && cost > usd(policy.maxPerCallUsd)) reasons.push('max_per_call');
    if (policy.maxDailyUsd !== undefined && cost + atomic(state.spentAtomic ?? '0') + atomic(state.pendingAtomic ?? '0') + atomic(state.unresolvedAtomic ?? '0') > usd(policy.maxDailyUsd)) reasons.push('max_daily');
    if (scheme !== 'exact') reasons.push('scheme_not_supported');
    if (record(req.extra) && own(req.extra,'paymentFlow') && req.extra.paymentFlow !== 'authorization') reasons.push('payment_flow_not_supported');
    if (!/^(eip155|solana):/.test(network) || !(usdc[network] || policy.allowedAssets?.[network])) reasons.push('network_not_supported');
    if (policy.allowedNetworks && !policy.allowedNetworks.includes(network)) reasons.push('network_not_allowed');
    if (!(policy.allowedAssets ?? usdc)[network]?.map(address).includes(address(asset))) reasons.push('asset_not_allowed');
    if (observedUrl !== undefined && new URL(resource({ resource: observedUrl })).origin !== origin) reasons.push('resource_origin_mismatch');
    if (observedUrl !== undefined && new URL(observedUrl).origin === origin && urlBinding !== 'origin' &&
        boundUrl(observedUrl, urlBinding, urlBinding === 'exact' || url.split('#')[0].includes('?')) !== boundUrl(url, urlBinding)) reasons.push('resource_path_mismatch');
    const key = boundUrl(url, urlBinding), priceKey = urlBinding === 'origin' ? url : key;
    const pin = policy.payToPins?.[origin] ?? state.payToPins?.[key] ?? state.payToPins?.[origin];
    if (pin !== undefined && address(pin) !== address(payTo)) reasons.push('payto_drift');
    // A seller's resource cannot select a weaker ceiling than the transport URL.
    // Normalize configuration keys too, including percent-escape spelling.
    const ceilings: bigint[] = [];
    const prices = Object.entries(policy.expectedPriceUsd ?? {});
    const originOnly = (configured: string) => /^[a-z]+:\/\/[^/?#\\]+$/i.test(configured.trim());
    for (const target of [observedUrl, url]) {
      if (target === undefined) continue;
      const matches = prices.filter(([configured]) =>
        !originOnly(configured) &&
        boundUrl(target, urlBinding, urlBinding === 'exact' || configured.split('#')[0].includes('?')) === boundUrl(configured, urlBinding));
      if (matches.length) ceilings.push(...matches.map(([, value]) => usd(value)));
      else {
        ceilings.push(...prices.filter(([configured]) => originOnly(configured) &&
          boundUrl(configured, 'origin') === boundUrl(target, 'origin')).map(([,value]) => usd(value)));
      }
    }
    if (ceilings.some(ceiling => cost > ceiling)) reasons.push('expected_price_exceeded');
    if (policy.maxPriceDriftPercent !== undefined) {
      const p = percentUnits(policy.maxPriceDriftPercent);
      const previous = state.prices?.[priceKey] ?? state.prices?.[url];
      if (previous !== undefined && cost * 1000000n > atomic(previous) * (1000000n + p)) reasons.push('price_drift');
    }
    if (policy.maxPriceDriftMultiple !== undefined) {
      const multiple = percentUnits(policy.maxPriceDriftMultiple), previous = state.prices?.[priceKey] ?? state.prices?.[url];
      if (previous !== undefined && cost * 10000n > atomic(previous) * multiple) reasons.push('price_drift_multiple');
    }
    if (['description', 'extra', 'extensions', 'error', 'resource'].some(k => strings(paymentRequired[k]).some(s => injection.test(s))) ||
        ['description', 'extra', 'resource'].some(k => strings(req[k]).some(s => injection.test(s)))) reasons.push('injection');
    if (policy.sanctionedAddresses?.map(address).includes(address(payTo))) reasons.push('sanctioned_address');
    if (record(req.extra) && own(req.extra, 'decimals') && req.extra.decimals !== 6) reasons.push('asset_decimals_mismatch');
    const maxWindow = policy.maxAuthorizationSeconds ?? 300;
    let windowTooLong = Number(req.maxTimeoutSeconds) > maxWindow;
    const times: Record<string, number> = {};
    // extra.validAfter/validBefore are optional scheme metadata, not v2 core
    // fields. Screen them when present; zero validAfter is a common EVM sentinel.
    if (record(req.extra)) {
      for (const key of ['validAfter', 'validBefore']) if (own(req.extra, key)) {
        const value = req.extra[key];
        if (typeof value !== 'string' || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value) * 1000))
          return { decision: 'block', reasons: ['malformed_requirements'] };
        times[key] = Number(value);
      }
      if (Object.keys(times).length && nowSeconds === undefined) throw Error('authorization clock required');
      if (times.validBefore !== undefined &&
          ((nowSeconds !== undefined && times.validBefore > nowSeconds + maxWindow) ||
          (times.validAfter !== undefined && times.validAfter !== 0 && times.validBefore - times.validAfter > maxWindow))) windowTooLong = true;
    }
    if (nowSeconds !== undefined && (!Number.isSafeInteger(nowSeconds) || nowSeconds < 0)) throw Error('invalid clock');
    if (windowTooLong) reasons.push('authorization_window_too_long');
    if (nowSeconds !== undefined && times.validBefore !== undefined && times.validBefore <= nowSeconds) reasons.push('authorization_expired');
    if (nowSeconds !== undefined && times.validAfter !== undefined && times.validAfter > nowSeconds + (policy.authorizationClockSkewSeconds ?? 30)) reasons.push('authorization_not_yet_valid');
    if (times.validBefore !== undefined && times.validAfter !== undefined && times.validBefore <= times.validAfter) reasons.push('authorization_window_invalid');
    const extensions = paymentRequired.extensions;
    const siwx = record(extensions) ? extensions['sign-in-with-x'] : undefined;
    if (record(siwx)) {
      try {
        const trustedOrigin = new URL(observedUrl ?? url).origin;
        if ((siwx.domain !== undefined && siwx.domain !== new URL(trustedOrigin).host) ||
            (siwx.uri !== undefined && (typeof siwx.uri !== 'string' || new URL(resource({ resource: siwx.uri })).origin !== trustedOrigin))) reasons.push('siwx_origin_mismatch');
      } catch { reasons.push('siwx_origin_mismatch'); }
    }
    return { decision: reasons.length ? 'block' : 'allow', reasons };
  } catch { return { decision: 'block', reasons: ['check_error'] }; }
}

function unicodeOrder(a: string, b: string): number {
  const x = Array.from(a, c => c.codePointAt(0)!), y = Array.from(b, c => c.codePointAt(0)!);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] - y[i];
  return x.length - y.length;
}
// Python json.dumps(sort_keys=True, separators=(',', ':'), ensure_ascii=True).
export function canonical(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value).replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  if (typeof value === 'boolean') return String(value);
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (Number.isInteger(value) && !Number.isSafeInteger(value)) throw Error('unsafe JSON integer');
    const s = String(value);
    // Python uses scientific notation below 1e-4 and pads exponent digits.
    return (value !== 0 && Math.abs(value) < 1e-4 ? value.toExponential() : s).replace(/e([+-]?)(\d)$/, 'e$10$2');
  }
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (record(value)) return '{' + Object.keys(value).sort(unicodeOrder).map(k => canonical(k) + ':' + canonical(value[k])).join(',') + '}';
  throw Error('non-JSON value');
}
const hash = (s: string) => bytesToHex(sha256(utf8ToBytes(s)));
export function requirementDigest(req: Terms): string {
  const fields: Terms = {};
  for (const k of ['scheme', 'network', 'asset', 'payTo', 'resource', 'maxTimeoutSeconds', 'extra']) fields[k] = req[k] ?? null;
  const v = own(req, 'amount') ? req.amount : own(req, 'maxAmountRequired') ? req.maxAmountRequired : '';
  fields.amount = v === null ? 'None' : v === true ? 'True' : v === false ? 'False' : String(v);
  return 'v2:' + hash(canonical(fields));
}
export function resultPayload(result: Terms): string {
  const codes = new Set<string>();
  for (const item of (result.signals as Terms[] ?? [])) if (record(item) && (item.code || item.signal)) codes.add(String(item.code || item.signal));
  const content = record(result.content) ? result.content : {};
  for (const item of (content.findings as Terms[] ?? [])) if (record(item) && (item.code || item.pattern)) codes.add(String(item.code || item.pattern));
  for (const item of (result.issues as unknown[] ?? [])) { const code = record(item) ? item.code : item; if (code) codes.add(String(code)); }
  const d: Terms = {};
  for (const k of ['request_id', 'url', 'verdict', 'risk']) d[k] = result[k] ?? null;
  Object.assign(d, { codes: [...codes].sort(unicodeOrder), engine_version: String(result.engine_version || ''), data_version: String(result.data_version || ''), ts: result.signed_at ?? null });
  if (result.requirements != null) d.terms = hash(canonical(result.requirements));
  for (const k of ['terms_digests', 'audited_at', 'billing', 'key_id', 'issuedAt', 'expiresAt', 'nonce']) if (own(result, k)) d[k] = result[k];
  return canonical(d);
}
export function personalHash(text: string): Uint8Array {
  const bytes = utf8ToBytes(text);
  return keccak_256(new Uint8Array([...utf8ToBytes('\x19Ethereum Signed Message:\n' + bytes.length), ...bytes]));
}
export class ProviderValidationError extends Error {}
export class ProviderError extends Error {}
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

export function quoteId(requirements: object, paymentRequired: object = {}): string {
  const req = effectiveRequirements({ ...requirements }, { ...paymentRequired });
  return 'quote:v2:' + hash(canonical(wireValue({ ...req, resource: resource(req), amount: amount(req).toString() })));
}
// SDKs retain own optional properties set to undefined. IDs describe the JSON
// actually sent: omit object undefined properties, serialize array holes as null.
// Keep canonical() strict for the legacy Python-compatible digest contract.
function wireValue(value: unknown): unknown {
  if (Array.isArray(value)) return Array.from(value, item => item === undefined ? null : wireValue(item));
  if (record(value)) return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => [key, wireValue(item)]));
  return value;
}
function intentId(req: Terms): string { return 'intent:v1:' + hash(canonical({resource:resource(req),scheme:req.scheme,network:req.network,asset:String(req.asset).toLowerCase(),payTo:String(req.payTo).toLowerCase(),amount:amount(req).toString()})); }
function cancellationBlocks(r: Reservation, req: Terms): boolean {
  // Without an established economic intent, a changed quote cannot prove safety.
  return !!r.cancelUnknown && (!r.intentId || r.intentId === intentId(req) || r.quoteId === quoteId(req));
}
function identityScalar(value: unknown): unknown {
  if (typeof value === 'string') {
    if (/^(?:0x[0-9a-f]+|[0-9]+)$/i.test(value)) return BigInt(value).toString();
    return value;
  }
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
  if (record(value)) return Object.fromEntries(Object.entries(value).map(([k,v]) => [k,identityScalar(v)]));
  if (Array.isArray(value)) return value.map(identityScalar);
  return value;
}
function legacyAuthorizationId(payload: unknown): string { return 'auth:v2:' + hash(canonical(wireValue(payload))); }
export function authorizationId(payload: unknown): string {
  const p=wireValue(payload);
  if (!record(p) || !record(p.payload)) return legacyAuthorizationId(payload);
  const body=p.payload, terms=record(p.accepted)?p.accepted:p;
  const domain=record(p.domain)?p.domain:{};
  const network=terms.network ?? (domain.chainId !== undefined ? 'eip155:'+identityScalar(domain.chainId) : undefined);
  if (typeof network !== 'string' || !network.startsWith('eip155:')) return legacyAuthorizationId(payload);
  const auth=record(body.authorization)?body.authorization:undefined;
  const permit=record(body.permit2Authorization)?body.permit2Authorization:undefined;
  if (auth && typeof auth.from==='string' && auth.nonce!==undefined) {
    const asset=terms.asset ?? domain.verifyingContract;
    if (typeof asset==='string') return 'auth:eip3009:v1:'+hash(canonical(identityScalar({network,asset:asset.toLowerCase(),from:auth.from.toLowerCase(),nonce:auth.nonce})));
  }
  if (permit && typeof (permit.from ?? permit.owner)==='string' && permit.nonce!==undefined && typeof permit.spender==='string' && record(permit.witness))
    return 'auth:permit2:v1:'+hash(canonical(identityScalar({network,contract:domain.verifyingContract ?? '0x000000000022d473030f116ddee9f6b43ac78ba3',owner:String(permit.from ?? permit.owner).toLowerCase(),nonce:permit.nonce,spender:permit.spender.toLowerCase(),witness:permit.witness})));
  return legacyAuthorizationId(payload);
}
/** Structural revalidation of recognized signed fields, not signature verification. */
export function authorizationError(payload: unknown, approved: Terms, reservedAt: number, ceilingSeconds=300): string | undefined {
  const p=wireValue(payload);
  if (!record(p)) return 'authorization_terms_mismatch';
  const terms=record(p.accepted)?p.accepted:undefined;
  const v1=p.x402Version===1 && !('accepted' in p);
  const same=(a:unknown,b:unknown)=>typeof a==='string' && typeof b==='string' && a.toLowerCase()===b.toLowerCase();
  if (terms && (!same(terms.network,approved.network) || !same(terms.asset,approved.asset) || !same(terms.payTo,approved.payTo) || terms.scheme!==approved.scheme || (()=>{try{return amount(terms)!==amount(approved);}catch{return true;}})())) return 'authorization_terms_mismatch';
  const body=record(p.payload)?p.payload:{};
  const auth=record(body.authorization)?body.authorization:undefined;
  const permit=record(body.permit2Authorization)?body.permit2Authorization:undefined;
  const method=record(approved.extra)?approved.extra.assetTransferMethod:undefined;
  if ((method==='permit2' && (!permit || auth)) || (method==='eip3009' && (!auth || permit))) return 'authorization_terms_mismatch';
  if (String(approved.network).startsWith('solana:') && typeof body.transaction==='string') {
    // Solana wire: compact-u16 signature count, signatures, message prefix.
    const raw=Buffer.from(body.transaction,'base64');
    let count=0, shift=0, offset=0;
    while (offset<raw.length && offset<3) {
      const b=raw[offset++]; count|=(b&127)<<shift; shift+=7;
      if (!(b&128)) break;
    }
    const prefix=raw[offset+count*64];
    if (prefix!==undefined && (prefix&128) && (prefix&127)!==0) return 'solana_transaction_version_not_supported';
  }
  if (!auth && !permit) return; // Opaque schemes retain indefinite holds.
  const a=auth ?? permit!;
  const expiry=auth?a.validBefore:a.deadline;
  if (typeof expiry!=='string' || !/^\d+$/.test(expiry) || !Number.isSafeInteger(Number(expiry)*1000)) return 'invalid authorization expiry';
  if (Number(expiry)*1000 > reservedAt+ceilingSeconds*1000) return 'authorization_window_too_long';
  // V1 has no accepted envelope or token field: the reserved asset is trusted,
  // with any supplied EIP-712 domain checked below. Never use this fallback for v2.
  if (v1 ? (p.scheme!==approved.scheme || !same(p.network,approved.network)) : (!terms || !same(terms.network,approved.network) || !same(terms.asset,approved.asset))) return 'authorization_terms_mismatch';
  if (typeof (a.from ?? a.owner)!=='string' || !/^0x[0-9a-f]{40}$/i.test(String(a.from ?? a.owner)) || a.nonce===undefined) return 'authorization_terms_mismatch';
  try {
    if (auth && (!same(a.to,approved.payTo) || atomic(String(a.value))!==amount(approved))) return 'authorization_terms_mismatch';
    if (permit && (!record(a.permitted) || !record(a.witness) || !same(a.permitted.token,approved.asset) || atomic(String(a.permitted.amount))!==amount(approved) || !same(a.witness.to,approved.payTo) || typeof a.spender!=='string' || !/^0x[0-9a-f]{40}$/i.test(a.spender))) return 'authorization_terms_mismatch';
    if (record(p.domain)) {
      if (p.domain.chainId!==undefined && 'eip155:'+identityScalar(p.domain.chainId)!==approved.network) return 'authorization_terms_mismatch';
      if (auth && p.domain.verifyingContract!==undefined && !same(p.domain.verifyingContract,approved.asset)) return 'authorization_terms_mismatch';
    }
  } catch { return 'authorization_terms_mismatch'; }
}

function freeze(value: unknown, seen = new WeakSet<object>()): void {
  if (value && typeof value === 'object' && !seen.has(value)) {
    seen.add(value);
    for (const item of Object.values(value)) freeze(item, seen);
    Object.freeze(value);
  }
}
function active(r: Reservation): boolean { return r.status === 'reserved' || r.status === 'uncertain' || r.status === 'unresolved'; }
function removeHold(state: State, r: Reservation): void {
  if (!active(r)) return;
  const bucket = r.status === 'unresolved' ? 'unresolvedAtomic' : 'pendingAtomic';
  state[bucket] = (atomic(state[bucket] ?? '0') - atomic(r.amount)).toString();
  delete r.reason;
}
function lateResolution(r: Reservation, at: number, transaction?: string): void {
  if (r.resolution?.outcome !== 'not_debited') return;
  r.resolution = {outcome:'debited',source:'facilitator',note:'Final positive settlement evidence',resolvedBy:'facilitator',evidenceSource:'settlement_receipt',observedAt:at,at,...(transaction ? {transaction} : {})};
  (r.resolutions ??= []).push({...r.resolution});
}
function commitObservation(state: State, r: Pick<Reservation, 'url' | 'payTo' | 'amount' | 'tofu' | 'observationKey' | 'priceKey'>): void {
  if (r.tofu !== 'off') {
    const origin = r.observationKey ?? new URL(r.url).origin;
    // Concurrent observations cannot overwrite an established merchant.
    state.payToPins = { ...state.payToPins, [origin]: state.payToPins?.[origin] ?? r.payTo };
  }
  state.prices = { ...state.prices, [r.priceKey ?? r.url]: r.amount };
}
/** Explicit reconciliation also serves transports which never dispatch response hooks. */
type Clock = Date | (() => Date);
const sample = (now: Clock) => (typeof now === 'function' ? now() : now).getTime();
export async function reconcileReservations(store: Store, now: Clock = () => new Date()): Promise<void> {
  await store.transaction(state => reconcile(state, sample(now)));
}
/** Refresh under the lock; returned records are detached snapshots with reason codes. */
export async function listUnresolvedReservations(store: Store, now: Clock = () => new Date()): Promise<Reservation[]> {
  return store.transaction(state => {
    reconcile(state, sample(now));
    return structuredClone(Object.values(state.reservations ?? {}).filter(r => r.status === 'unresolved' || r.cancelUnknown));
  });
}
/** Trusted operator/chain evidence only. not_debited asserts definitive no debit. */
export async function resolveReservation(store: Store, key: string, outcome: 'debited' | 'not_debited', evidence: ResolutionEvidence, now: Clock = () => new Date()): Promise<void> {
  if (!['debited', 'not_debited'].includes(outcome) || !evidence || !['operator','chain','facilitator'].includes(evidence.source) || typeof evidence.note !== 'string' || !evidence.note.trim() || (evidence.transaction !== undefined && typeof evidence.transaction !== 'string')) throw Error('invalid resolution evidence');
  for (const value of [evidence.resolvedBy, evidence.evidenceSource]) if (value !== undefined && (typeof value !== 'string' || !value.trim())) throw Error('invalid resolution provenance');
  if (evidence.observedAt !== undefined && (!Number.isSafeInteger(evidence.observedAt) || evidence.observedAt < 0 || evidence.observedAt > sample(now))) throw Error('invalid resolution observation time');
  await store.transaction(state => {
    const at = sample(now); reconcile(state, at);
    const r = state.reservations?.[key] ?? Object.values(state.reservations ?? {}).find(r => r.authorizationId === key || r.legacyAuthorizationId === key);
    if (!r) throw Error('unknown reservation');
    const previous = r.resolution?.outcome ?? (r.status === 'spent' ? 'debited' : r.status === 'released' ? 'not_debited' : undefined);
    if (previous === outcome && !r.cancelUnknown) return;
    if (previous === 'debited' && outcome !== 'debited') throw Error('conflicting resolution');
    removeHold(state,r);
    if (outcome === 'debited' && previous !== 'debited') {
      state.spentAtomic = (atomic(state.spentAtomic) + atomic(r.amount)).toString();
      if (r.tofu !== 'allowed') commitObservation(state,r);
    }
    r.status = outcome === 'debited' ? 'spent' : 'released';
    delete r.cancelUnknown; delete r.reason;
    r.resolution = { ...evidence, resolvedBy: evidence.resolvedBy ?? 'unspecified:' + evidence.source, evidenceSource: evidence.evidenceSource ?? evidence.source, observedAt: evidence.observedAt ?? at, outcome, at };
    (r.resolutions ??= []).push({...r.resolution});
  });
}
/** Record an upstream failure without treating a code as final no-debit evidence. */
export async function recordPaymentFailure(store: Store, key: string, failure: {phase:'verify'|'settle'|'cancel'; code:string}, now: Clock = () => new Date()): Promise<void> {
  if (!['verify','settle','cancel'].includes(failure.phase) || !failure.code?.trim()) throw Error('invalid payment failure');
  await store.transaction(state => {
    const at = sample(now); reconcile(state, at);
    const r = state.reservations?.[key] ?? Object.values(state.reservations ?? {}).find(r => r.authorizationId === key || r.legacyAuthorizationId === key);
    if (!r) throw Error('unknown reservation');
    if (failure.phase === 'cancel') {
      if (!r.authorizationId) throw Error('cancel requires authorization identity');
      r.cancelUnknown = true;
      if (r.status !== 'spent') {
        removeHold(state,r);
        state.unresolvedAtomic = (atomic(state.unresolvedAtomic) + atomic(r.amount)).toString();
        r.status = 'unresolved';
      }
      r.reason = 'cancel_outcome_unknown';
    }
    r.upstreamError = {...failure, at};
    if (active(r) && r.status !== 'unresolved') r.status = 'uncertain';
  });
}
/** Caller-supplied final settlement evidence, for v1/skipped callbacks/block-height
 * validity. The caller is the trust boundary; never infer finality from a timeout. */
export async function recordSettlement(store: Store, keyOrAuthorizationId: string,
  evidence: { final: true; success: boolean; transaction?: string }, now: Clock = () => new Date()): Promise<void> {
  await store.transaction(state => {
    const at = sample(now); reconcile(state, at);
    if (evidence.final !== true || typeof evidence.success !== 'boolean' || (!evidence.success && evidence.transaction)) throw Error('nonfinal settlement evidence');
    const r = state.reservations?.[keyOrAuthorizationId] ?? Object.values(state.reservations ?? {}).find(r => r.authorizationId === keyOrAuthorizationId || r.legacyAuthorizationId === keyOrAuthorizationId);
    if (!r) throw Error('unknown reservation');
    if (r.status === 'spent') return;
    removeHold(state, r);
    if (evidence.success) lateResolution(r, at, evidence.transaction);
    if (evidence.success) state.spentAtomic = (atomic(state.spentAtomic) + atomic(r.amount)).toString();
    r.status = evidence.success ? 'spent' : 'released';
    if (evidence.success && r.tofu !== 'allowed') commitObservation(state, r);
  });
}

export function guard<T extends GuardableClient>(client: T, policy: Policy, options: Options = {}): T {
  if (!client || !['onBeforePaymentCreation', 'onAfterPaymentCreation', 'onPaymentResponse']
      .every(name => typeof (client as unknown as Terms)[name] === 'function'))
    throw new TypeError('unsupported client: missing hook methods');
  const urlBinding = options.urlBinding === undefined ? 'path' : options.urlBinding;
  if (!['origin','path','exact'].includes(urlBinding)) throw Error('invalid urlBinding');
  const store = options.store ?? new MemoryStore(), now = options.now ?? (() => new Date());
  // The policy is a configuration snapshot; callers cannot race it with an awaited audit.
  policy = structuredClone(policy);
  const creating = new WeakMap<object, string[]>(), payloads = new WeakMap<object, string>();
  const createdPayloads = new Map<string, unknown>();
  const diagnostic = (code: string, message: string, reservationKey?: string, outcome: Diagnostic['outcome'] = 'warn') => {
    // Diagnostics must never interfere with signed-payment accounting.
    try {
      const d: Diagnostic = { code, message, reservationKey, outcome };
      if (options.onDiagnostic) options.onDiagnostic(d);
      else console.warn(`[x402-warden:${code}] ${message}`);
    } catch { /* An application logger cannot authorize a refund. */ }
  };
  interface Attempt { keys: string[]; ctx?: CreationContext; observed?: string; boundary: boolean; started: boolean; produced: boolean; failed: boolean }
  const attempts = new AsyncLocalStorage<Attempt>();
  const runtime = client as unknown as Record<string, unknown>;
  const isObject = (v: unknown): v is object => v !== null && typeof v === 'object';
  const resolve = (state: State, req: object, pr: object = {}, payload?: unknown): Reservation | undefined => {
    const reservations = state.reservations ?? {};
    if (payload !== undefined) {
      const identity = isObject(payload) ? payloads.get(payload) : undefined;
      const id = authorizationId(payload);
      const bound = identity ? reservations[identity] : Object.values(reservations).find(r => r.authorizationId === id || r.authorizationId === legacyAuthorizationId(payload) || r.legacyAuthorizationId === legacyAuthorizationId(payload));
      if (bound) {
        if (bound.authorizationId !== id && bound.authorizationId !== legacyAuthorizationId(payload) && bound.legacyAuthorizationId !== legacyAuthorizationId(payload)) throw Error('authorization mutated');
        return bound;
      }
    }
    const ids = creating.get(req) ?? [];
    const byIdentity = ids.map(k => reservations[k]).filter(r => r && active(r) && (payload === undefined || !r.authorizationId));
    if (byIdentity.length === 1) return byIdentity[0];
    const id = quoteId(req, pr), matches = Object.values(reservations).filter(r => r.quoteId === id && active(r) && !r.authorizationId);
    if (matches.length > 1) throw Error('ambiguous reservation');
    return matches[0];
  };
  client.onBeforePaymentCreation(async ctx => {
    const abort = (reason: string) => ({ abort: true as const, reason: blockMessage(reason) });
    try {
      // Freeze before the first await. Later hooks cannot change approved signing terms.
      freeze(ctx);
      const attempt = attempts.getStore();
      if (attempt) attempt.ctx = ctx;
      if (options.settlementEvidence) {
        const snapshot = await store.get();
        for (const r of Object.values(snapshot.reservations ?? {})) if (active(r) && r.authorizationId) {
          const evidence = await options.settlementEvidence(structuredClone(r), createdPayloads.get(r.authorizationId));
          if (evidence) {
            if (authorizationId(evidence.paymentPayload) !== r.authorizationId && legacyAuthorizationId(evidence.paymentPayload) !== r.authorizationId && legacyAuthorizationId(evidence.paymentPayload) !== r.legacyAuthorizationId) throw Error('settlement evidence authorization mismatch');
            await accountResponse(evidence);
          }
        }
      }
      const req = effectiveRequirements({ ...ctx.selectedRequirements }, { ...ctx.paymentRequired });
      const captured = options.observedUrls?.get(ctx);
      const configured = typeof options.requestUrl === 'function' ? options.requestUrl(ctx) : options.requestUrl;
      const observed = ctx.requestUrl ?? captured ?? configured;
      if (attempt) attempt.observed = observed;
      if ((options.requireObservedUrl ?? true) && observed === undefined) return abort('resource_url_missing');
      if ([ctx.requestUrl, captured, configured].some(u => u !== undefined && observed !== undefined && new URL(u).origin !== new URL(observed).origin)) return abort('resource_origin_mismatch');
      const check = (state: State): Decision => {
        if (Object.values(state.reservations ?? {}).some(r => cancellationBlocks(r, req))) return {decision:'block',reasons:['cancel_outcome_unknown']};
        // Legacy recognized EVM signatures have an EVM payee and finite expiry;
        // opaque whole-wire identities use the maximum-timestamp sentinel.
        if (Object.values(state.reservations ?? {}).some(r => active(r) && /^0x[0-9a-f]{40}$/i.test(r.payTo) && r.expiresAt<Number.MAX_SAFE_INTEGER && r.authorizationId?.startsWith('auth:v2:') && !r.approvedTerms && !r.identityObserved && r.url===resource(req) && r.payTo.toLowerCase()===String(req.payTo).toLowerCase() && r.amount===amount(req).toString())) return {decision:'block',reasons:['authorization_identity_unavailable']};
        // Pending first payments lock the candidate payee without committing TOFU.
        const pins = { ...state.payToPins };
        for (const r of Object.values(state.reservations ?? {})) if (active(r)) pins[r.observationKey ?? new URL(r.url).origin] ??= r.payTo;
        return evaluate(policy, { ...state, payToPins: pins }, ctx.selectedRequirements, ctx.paymentRequired, observed, Math.floor(now().getTime() / 1000), urlBinding);
      };
      const initial = await store.transaction(state => { reconcile(state, now().getTime()); return check(state); });
      if (initial.decision === 'block') return abort(initial.reasons.join(','));
      const url = resource(req), challenge: AuditChallenge = Object.freeze({ nonce: randomUUID(), now: Math.floor(now().getTime() / 1000), maxAgeSeconds: options.providerMaxAgeSeconds ?? options.provider?.maxAgeSeconds });
      let audit: AuditResult | undefined, expiry: number | undefined, outage = false;
      if (options.provider) {
        try { audit = await options.provider.audit(url, structuredClone(req), challenge); }
        catch (error) {
          if (error instanceof ProviderValidationError) return abort(error.message.startsWith('provider_') ? error.message : 'provider_error');
          if (options.onProviderError !== 'allow') return abort('provider_error');
          outage = true;
        }
        if (audit) {
          try { expiry = auditExpiry(audit, { ...challenge, now: Math.floor(now().getTime() / 1000) }, url, req); }
          catch (error) { return abort((error as Error).message); }
          if (audit.verdict === 'block') return abort('provider_block');
        } else if (!outage) return abort('provider_invalid');
      }
      const id = quoteId(req), key = id + ':' + randomUUID();
      const reservation: ReserveOptions['reservation'] = { quoteId: id, intentId:intentId(req), approvedTerms:structuredClone(req), authorizationLimitSeconds:policy.maxAuthorizationSeconds ?? 300, observationKey:boundUrl(url,urlBinding), priceKey:urlBinding === 'origin' ? url : boundUrl(url,urlBinding), url, payTo: String(req.payTo), tofu: policy.tofu ?? 'settlement',
        signatureState: attempt?.boundary ? 'unsigned' : 'possible', releaseUnresolvedAfterExpiry: policy.releaseUnresolvedAfterExpiry ?? false };
      const decision = await store.reserve(key, amount(req).toString(), Number(req.maxTimeoutSeconds) * 1000, {
        now: () => now().getTime(), reservation,
        check: state => {
          const decision = check(state);
          if (decision.decision === 'block') return decision;
          if (audit) {
            try { auditExpiry(audit, { ...challenge, now: Math.floor(now().getTime() / 1000) }, url, req); }
            catch (error) { return { decision: 'block', reasons: [(error as Error).message] }; }
            if (state.providerNonces?.[challenge.nonce]) return { decision: 'block', reasons: ['provider_replay'] };
          }
          return decision;
        },
        commit: state => {
          if (audit) state.providerNonces = { ...state.providerNonces, [challenge.nonce]: expiry! };
          if (reservation.tofu === 'allowed') commitObservation(state, { ...reservation, amount: amount(req).toString() });
        },
      });
      if (decision.decision === 'block') return abort(decision.reasons.join(','));
      creating.set(ctx.selectedRequirements, [...(creating.get(ctx.selectedRequirements) ?? []), key]);
      attempt?.keys.push(key);
    } catch { return abort('check_error'); }
  });
  const afterCreation = async (ctx: CreationContext & { paymentPayload: unknown }) => {
    freeze(ctx.paymentPayload);
    const p = ctx.paymentPayload;
    const error = await store.transaction(state => {
      reconcile(state, now().getTime());
      const keys = attempts.getStore()?.keys;
      const r = keys?.length === 1 ? state.reservations?.[keys[0]] : resolve(state, ctx.selectedRequirements, ctx.paymentRequired);
      if (!r || !active(r) || r.quoteId !== quoteId(ctx.selectedRequirements, ctx.paymentRequired)) throw Error('unreserved or changed quote');
      const id = authorizationId(p);
      const invalid=authorizationError(p,r.approvedTerms ?? effectiveRequirements(ctx.selectedRequirements as Terms,ctx.paymentRequired as Terms),r.reservedAt ?? now().getTime(),r.authorizationLimitSeconds ?? policy.maxAuthorizationSeconds ?? 300);
      if(invalid) {
        r.authorizationId=id; r.signatureState='signed'; r.authorizationError=invalid;
        r.expiresAt=Number.MAX_SAFE_INTEGER;
        if(r.status!=='unresolved')r.status='uncertain';
        return invalid;
      }
      const duplicate=Object.values(state.reservations ?? {}).find(other => other.key!==r.key && (other.authorizationId===id || other.authorizationId===legacyAuthorizationId(p) || other.legacyAuthorizationId===legacyAuthorizationId(p)));
      if (duplicate) {
        // Identity proves this is the already-accounted obligation, independently
        // of any error code. Keep its original hold/debit and terminal identity.
        removeHold(state,r); r.status='released'; r.duplicateOf=duplicate.key;
        r.signatureState='signed';
        if(isObject(p))payloads.set(p,duplicate.key);
        return 'authorization replay';
      }
      r.authorizationId = id; r.signatureState = 'signed';
      if (r.status !== 'unresolved') r.status = 'uncertain';
      createdPayloads.set(id,p);
      r.expiresAt=Number.MAX_SAFE_INTEGER;
      const body=record(p)&&record(p.payload)?p.payload:{};
      const a=record(body.authorization)?body.authorization:record(body.permit2Authorization)?body.permit2Authorization:undefined;
      if(a)r.expiresAt=Math.max(now().getTime(),Number(a.validBefore ?? a.deadline)*1000);
      if (isObject(p)) payloads.set(p,r.key);
    });
    if (error) throw Error(error);
  };
  client.onAfterPaymentCreation(afterCreation);
  client.onPaymentCreationFailure?.(async ctx => {
    const attempt = attempts.getStore();
    if (attempt) attempt.failed = true;
    // Failure recovery can produce an authorization without revisiting after hooks.
    // Hold through validity even if this observer only saw a signing error.
    await store.transaction(state => {
      reconcile(state, now().getTime());
      const r = resolve(state, ctx.selectedRequirements, ctx.paymentRequired);
      if (r && active(r)) {
        if (r.status !== 'unresolved') r.status = 'uncertain';
        r.signatureState = 'possible';
        if (!r.authorizationId) r.expiresAt = Number.MAX_SAFE_INTEGER;
      }
    });
  });
  const accountResponse = async (ctx: ResponseContext) => {
    const transport = isObject(ctx.paymentPayload) ? options.observedUrls?.response(ctx.paymentPayload) : undefined;
    const status = ctx.status ?? transport?.status, bytes = ctx.bodyBytes ?? transport?.bodyBytes;
    const warnings: { code: string; message: string }[] = [];
    const key = await store.transaction(state => {
      const at = now().getTime(); reconcile(state, at);
      const r = resolve(state, ctx.requirements, ctx.paymentRequired, ctx.paymentPayload);
      if (!r) throw Error('unmatched payment response');
      const id=authorizationId(ctx.paymentPayload);
      if (r.authorizationId && r.authorizationId!==id) r.legacyAuthorizationId=r.authorizationId;
      r.authorizationId=id; if(!r.approvedTerms)r.identityObserved=true;
      if (!r.intentId && r.approvedTerms) {
        try {
          // Only saved, quote-bound approved terms may establish legacy intent.
          if (quoteId(r.approvedTerms) === r.quoteId && !authorizationError(ctx.paymentPayload,r.approvedTerms,r.reservedAt ?? at,r.authorizationLimitSeconds ?? 300)) r.intentId=intentId(r.approvedTerms);
        } catch { /* Unestablished intent keeps cancellation checks fail closed. */ }
      }
      if (status === 402 || ctx.paymentRequired) warnings.push({ code: 'payment_reasked', message: 'Server requested payment again after receiving an authorization; budget remains occupied.' });
      if (ctx.settleResponse?.errorReason === 'settlement_pending' || (record(ctx.paymentRequired) && ctx.paymentRequired.error === 'settlement_pending'))
        warnings.push({ code: 'settlement_pending', message: 'Settlement is pending; payment and delivery remain uncertain.' });
      if (status !== undefined && status >= 200 && status < 300 && bytes === 0)
        warnings.push({ code: 'paid_empty', message: 'Paid response has an empty body; settlement does not prove useful delivery.' });
      const upstreamCode = ctx.settleResponse?.errorReason ?? (record(ctx.paymentRequired) ? ctx.paymentRequired.error : undefined);
      if (upstreamCode === 'before_verify_hook_error' || upstreamCode === 'before_settle_hook_error') {
        r.upstreamError = {code: upstreamCode, phase: upstreamCode === 'before_verify_hook_error' ? 'verify' : 'settle', at};
        warnings.push({code: upstreamCode, message: 'Upstream hook failed after signing; final evidence is required to release capacity.'});
      }
      const transaction = ctx.settleResponse?.transaction;
      if (typeof transaction === 'string' && transaction && ctx.settleResponse?.success === true) {
        const network = record(ctx.requirements) ? String(ctx.requirements.network ?? '') : '';
        const settlementId = network + ':' + transaction;
        if (Object.values(state.reservations ?? {}).some(other => other.key !== r.key && other.settlementId === settlementId))
          warnings.push({ code: 'settlement_replay', message: 'Settlement transaction was reported for another authorization; receipt reuse does not prove a second delivery. No budget is restored.' });
        r.settlementId = settlementId;
      }
      const trusted = receiptTrusted(transaction, r.approvedTerms?.network ?? (record(ctx.requirements) ? ctx.requirements.network : undefined));
      if (ctx.settleResponse?.success === true && !trusted) warnings.push({code:'receipt_unverified',message:'Successful receipt debited; transaction format is unverified, so no observations are learned.'});
      if (r.status === 'spent') return r.key;
      // success is explicit settlement evidence even when a later server hook errors.
      if (ctx.settleResponse?.success === true) {
        lateResolution(r, at, typeof transaction === 'string' ? transaction : undefined);
        removeHold(state, r);
        state.spentAtomic = (atomic(state.spentAtomic) + atomic(r.amount)).toString();
        r.status = 'spent';
        if (trusted && r.tofu !== 'allowed') commitObservation(state, r);
      } else if (active(r) && r.status !== 'unresolved') r.status = 'uncertain';
      return r.key;
    });
    for (const w of warnings) diagnostic(w.code, w.message, key, ctx.settleResponse?.success === true ? 'warn' : 'uncertain');
  };
  const observedResponses = new WeakSet<object>();
  const responseMarkers = new WeakMap<object, () => void>();
  const responseHook = async (ctx: ResponseContext) => {
    responseMarkers.get(ctx)?.();
    if (observedResponses.has(ctx)) return;
    await accountResponse(ctx);
    observedResponses.add(ctx);
  };
  const responseHooks = runtime.paymentResponseHooks;
  const responseCount = Array.isArray(responseHooks) ? responseHooks.length : undefined;
  client.onPaymentResponse(responseHook);
  // Use the actual registered function: instrumentation may wrap our callback.
  const registeredResponse = Array.isArray(responseHooks) && responseCount !== undefined ? responseHooks[responseCount] : undefined;
  const dispatch = runtime.handlePaymentResponse;
  let dispatchWrapped = false;
  if (typeof dispatch === 'function') {
    try {
      runtime.handlePaymentResponse = async function(this: T, ctx: ResponseContext) {
        await accountResponse(ctx);
        observedResponses.add(ctx);
        // Detect short circuits by whether the ordinary guard observer is reached.
        let reached = false;
        const marker = () => { reached = true; };
        // Context-local marker via the observer avoids modifying arrays during concurrent dispatch.
        responseMarkers.set(ctx, marker);
        try {
          return await dispatch.call(this, ctx);
        } finally {
          if (!reached) diagnostic('response_hook_preempted', 'An earlier response hook skipped the guard observer. Accounting ran at dispatch. Register the guard first.');
          responseMarkers.delete(ctx);
        }
      };
      dispatchWrapped = true;
    } catch { /* Try hook ordering below. */ }
  }
  if (!dispatchWrapped && Array.isArray(responseHooks) && registeredResponse && !Object.isFrozen(responseHooks)) {
    const i = responseHooks.indexOf(registeredResponse);
    if (i > 0) {
      responseHooks.splice(i, 1); responseHooks.unshift(registeredResponse);
      diagnostic('response_hook_reordered', 'Guard accounting was moved before earlier response hooks. Register the guard first.');
    }
  } else if (!dispatchWrapped) diagnostic('response_observer_fallback', 'Response dispatch cannot be wrapped. Register the guard first; supply settlementEvidence or recordSettlement for skipped callbacks.', undefined, 'uncertain');

  // Per-client proxies avoid modifying shared signers/schemes. Refresh at every
  // public creation so schemes registered after guard installation are covered.
  const wrappedSchemes = new WeakSet<object>();
  const wrapSchemes = (): boolean => {
    const root = runtime.registeredClientSchemes;
    if (!(root instanceof Map)) return false;
    const walk = (map: Map<unknown, unknown>): boolean => {
      for (const [key, value] of map) {
        if (value instanceof Map) { if (!walk(value)) return false; }
        else if (isObject(value)) {
          if (wrappedSchemes.has(value)) continue;
          const scheme = value as Record<string, unknown>, create = scheme.createPaymentPayload;
          if (typeof create !== 'function') return false;
          const descriptor = Object.getOwnPropertyDescriptor(scheme, 'createPaymentPayload');
          if (descriptor && descriptor.configurable === false && 'value' in descriptor && descriptor.writable === false) return false;
          const proxy = new Proxy(scheme, { get(target, property) {
            if (property === 'createPaymentPayload') return async (...args: unknown[]) => {
              const attempt = attempts.getStore();
              if (attempt) {
                // Hold across arbitrarily slow signing and verify the full quote
                // again at the final scheme boundary before invoking trusted code.
                await store.transaction(state => {
                  reconcile(state, now().getTime());
                  for (const key of attempt.keys) {
                    const r = state.reservations?.[key];
                    if (!r || !active(r) || !attempt.ctx || r.quoteId !== quoteId(attempt.ctx.selectedRequirements, attempt.ctx.paymentRequired)) throw Error('unreserved or changed signing quote');
                    const req=effectiveRequirements(attempt.ctx.selectedRequirements as Terms,attempt.ctx.paymentRequired as Terms);
                    if(Object.values(state.reservations ?? {}).some(other=>cancellationBlocks(other,req))) throw Error(blockMessage('cancel_outcome_unknown'));
                    const bucket = r.status === 'unresolved' ? 'unresolvedAtomic' : 'pendingAtomic';
                    const decision = evaluate(policy, { ...state, [bucket]: (atomic(state[bucket] ?? '0') - atomic(r.amount)).toString() },
                      attempt.ctx.selectedRequirements, attempt.ctx.paymentRequired, attempt.observed, Math.floor(now().getTime() / 1000), urlBinding);
                    if (decision.decision === 'block') throw Error('Payment creation aborted: ' + blockMessage(decision.reasons.join(',')));
                    r.expiresAt = Number.MAX_SAFE_INTEGER;
                    r.signatureState = 'possible';
                  }
                });
                attempt.started = true;
              }
              const result = await create.apply(target, args);
              if (attempt) attempt.produced = true;
              return result;
            };
            const v = Reflect.get(target, property, target);
            return typeof v === 'function' ? v.bind(target) : v;
          } });
          wrappedSchemes.add(proxy); map.set(key, proxy);
        } else return false;
      }
      return true;
    };
    return walk(root);
  };
  const create = runtime.createPaymentPayload;
  if (typeof create === 'function') {
    try {
      runtime.createPaymentPayload = async function(this: T, ...args: unknown[]) {
        let boundary = false;
        try { boundary = wrapSchemes(); }
        catch { diagnostic('creation_observer_fallback', 'Scheme boundary cannot be installed; unsigned exits use TTL and failures remain uncertain.', undefined, 'uncertain'); }
        const attempt: Attempt = { keys: [], boundary, started: false, produced: false, failed: false };
        return attempts.run(attempt, async () => {
          try {
            const result = await create.apply(this, args);
            // Recovery may bypass every after hook; finalize before exposing it.
            if (attempt.ctx && attempt.keys.length) await afterCreation({ ...attempt.ctx, paymentPayload: result });
            return result;
          } catch (error) {
            let noRecovery = false;
            if (attempt.ctx && typeof runtime.getLabeledHooks === 'function') {
              try {
                const pr = attempt.ctx.paymentRequired as Terms;
                const hooks = runtime.getLabeledHooks('onPaymentCreationFailure', pr.x402Version ?? 2, attempt.ctx.selectedRequirements, pr.extensions);
                noRecovery = Array.isArray(hooks) && hooks.length === 1;
              } catch { /* Unknown recovery capability retains the hold. */ }
            }
            await store.transaction(state => {
              // Do not reconcile first: signing may have overrun a hook-only TTL.
              for (const key of attempt.keys) {
                const r = state.reservations?.[key];
                if (!r || !active(r)) continue;
                const unsigned = attempt.boundary && !r.authorizationId && !attempt.produced &&
                  (!attempt.started || (attempt.failed && noRecovery));
                if (unsigned) {
                  removeHold(state, r);
                  r.status = 'released';
                } else if (attempt.started || attempt.produced || r.authorizationId) {
                  if (r.status !== 'unresolved') r.status = 'uncertain';
                  r.signatureState = r.authorizationId ? 'signed' : 'possible';
                  if (!r.authorizationId) r.expiresAt = Number.MAX_SAFE_INTEGER;
                }
              }
            });
            throw error;
          }
        });
      };
    } catch { diagnostic('creation_observer_fallback', 'Public creation cannot be wrapped; unsigned before-hook exits use TTL reconciliation.', undefined, 'uncertain'); }
  }
  return client;
}
