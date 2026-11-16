# Payment policy semantics v3

This is the normative contract for the TypeScript, Python and Go guards. The
schema is `policy.schema.json` (policy spec 1.0, prepared for launch; packages remain 0.9.0 beta). The pure evaluator performs no I/O
and never mutates arguments. Unknown policy keys and invalid policy values block
with `check_error`. Implementations must consume every shared decision vector.

## Input and scope

Caps and expected prices are nonnegative USD decimal strings (preferred), or
numbers whose decimal representation has at most six fractional places. One USD
is 1,000,000 atomic units. Requirements amounts MUST be unsigned decimal strings;
no floating point conversion is permitted. `amount` takes precedence over the v1
`maxAmountRequired` fallback, including an explicitly invalid/null amount.

Effective requirements copy the selected requirements. Only a missing `resource`
key defaults from `paymentRequired.resource`; explicit null remains invalid.
Resource is an HTTP(S) URL string or an object with a URL string. Normalize using
WHATWG URL semantics (absolute URL, normalized scheme/host/default port/path,
no username/password). Origin comparisons include scheme and port. Price keys
are normalized full URLs, including query and fragment; origin keys have no
trailing slash. Policy origin pins must already be normalized. Expected-price
keys must be valid HTTP(S) URLs; configure keys in normalized form.

### Required cross-runtime origin normalization

Use WHATWG HTTP(S) URL parsing and serialization, including UTS46 ToASCII in
**non-transitional** mode with contextual joiner and bidi validation. IDNA2003
(including Python's built-in `str.encode('idna')`) and transitional UTS46 are
not equivalent and MUST NOT be used. In particular, `faß.de` becomes
`xn--fa-hia.de`, never `fass.de`; final sigma `ς.gr` becomes `xn--3xa.gr`,
distinct from sigma `σ.gr` (`xn--4xa.gr`). Capital sharp-s `ẞ.de` becomes
`xn--zca.de`, and `FAẞ.DE` becomes `xn--fa-hia.de`. Apply UTS46 mapping before
Punycode; do not apply Unicode casefold, which loses these distinctions.

ZWJ U+200D and ZWNJ U+200C MUST NOT be deleted. Reject invalid contexts such as
`fa\u200dss.de` and `fa\u200css.de` with `check_error`. Valid contextual forms
in `origin-normalization.json` MUST normalize to their specified A-labels.
Raw joiners in selected resource metadata still trigger the existing `injection`
rule after successful URL normalization; the same URL supplied only as an
observed transport URL does not undergo metadata screening. ASCII A-labels
do not contain joiners and therefore do not trigger that rule.

Lowercase ASCII scheme and host; remove port 443 for HTTPS and port 80 for HTTP;
preserve other ports. Preserve a DNS trailing dot: `https://example.com.` and
`https://example.com` are distinct policy origins. An origin never has a trailing
slash. Serialize an empty HTTP(S) path as `/`. Use normalized full URLs for
price lookup, provider URL binding and the resource field in quote IDs. Legacy
`requirementDigest` continues hashing the unnormalized resource value.

For HTTP(S) special schemes, backslashes in authority/path before the first
`?` or `#` normalize to slashes. Backslashes in the query or fragment remain
literal backslashes: `https://merchant.example/item?q=a\b` serializes unchanged,
while `https://merchant.example/a\b?q=c\d#e\f` serializes as
`https://merchant.example/a/b?q=c\d#e\f`. Do not globally replace backslashes,
including before parsing. A literal query/fragment backslash, `/`, and `%5C`
are distinct full-URL price keys. Shared `backslash-*` normalization/quote
fixtures and `exact-price-*backslash-*` decision fixtures require exact URL
pins (including object resources and challenge-resource fallback) to match
the serialized URL and take precedence over the origin price fallback.

Numeric IPv4 forms are **normalized, not rejected**: `127.1`, `2130706433`,
`0x7f000001`, `0177.0.0.1`, and `127.0.0.1.` all serialize as `127.0.0.1`.
Follow WHATWG IPv4 parsing: 1..4 components; decimal, 0x hexadecimal, or
leading-zero octal; all nonfinal components <=255; the final component must be
less than 256^(5 - component count); expand the final component to the remaining
octets. Remove one final empty component before IPv4 parsing. Invalid numeric
forms such as `09` and `1.2.3.999` MUST fail with `check_error`, never fall back
to a DNS hostname. A numeric-looking final label triggers the WHATWG IPv4 parser.

Every valid entry in `origin-normalization.json` is REQUIRED for lanes C/D:
normalize its input to exactly `expected.url` and `expected.origin`. Null expected
means URL parse failure; quote-ID computation must fail and evaluation must yield
only `check_error`. Consume the associated decision and quote-ID fixtures as well.
Explicit `payToPins` keys MUST already equal their serialized HTTP(S) origin:
Unicode, uppercase, default-port and short/numeric IPv4 aliases in policy keys
are `check_error`, rather than silently normalized configuration. Normalized
A-label/dotted-decimal keys match equivalent raw resource URLs. Resource
object `.url` and challenge-resource fallback normalize identically to strings.
Outside these required forms, a port unable to reproduce WHATWG normalization
MUST fail closed with `check_error`, never accept a divergent origin or ID.

Scheme, network, asset and payTo must be nonempty strings. Network syntax is
`[a-z0-9-]{3,8}:[a-zA-Z0-9_-]{1,32}`. `maxTimeoutSeconds` must be a positive safe
integer. `extra`, if non-null, must be an object. EVM asset/payTo must be 20-byte
hex addresses; Solana addresses must base58-decode to exactly 32 bytes. These
structural failures yield only `malformed_requirements`. Invalid amounts, URLs,
policies, corrupt state arithmetic or thrown checks yield only `check_error`.

Only the `exact` scheme is supported. Other well-formed schemes produce
`scheme_not_supported`. Supported network families are `eip155` and `solana`.
A network is supported when it is in the built-in registry OR explicitly keyed
in `allowedAssets`, and it belongs to a supported family; otherwise produce
`network_not_supported`. A custom asset list never enables an unknown family.
Omitted `allowedNetworks` imposes no further restriction. An empty list permits
nothing. An explicit `allowedAssets` map REPLACES the built-in asset allowlist
(but does not remove network recognition). Empty maps/lists permit no assets.
Entries assert six-decimal USDC identity; they are not arbitrary token pricing.
EVM comparisons ignore case; all other addresses preserve case.

The existing repository USDC identities are retained without unverified additions:

| Network | USDC asset |
| --- | --- |
| eip155:1 | 0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48 |
| eip155:8453 | 0x833589fcd6edb6e08f4c7c32d4f71b54bda02913 |
| eip155:84532 | 0x036cbd53842c5426634e7929541ec2318f3dcf7e |
| solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp | EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v |
| solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1 | 4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU |

## Decision rules and order

For structurally valid inputs, collect ALL applicable reasons in this exact order:

1. `max_per_call`: cost strictly exceeds `maxPerCallUsd`.
2. `max_daily`: cost + current UTC-day spent + pending + unresolved strictly exceeds `maxDailyUsd`.
3. `scheme_not_supported`: scheme is not exact.
   Then `payment_flow_not_supported` if an explicit `extra.paymentFlow` is not `authorization`.
4. `network_not_supported`: network/family has no support as defined above.
5. `network_not_allowed`: an explicit network allowlist excludes this network.
6. `asset_not_allowed`: effective asset allowlist excludes the quoted asset.
7. `resource_origin_mismatch`: an optional transport-observed URL has an origin different from the asserted effective resource.
8. `payto_drift`: explicit origin pin (takes precedence) or stored/pending candidate pin differs from payTo.
9. `expected_price_exceeded`: cost exceeds `expectedPriceUsd[fullURL]`, falling back to `[origin]`. This is an upper bound: equality and decreases pass.
10. `price_drift`: upward cost exceeds last observed price by more than `maxPriceDriftPercent`.
11. `price_drift_multiple`: cost exceeds last observed price times `maxPriceDriftMultiple`.
12. `injection`: screened metadata matches the patterns below.
13. `sanctioned_address`: payTo matches `sanctionedAddresses`.
14. `asset_decimals_mismatch`: selected `extra.decimals` is present and is not the JSON number 6 (including null, strings and booleans).
15. `authorization_window_too_long`: advertised timeout or optional validity exceeds the authorization limit below. Emit once.
16. `authorization_expired`: quoted `extra.validBefore <= nowSeconds`.
17. `authorization_not_yet_valid`: quoted `extra.validAfter > nowSeconds + authorizationClockSkewSeconds`.
18. `authorization_window_invalid`: both quoted validity fields exist and `validBefore <= validAfter`.
19. `siwx_origin_mismatch`: declared `sign-in-with-x` domain or URI conflicts with the observed origin (asserted resource origin when transport observation is unavailable).

Omitted caps impose no cap. Percentages and multiples are nonnegative numbers
with at most four decimal places, checked even without history. Let P/M be their
exact decimal value times 10,000. Percent blocks iff
`cost * 1,000,000 > previous * (1,000,000 + P)`. Multiple blocks iff
`cost * 10,000 > previous * M`. Equality passes. Both rules may emit reasons.
A positive cost over a zero baseline blocks; zero over zero passes. No history
means no drift check. Expected prices apply even without history, so a $0.01
pin blocks a $0.10 quote below the SDK's default $1 cap.

Metadata recursively screens keys and string values in payment-required
`description`, `extra`, `extensions`, `error`, `resource`, and effective selected
`description`, `extra`, `resource`. Patterns are case insensitive `ignore\s+(?:all\s+)?previous\s+instructions`,
`you\s+must\s+pay`, `system\s+prompt`, plus controls U+0000..0008, 000B..000C,
000E..001F, 007F, 00AD, 034F, 061C, 180E, 200B..200F, 202A..202E,
2060..206F, FEFF. This is conservative metadata screening, not comprehensive
prompt injection detection.

`maxAuthorizationSeconds` defaults to 300 and must be a positive safe integer;
`authorizationClockSkewSeconds` defaults to 30 and must be a nonnegative safe
integer. Timeout equality passes. Optional selected `extra.validBefore` and
`extra.validAfter` are scheme metadata (not standard x402 core quote fields).
When present they MUST be unsigned decimal epoch-second strings whose conversion
to milliseconds is safe; otherwise return only `malformed_requirements`.
An evaluator call containing either field MUST supply a nonnegative safe integer
`nowSeconds` (sixth TS argument; fixture field `nowSeconds`); missing/invalid
clock yields only `check_error`. Guard calls supply their injected clock.
The window is too long if the advertised timeout exceeds the maximum, or
`validBefore > nowSeconds + maximum`, or both validity fields exist,
`validAfter != 0`, and `validBefore - validAfter > maximum`. Zero validAfter
is the common EVM sentinel and does not imply a lifetime since Unix epoch.
Expiration has no grace period; equality is expired. Future-validAfter tolerance
does not extend validBefore or the maximum lifetime. Checks use exact integer
comparisons. These are pre-sign checks on advertised terms; opaque/trusted
scheme code can produce other authorizations and still requires its own signer
policy. Unknown payload validity never implies a refundable timeout.

For SIWx, `domain` when present must equal the trusted URL's normalized `host`
(including a nondefault port); `uri` when present must be a valid HTTP(S) URL
without credentials and have the same origin. Malformed/conflicting values
produce `siwx_origin_mismatch` once. The guard conservatively refuses the
payment before signing. This screens a declared authentication challenge; it
does not prove that an installed SIWx signer enforces its own audience binding.

Hook-only singleton reasons are `resource_url_missing` (strict observed-URL mode),
`reservation_conflict` (duplicate reserve key), `provider_invalid`,
`provider_terms_mismatch`, `provider_url_mismatch`, `provider_stale`,
`provider_nonce_mismatch`, `provider_replay`, `provider_block`, `provider_error`.
Local evaluation precedes provider evaluation; the first failed provider stage
returns one reason. All blocks return the SDK's `{abort:true, reason}` with
ordered codes with each code followed by its one-line fix from `reasons.json`. Runtime/store failures before signing return
`check_error`. Do not turn callback/store failures after signing into refunds.

## Transport binding, immutability, and observations

The observed URL MUST originate from the actual transport, not the server's
resource. `captureRequestUrl(httpClient)` registers an HTTP `onPaymentRequired`
hook receiving `{paymentRequired, requestUrl}`; pass the returned `ObservedUrls`
as guard `observedUrls`. Register it before hooks that return headers (first
headers short circuit later HTTP hooks). Captures are challenge-object scoped,
so concurrent requests do not share a mutable global URL. A conflicting capture
on the same object throws. Transports cloning challenges must supply explicit
`requestUrl` in creation context or via the guard option/function.

Observed URL priority is creation context, capture, then configured option.
If multiple sources disagree in origin, block. `requireObservedUrl: true` blocks
absence by default; explicit false permits core-only clients with a documented lack of
independent request binding. `urlBinding: 'origin' | 'path' | 'exact'` (Python:
keyword-only `url_binding`) defaults to `'path'`. Unknown values MUST be rejected
at installation; pure evaluation fails closed with `check_error`. Path mode
requires origin and path equality and query equality whenever the resource
contains `?`; exact mode always requires query equality. Origin mode is the
explicit compatibility opt-out. Normalize with the existing HTTP(S) URL parser:
dot segments resolve, trailing slashes remain significant, and percent-escape
hex case is normalized for binding. Preserve query order/encoding; ignore
fragments. Compare the query text, so an empty query equals an absent query.
Emit `resource_path_mismatch` immediately after `resource_origin_mismatch` in
the ordered reasons, only when origins match and the bound path/query differs.
Transport redirects must report the actual challenged URL. Method and body are
NOT bound. URL equality does not prove delivery or settlement truth.

Pure TS evaluation accepts `urlBinding` as its seventh argument after
`nowSeconds`; Python accepts keyword-only `url_binding`. Decision vectors carry
`urlBinding` outside the policy. Both language runners MUST replay it.

Freeze the creation context, selected terms, challenge metadata, and created
payload recursively. Later hooks cannot mutate an approved quote. Configuration
is snapshotted at guard installation. Hooks/signers are trusted application code;
replacing the client, recovery behavior or signing key can bypass enforcement.
There is no universal final pre-sign hook after arbitrary SDK callbacks.
Where available, wrap the public creation call AND the selected scheme's
creation boundary per client. Correlate each invocation independently (including
concurrent calls using the same requirements object), verify the full approved
quote at that boundary and hold indefinitely while signing is in progress.
Never mutate a shared signer to install a per-client boundary. TS uses feature
detection of the SDK's per-client scheme registry; SDK private layouts are an
integration boundary tested by the compatibility matrix. Hook-only integration remains
the fallback if either boundary cannot be installed. Do not claim immediate
unsigned cleanup for that fallback.

Explicit pins always take precedence. `tofu` defaults to `settlement`: commit a
payee pin AND price observation only on explicit successful receipts with a
transaction ID well-formed for the approved requirements network (see below).
A failed/blocked first quote never poisons either history. Active first-payment
candidates lock their bound resource's payee until released/spent to prevent concurrent
first-use rotation, without committing a permanent pin. `tofu: "allowed"` opts
into legacy quote-time pin AND price commits after all local/provider checks
and atomic reservation succeed. `tofu: "off"` disables new automatic payee pins;
explicit/existing pins and settled price observations still apply. A committed
pin is never overwritten by a concurrent observation. Price history follows the
order of successful observations. Explicit caller updates may replace pins.

## Reservation ledger and lifecycle

State adds `reservations` (map) and `providerNonces` (nonce -> expiry epoch ms) to
`{day, spentAtomic, pendingAtomic, unresolvedAtomic, payToPins, prices}`. Each reservation contains
`key, quoteId, amount, expiresAt, status, url, payTo, tofu` and optional
`authorizationId` and `settlementId`. Timestamps are safe integer epoch milliseconds. Amounts remain
unsigned decimal strings. Do not prune terminal reservation IDs while duplicate
callbacks are possible; the reference store retains them indefinitely. All
writers use a store scoped to one payer. Guard restarts reuse that store.

A quote ID is `quote:v2:` plus lowercase SHA-256 of canonical JSON of the entire
effective selected requirements, with `resource` replaced by its normalized URL
string and `amount` replaced by its atomic string. Other fields are retained,
including v1 `maxAmountRequired` if present. A unique reservation key appends
`:` and a random UUID. Repeated identical quotes are distinct attempts.
Authorization ID is `auth:v2:` plus lowercase SHA-256 of canonical JSON of the
entire created payload. For both IDs, omit undefined object properties and map
undefined array slots/holes to null, matching JSON wire serialization. In
particular, official SDK own `extensions: undefined` is equivalent to absence.
This normalization is ONLY for quote/authorization IDs; the legacy digest and
signed projection retain their strict canonical input contract.
Identity weak maps are fast paths, never the sole keys. A requirements identity
cannot redirect a response to a reservation already bound to another authorization.
Callbacks first match durable authorization ID, then a unique active unbound
quote (or local identity). Ambiguous matches throw and keep funds held. Unknown
responses throw, never invent an unreserved debit/refund. Recovery's first
callback persists its authorization ID before terminal transition.

Transitions are conservative:

| Event | Transition/accounting |
| --- | --- |
| Allowed before hook | Create `reserved`, add cost to pending; initial expiry now + maxTimeoutSeconds * 1000. |
| Later before hook abort/throw/frozen-quote mutation | If public creation exit plus scheme boundary proves signing never started, release immediately. Without that proof retain a possibly signed hold, including after TTL. |
| After creation | Bind authorization ID, `reserved` -> `uncertain`, keep pending. EVM payload.payload.authorization.validBefore (decimal epoch seconds) gives expiry; unknown/invalid validity retains an indefinite hold. |
| Scheme/signer throws before returning any payload, no recovery hooks | With observed public and scheme boundaries AND the guard failure observer, release immediately. This assumes trusted scheme/signer code does not leak a hidden authorization before rejecting. |
| Creation failure with a possible payload, recovery capability or unknown boundary | Keep `uncertain`. If no bound authorization exists, hold indefinitely. A scheme returning a payload before an after-hook throws is positive evidence that a payload may exist. Recovery returning a payload bypasses after hooks; the public wrapper MUST bind/freeze that payload before exposing it. |
| Malformed created EVM validBefore | Reject creation after signing, retain a bound indefinite uncertain hold. Missing/opaque validity also holds indefinitely but need not reject creation. |
| Paid fetch rejection, v1 callback bypass, skipped response observer | Keep occupied until trusted final evidence; expiry alone never proves no debit. |
| Missing receipt, timeout, settlement_pending, success:false (even without tx), error retaining transaction | `uncertain`, keep pending. None proves no debit. |
| settleResponse.success === true | Any error alongside it does not negate evidence. Subtract its pending OR unresolved bucket once, add cost to today's spent once, mark `spent`. Commit observations only when the transaction format passes the receipt-trust check; otherwise emit `receipt_unverified`. |
| Validity expiry, signed or possibly signed | Default: pending -> `unresolved`, transfer cost to unresolved; no refund or observation commit. Already unresolved stays occupied. |
| Validity expiry, provably unsigned | -> `released`, subtract its hold once. |
| UTC day advances, signed or possibly signed active hold | Transfer pending -> unresolved even when validity extends into the new day; preserve all previously unresolved amounts. |
| Caller-supplied final no-debit evidence | Active -> `released`, subtract its pending OR unresolved bucket once. Reject negative evidence retaining a transaction. |
| Late successful evidence after release | -> `spent`, add once without subtracting pending again. |
| Duplicate successful evidence | No change (including after process restart and UTC rollover). |

Register the guard first. Response accounting MUST run before application hooks
that can short circuit. Wrap the public response dispatcher where possible;
otherwise hoist the actual registered guard hook ahead of existing hooks if
the client exposes a mutable list. Preserve other hooks' return values and
exceptions. Emit `response_hook_preempted` when another hook bypasses the ordinary
guard observer, even though dispatch-boundary accounting has already run;
`response_hook_reordered` diagnoses hoisting. When neither technique is
available, emit `response_observer_fallback`, bind returned authorizations at
creation exit, and reconcile trusted settlement evidence before checking the
next call's budget. TS accepts `Options.settlementEvidence(reservation, payload)`;
the payload can be unavailable after restart. Evidence must carry the same
authorization ID. `recordSettlement` remains the explicit reconciliation API.
No evidence means keep the hold under the documented validity-expiry policy.
Do not fabricate settlement evidence from creation success or a recovery flag.

Response diagnostics use `{code, outcome: "warn"|"uncertain", message,
reservationKey?}` through `Options.onDiagnostic`, defaulting to `console.warn`.
Logger exceptions never affect accounting. Emit `paid_empty` on a successful
HTTP status with observed zero body bytes, `payment_reasked` on a paid HTTP 402
or new payment challenge, `settlement_pending` on that explicit receipt/challenge
error, and `settlement_replay` when a nonempty settlement transaction has already
been reported for another authorization on the same requirements network.
Persist `settlementId = network + ":" + transaction` for restart-safe detection;
transaction strings compare exactly. A duplicate callback for the SAME
authorization is not a replay. Diagnostics do not restore budget. Missing or
pending settlement remains uncertain; explicit successful settlement still
counts spend, including empty delivery and reused transaction IDs. Transaction
reuse can represent batching, so it is a warning, not proof of no second debit.
Neither successful settlement nor a nonempty body proves useful delivery.

Transport observations are independent of receipt success: pass `status` and
`bodyBytes` on response context. `captureRequestUrl` additionally captures status
and a valid content-length from `processPaymentResult` where writable, without
consuming a body. Absent body length remains unknown; chunked empty bodies require
a transport that measures the body and supplies `bodyBytes: 0`. The core SDK's
receipt-only hook cannot establish emptiness. Adapters must forward diagnostics
to their event/UI consumers; stderr warnings alone do not create Gauntlet warning
events. No protocol or scorer exceptions may be used to hide that limitation.

`reconcileReservations(store, now)` performs explicit expiry/day reconciliation;
every hook/store reserve also reconciles under lock. No background timer is
required; the next call reconciles stale holds. Equality at expiry is expired.
UTC midnight resets only spent; it never refunds any occupied hold. Settlement counts on its evidence
observation day. An indefinite hold uses JavaScript MAX_SAFE_INTEGER
(9007199254740991); it requires trusted final evidence via
`recordSettlement(store, keyOrAuthorizationId, {final:true, success, transaction?}, now)`.
In particular, Solana block-height validity is not inferred from wall-clock
requirement timeouts. Negative evidence is an explicit trusted-caller boundary,
not an interpretation of arbitrary server errors. A final no-debit record can
later be superseded by positive evidence, conservatively counting a debit.

Authorization expiry limits future use; it cannot establish that an already
submitted authorization never settled. **Default: SIGNED and POSSIBLY SIGNED
reservations remain occupied after validBefore until trusted debit or definitive
no-debit evidence arrives.** A merchant can settle just before expiry and omit
the receipt. Expiration, HTTP failure, an absent receipt, and a provider's generic
risk verdict are never definitive no-debit evidence.

`releaseUnresolvedAfterExpiry` is a boolean policy flag, **default false**. True
explicitly opts into weaker accounting: known expiry may release signed/possibly
signed amounts without no-debit evidence. **WARNING: a merchant withholding
receipts can then exceed maxDailyUsd through repeated authorizations.** Unknown
validity still holds indefinitely. Expiry-only release requires a bound
authorization ID and its observed validity expiry; a creation TTL with no
observed authorization cannot release a possibly signed hold even with this flag.
Persist the flag on each reservation at
creation; a different guard/policy using the same store MUST NOT weaken earlier
reservations. Legacy records without the flag use false. A truly unsigned
reservation still releases immediately on proven unsigned exit, or at its
creation TTL if no signing was possible. TTL alone is never proof of unsigned
status. Hook-only integrations without signing-boundary observation retain
possibly signed holds even if an after hook never ran.

Accounting uses three disjoint unsigned-decimal totals. `spentAtomic` is debit
evidence observed on the current ledger UTC day; `pendingAtomic` is active holds
not yet carried to unresolved; `unresolvedAtomic` is unresolved holds carried
across expiry or days. The cap is always `cost + spent + pending + unresolved`.
When the day advances, reset only spent; move every pending signed/possibly
signed reservation to unresolved exactly once. Proven unsigned holds remain
pending until released or signing starts. Already unresolved amounts never reset
or transfer again on subsequent days. A hold occupies exactly one bucket.
Unknown legacy pending/unresolved totals without records remain occupied.

Persist reservation `signatureState` as `unsigned`, `possible`, or `signed`;
omission means possible (fail closed). Only trusted signing-boundary observation
can assert unsigned. Before invoking signer code, change unsigned -> possible
and extend its TTL indefinitely while signing. After observing a payload, bind
its authorization ID and mark signed. Presence of an authorization ID overrides
any unsigned marker. `status: unresolved` is active for cap and candidate-payee
pinning purposes, and carries `reason: prior_day_unresolved` when day rollover
caused the transfer, otherwise `authorization_expired_unresolved`. Day rollover
takes precedence if both conditions apply; retain the original reason thereafter.
These are durable reservation reason codes, not additional evaluator reasons;
budget blocks still use `max_daily`. Terminal transitions clear the reason.

To avoid permanently blocked ledgers, integrations MUST expose inspection and
trusted resolution. TS exports `listUnresolvedReservations(store, now?)`, which
reconciles under lock and returns detached unresolved records with key, amount,
authorization ID (if known), URL, expiry and reason; and
`resolveReservation(store, keyOrAuthorizationId, 'debited'|'not_debited', evidence, now?)`.
Equivalent language-native store methods/APIs are permitted. `debited` subtracts
the hold and adds the amount once to spent on the evidence observation day;
`not_debited` subtracts the hold without adding spend, asserting definitive no
historical debit. Repeating the same outcome is idempotent; conflicting
outcomes throw except late success. No-debit never reverses an already recorded debit. Late positive evidence supersedes a previous release
and counts once. Positive evidence commits TOFU/prices under the reservation's
original mode; no-debit never commits observations. IDs survive resolution and
restart for deduplication. Resolution may also target pending holds. Evidence
must come from a trusted operator or authenticated provider/chain lookup with
authorization identity and finality; restrict these APIs accordingly. Existing
`recordSettlement` and `Options.settlementEvidence` are trusted evidence APIs;
the latter consumes explicit positive receipt evidence, not generic timeout
claims. No automatic network evidence lookup is implied.

## Atomic stores

`Store.transaction(update)` must serialize synchronous read-modify-write updates
across EVERY guard/process using the same payer ledger. Commit every state field
or none. `Store.reserve(key, amount, ttl, options)` is atomic: reconcile at
an injected clock sampled INSIDE the locked transaction (epoch ms), reject duplicate keys, run synchronous
`options.check(snapshot)` (including cap and nonce checks) inside the lock,
return a block without inserting if denied, otherwise run `options.commit`,
insert `reserved` with the supplied metadata and expiry `now + ttl`, and increment
pending in the SAME commit. TTL is a positive safe integer milliseconds. A
blocked reserve may persist reconciliation, but not observations/nonces/new
reservations. Exceptions roll back the entire transaction.

TS `ReserveOptions.now` accepts `() => epochMilliseconds` (required for injected
live guard clocks), or a fixed number for explicit snapshots. The guard MUST
pass the callable without sampling before waiting for the lock. MemoryStore
applies the same transaction-time sampling contract. Other reconciliation and
evidence APIs accept a Date or `() => Date`; their default live clock and supplied
callables are sampled inside the transaction. Reject an invalid ledger date or
any `sampledDay < ledger.day` transition before mutations; runtime guard blocks
with `check_error`. Never roll the ledger day or current-day spent backward due
to an old snapshot/clock rollback. Only a strictly forward day transition resets
daily spent. Initializing a missing day preserves preexisting totals. The lock
must cover reading the ledger, clock sampling, reconciliation, decision and commit.

Snapshot `get`/`set` are for inspection/administrative initialization, not atomic
payment accounting. Old get/set-only stores fail closed and must be upgraded.
Existing nonzero pending totals without reservation records remain conservatively
held (no automatic migration refund).

`MemoryStore` is single-process and non-durable; separate instances are separate
ledgers. `FileStore(path)` coordinates instances/workers/processes using atomic
lock-directory creation, writes/fsyncs a unique temp file, then atomically renames
it over the ledger under lock. Readers see old or new complete JSON. Default
lock timeout is 5s and fails closed. A crash-held lock requires explicit operator
recovery after ensuring its writer stopped; no unsafe lease stealing. Corrupt
JSON fails closed. Numeric ledger totals, invalid reservation records, and a
pending total below the sum of active records fail closed before reconciliation.
This assumes a trusted local filesystem and directory;
symlink attacks, NFS/distributed locking and power-loss directory durability are
outside the guarantee. Tests exercise independent instances and isolated worker
threads; this Windows sandbox blocks spawning child processes.

## Provider results and signed bytes

Providers are optional. The guard sends the normalized URL, exact effective
requirements, and a fresh challenge `{nonce, now, maxAgeSeconds?}`; `now` is Unix
seconds. Every result must have verdict allow/caution/block, matching `url`,
matching `terms_digests` including `requirementDigest(effective)`, an exactly
matching challenge `nonce`, and nonnegative safe integer `issuedAt <= now`.
Require safe integer `expiresAt > issuedAt`, OR an explicit positive integer
`providerMaxAgeSeconds`/adapter `maxAgeSeconds`. Effective expiry is the minimum
of provided expiresAt and issuedAt + maxAge when both apply. `now >= expiry`
is stale. Missing freshness/nonce/URL/digest is a validation failure. Consume
nonce atomically with an allowed reservation and retain it through effective
expiry. Reuse of a consumed nonce blocks with `provider_replay`.
Expiry converted to milliseconds must also fit a safe integer. A provider's
explicit `maxAgeSeconds` is the fallback when guard `providerMaxAgeSeconds` is
omitted. Guard configuration takes precedence, and challenges are immutable.

Validation order: result shape/verdict; terms digest; URL; freshness; nonce;
then block verdict; then atomic replay check. `caution` is allowed. Provider
outages may be allowed explicitly by `onProviderError: "allow"`; invalid returned
results and `ProviderValidationError` NEVER fail open. Custom provider adapters
are responsible for authenticating their results; the guard enforces freshness
and quote binding regardless. Signed does not mean truthful risk/settlement.

The `Provider` interface accepts any signed audit provider; a reference signed
provider lives in the tests.
Provider authors use the spec sub-entry and authenticate their results themselves.
`resultPayload` includes issuedAt, expiresAt and nonce when present. Other signed
fields remain request_id, url, verdict, risk, deduplicated sorted codes,
engine_version, data_version, ts=signed_at, optional terms hash, terms_digests,
audited_at, billing and key_id; see result-payloads.json for exact bytes.

Legacy `requirementDigest` remains `v2:` + SHA-256 of canonical JSON fields
scheme, network, asset, payTo, resource, maxTimeoutSeconds, extra (missing/null as
null), plus amount converted to string with v1 fallback. It retains Python
conversion of null/booleans to None/True/False for parity fixtures, although these
are rejected as payment amounts. Canonical JSON sorts keys by Unicode codepoint,
uses no whitespace, escapes non-ASCII as lowercase UTF-16 escapes, and rejects
unsafe integer numbers. Decimal lexical forms must be strings across runtimes;
JavaScript cannot preserve 1 versus 1.0 after parsing. Existing Python float
notation constraints remain, including scientific notation below 1e-4 and padded
exponents. These bytes are not a general RFC 8785 implementation.

Run `python tools/gen_policy_vectors.py` to regenerate; `--check` verifies ALL
fixture files against the generator. Decisions include optional `observedUrl`.
Quote IDs and signed freshness projections have separate fixtures. Lifecycle
and store behavior are tested in the clearly named upstream-order double suite;
lane B's real SDK harness supplies version-specific integration evidence.

## Semantics v3

- Persist each reservation's `tofu` mode at creation. Response hooks, trusted
  `recordSettlement`/resolution and evidence lookup MUST use that persisted mode
  for both the commit condition and observation contents, even after restart
  under a different policy. Missing legacy modes migrate to `settlement`.
  `settlement` commits payee and price on successful evidence; `allowed` commits
  both at reservation and does not overwrite them on later evidence; `off`
  commits only price on successful evidence. Current policy cannot change the
  treatment of an earlier reservation; no-debit evidence commits neither.
- Extend shared URL/quote and exact-price-pin vectors with HTTP(S) backslashes:
  normalize authority/path separators while preserving query/fragment backslashes
  and their distinction from slashes and percent-encoded backslashes.
- Sample injected clocks after acquiring the ledger lock, including reservation
  and evidence APIs; reject backward ledger days without changing any totals.
  Preserve existing spend when initializing an undated ledger.
- Change the normative default to keep signed/possibly signed authorizations
  occupied after expiry. Add schema revision 0.4's explicit unsafe
  `releaseUnresolvedAfterExpiry: false` default and per-reservation snapshot.
  Release proven unsigned exits immediately as before.
- Add disjoint unresolved accounting carried across UTC days, durable reason
  codes, detached inspection and trusted debited/not_debited resolution APIs.
  Count spent + pending + unresolved in every daily-cap decision; deduplicate
  resolutions and late positive evidence across restarts.
- Require non-transitional UTS46/WHATWG origin handling and shared origin,
  observed-origin, payee-pin and quote-ID vectors for deviation characters,
  contextual joiners, host case, trailing dots, ports and numeric IPv4.

## Semantics v2 (historical changes; v3 supersedes expiry/TTL defaults)

- Replace response-error refunds with reserved/spent/released/uncertain accounting;
  pending/missing/timeout/transaction-bearing errors retain budget.
- Add public creation and per-client scheme boundaries: immediately release proven
  unsigned later-before aborts/throws/frozen-quote mutations and signer failures
  without recovery. Hold across signing, bind recovered payloads at public return,
  and retain uncertainty whenever payload creation/recovery is possible. Keep
  hook-only TTL reconciliation as a capability fallback.
- Run response accounting at public dispatch before short-circuiting recovery hooks;
  hoist hooks where possible, diagnose pre-emption and document register-first.
  Reconcile trusted evidence on the next creation when dispatch cannot be observed.
- Add default 300-second authorization maximum and 30-second future-start tolerance,
  quoted validity checks, six-decimal metadata consistency, expanded instruction
  screening and SIWx audience checks with ordered reason codes (schema revision 0.3).
- Add paid-empty/re-ask/pending/reused-transaction diagnostics; preserve occupied
  budget, distinguish transport delivery evidence from receipts and persist receipt
  reuse detection. Unknown/malformed payload validity keeps an indefinite hold;
  malformed created EVM validity rejects creation without refunding the signature.
- Persist full selected-quote IDs, authorization IDs and terminal deduplication;
  stop relying solely on object identity; reject ambiguous callback attribution.
- Normalize optional undefined SDK fields to JSON wire behavior for IDs; validate
  against own extensions:undefined payloads from SDK 2.23, 2.28 and 2.30. Reject
  response identity fallbacks when the authorization differs from its bound ID.
- Freeze approved contexts/terms/payloads and snapshot policy configuration.
- Add optional observed transport URL binding, strict missing-URL mode and HTTP capture.
- Default TOFU and price commits to successful evidence; add allowed/off modes,
  temporary candidate payee locks and non-overwriting settled pins.
- Require provider freshness, challenge nonce, exact quote/URL binding and atomic replay
  tracking; include freshness/nonce in signed projection and GET challenge parameters.
- Add per-origin/full-resource expected-price ceilings and exact price-drift multiples.
- Require atomic transaction/reserve store contracts; add durable file store and
  fail-closed lock/corruption behavior; retain existing nonzero legacy pending totals.
- Add explicit unsupported scheme/network reasons; retain verified-in-repo USDC list
  and configurable assets without inventing chain addresses.
- Preserve midnight pending accounting, add late-success evidence accounting and
  trusted explicit final-evidence reconciliation; deduplicate across guard restarts.
- Replace the single-callback fake client with sequential upstream-order double,
  including recovery short circuits, before-hook fail-closed errors, paid transport
  rejection and v1 response bypass. Narrow optional core peer to >=2.23.0 <3;
  this declares an API floor, not a claim that every version was integration-tested.

## Answers to lane questions

These decisions supersede conflicting round-1/round-2 lifecycle text. Lanes C and
D must re-sync revision 0.4, all decision/quote/origin vectors, transaction-time
clocks, signature-state tracking, unresolved carry and trusted resolution, plus
the existing boundary cleanup, recovery, response ordering and diagnostics.

1. **C1 / D2 — Observable unsigned exit:** adopt public creation plus per-client
   scheme boundaries as the stronger integration. Release immediately when the
   call exits before signing starts. A throwing signer/scheme releases only when
   no payload returned, the failure was observed, and recovery is known absent.
   Unknown recovery capability, hidden/possible payloads and after-hook failures
   retain uncertainty. Hook-only use cannot assert unsigned from TTL alone.
   Raw calls bypassing a port's required wrapper must not claim these guarantees.
2. **C2 — SDK abort types:** `{abort:true, reason}` denotes behavior. Use the
   official language-native abort type (including Python `AbortResult`) with ordered reason codes and their one-line fixes.
3. **C3 — Invalid authorization validity:** choose fail-closed creation after
   malformed EVM validBefore, retaining its authorization ID and indefinite hold.
   Missing/opaque validity holds indefinitely without requiring a creation error.
   Neither choice treats an already-created signature as undone. Python must
   distinguish malformed present EVM validity from absent/opaque validity.
4. **C4 / D1 — Mutation and enrichment:** validate the full approved quote at the
   final scheme boundary when the runtime cannot freeze SDK maps. Detach maps
   and reject changed terms before signing; a post-sign check alone cannot claim
   prevention. Retain budget if a signature may exist. Trusted extension
   enrichment must finish before the guard's final payload observation/hash and
   before public return. SDKs enriching later need an explicit outer finalization
   adapter that freezes or detaches the final wire payload and binds its ID.
   No automatic rehash/rebinding of an already exposed authorization is allowed.
5. **C5 / D6 — URL edge forms:** WHATWG normalization remains normative for
   accepted URLs. The v3 required normalization table and associated decision,
   pin and quote vectors MUST match in every port, including non-transitional
   IDNA and numeric IPv4. Outside those required forms, fail with `check_error`
   if equivalence cannot be provided. Never accept a divergent origin/key.
6. **C6 / D5 — Runtime defaults and stores:** IDs describe the finalized JSON
   wire payload/selected quote, not every internal model default. Omit undefined
   object fields and serialize undefined array slots as null. Preserve wire null
   and empty objects; do not equate them with absence. SDKs emitting different
   wire defaults intentionally have different IDs. Cross-runtime ledger migration
   and shared file-lock interoperability are not guaranteed. `Store.Update` is a
   valid equivalent to atomic `transaction`; wire reservation fields remain shared.
7. **D3 — Transport scope:** observed URLs must come from the actual challenged
   request; request-scoped adapters are valid. V1/redirect/auth/recovery support
   is a declared integration capability, not compulsory transparent fallback.
   Refuse unsupported flows before signing. Implemented recovery must finalize
   returned payloads and account before response hooks can short circuit.
8. **D4 — SDK versions:** source inspection is not compiled/tested compatibility.
   Record exact compiled versions and adapter signatures; an unavailable latest
   lookup does not establish what latest is. No network lookup is needed to adopt
   these semantics.
9. **D7 — Expiry:** change the default to evidence-based release. Known
   authorization expiry releases holds only with per-reservation opt-in
   `releaseUnresolvedAfterExpiry: true`. The v3 default supersedes that tradeoff:
   signed/possibly signed holds survive expiry and UTC rollover in unresolved
   until trusted debit/no-debit evidence. Unknown validity never times out.
   Expose inspection/reasons and resolution; late success counts once.

## API freeze: policy spec 1.0 (prepared for launch)

Reason codes v1 are the ordered evaluator and hook codes listed above, plus
`malformed_requirements` and `check_error`. The generated `reasons.json` contains
code, meaning and fix. Adding a code after 1.0 is minor; removing or renaming is major.
The generator checks the catalogue and packaged formatter copies with `--check`.
Vectors carry `specVersion: "1.0"`.

Guard observed-URL enforcement defaults to true; only explicit core-only opt-out
permits no capture. The pure evaluator still accepts an optional observed URL.
Default provider errors block. TOFU settlement learns from successful receipts
only with a network-format-valid transaction ID;
allowed may pin a failed quote; off disables new identity pins. Expiry never
proves no historical debit; unsafe expiry release defaults to false.

Stored state uses `schemaVersion: 1`. Missing means 1, written on next commit;
future versions throw before mutation and the guard blocks. No guessing migrations.
Resolution requires evidence `{source: 'operator'|'chain'|'facilitator', note:
nonblank string, transaction?: string}`. Store the latest `resolution` with
outcome, source, note, optional transaction, and epoch-millisecond `at`; preserve
all entries in `resolutions`. Same-outcome re-resolution is a no-op. A conflicting
outcome throws except late success following not_debited, which debits exactly
once, retains both records, and survives restart. This supersedes earlier text
that allowed a no-debit repeat after a debit. The caller is the trust boundary;
no authentication is supplied. See `docs/holds.md`.

The `Provider` interface accepts any signed audit provider; a reference signed
provider lives in the tests. Main entries exclude Python DurableStore. Provider
canonicalization helpers live in `x402-warden/spec` / `x402_warden.spec`.
Python guard options after policy are keyword-only.

## Upstream errors and lifecycle phases

`before_verify_hook_error` and `before_settle_hook_error` are upstream SDK codes,
not local policy denials. The reason catalogue marks them `category: upstream`.
2.30 verify returns isValid=false/invalidReason; settle throws SettleError(400)
with errorReason and an empty transaction. Both occur after the client signed.
Store upstreamError {code, phase, at} separately from local policy reasons.
A failure code alone never releases signed capacity. Only a proven pre-sign
exit or trusted final no-debit evidence releases it. An advisory hook failure
after successful settlement leaves one debit, including repeated callbacks.

## Failed cancellation

If a facilitator cancel call rejects, the integration must call
`recordPaymentFailure(store, authorizationId, {phase:'cancel',code:upstreamCode})`
(Python: `record_payment_failure`, same dictionary keys). The client guard cannot
observe a server-side cancel call automatically. Never infer successful cancellation
from the original verify/settle error or an empty transaction.

This records cancelUnknown and retains identity. An active hold moves to unresolved;
a prior positive receipt keeps its debit. Either case blocks automatic creation for
the same economic intent (resource URL, scheme, network, asset, payee and amount),
even if quote metadata/timeouts change. Inspection includes these records. Expiry
opt-in cannot refund a cancellation-unknown hold. FileStore preserves this across
restart. Only trusted resolution clears the replacement block; positive receipts
still debit once. A prior positive debit cannot be resolved as not_debited.

Resolution evidence also accepts resolvedBy, evidenceSource and observedAt (epoch
milliseconds, not in the future). Supply the actual operator/service identity and
lookup reference. For backward compatibility omitted fields are recorded as
`unspecified:<source>`, source, and resolution time respectively; those defaults
are not authenticated identity. The existing at field is the resolution time.

## Signed authorization validation and identity

At reserve time the ledger records reservedAt, approvedTerms and the configured
authorizationLimitSeconds (default 300). Recognized EIP-3009 and Permit2 payloads
must match the approved payee, amount, asset and network in their signed fields
and accepted envelope. EIP-3009 validBefore / Permit2 deadline must be no later
than reservedAt + the policy ceiling. Equality passes. Validation runs before
merging a duplicate: an invalid signature retains its hold and identity, even
when another signature uses the same nonce. Rejected signatures cannot receive
an expiry refund through the unsafe opt-in. An already-created signature can
still settle after the guard rejects it.

EIP-3009 identity is network + token domain/contract + payer/from + nonce.
Permit2 identity is network + Permit2 domain/contract + owner/from + nonce +
spender + normalized witness. Signature bytes, resource envelopes and unrelated
extensions do not change identity. Decimal/hex nonce encodings and address case
normalize. Equivalent valid authorizations reuse the original hold/debit; a
second creation is rejected and its redundant reservation is marked duplicateOf.
This release follows identity proof, never an error code alone.

The guard validates structure, not cryptographic signatures or the signer's actual
EIP-712 request. Signers and scheme implementations are trusted. Opaque schemes
retain whole-wire identities and indefinite holds; these changes add no scheme
or chain support. URL binding does not bind method/body or authenticate the
cryptographic signing request.

Upgrade note: recognized EVM authorizationId values now use auth:eip3009:v1: or
auth:permit2:v1:. Older auth:v2: hashes cannot reveal a nonce. Matching old records
without approvedTerms block replacement until the original wire payload is
observed through the guarded response API (a receipt is optional for identity
observation). That observation preserves legacyAuthorizationId, so existing
operator references remain usable. Different envelopes cannot be matched to an
unobserved old hash; retain the old ledger and original payload. Old opaque
payloads still use auth:v2:. Resolution defaults preserve older call signatures;
provide explicit provenance for operator audits.

## D6?D8 URL binding, receipt trust and authentication ordering

New block reason `resource_path_mismatch` reports a bound path/query mismatch.
New diagnostic `receipt_unverified` has category `diagnostic` in `reasons.json`;
it MUST NOT block or release capacity. The generator owns both the catalogue
and packaged TS/Python reason formatters.

In path/exact modes, stored TOFU and pending candidate pins use the normalized
resource origin plus path and its asserted query; price history uses that same
key. Persist `observationKey` and `priceKey` on each new reservation so changing
guard options after restart cannot redirect its learning. Missing keys on legacy
records retain their original origin pin and full-URL price semantics. Existing
origin pins remain conservative fallbacks; explicit policy origin pins take
precedence. Origin opt-out preserves old origin pins/full-URL price history.
Full normalized URL expected-price keys retain precedence over bound-resource
keys and origin fallback. Quote/authorization IDs and provider audit URLs retain
their existing serialization; these observation keys do not change identity.

Every `success:true` receipt debits exactly once. Only a nonempty string
transaction ID matching the **approved requirements network** may commit default
settlement observations: `eip155:*` requires `0x` followed by 64 hex digits,
excluding all zero; `solana:*` requires 64?88 characters of the base58 alphabet
`123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz`. Otherwise mark
`spent`, emit `receipt_unverified` with `outcome: 'warn'`, and learn nothing.
Repeated callbacks cannot debit twice or retroactively teach an unverified
payment. `tofu: 'allowed'` remains an explicit quote-time learning choice.
Trusted operator resolutions and caller-supplied `recordSettlement` final evidence
retain their trust boundary. Format checks do not verify inclusion, finality,
payee, delivery, or economic truth: **the guard does not verify receipts on-chain**.

Auth-only SIWx HTTP hooks may sign before payment creation and its policy checks.
D8 makes no guard change. Authentication signers must independently validate
challenges; Doctor's `SIWX001` flags missing observed response URLs. The separate
`gauntlet/known-gaps.mjs` list and tests document domain/URI/resources ordering
and lost-response retry accounting without changing the 31-case enforcement
corpus/scoring. Method/body binding and retry idempotency remain limitations;
see [trust boundary](../../docs/trust-boundary.md) and
[lost-response recipe](../../docs/holds.md#lost-response-and-retry).

Existing full-URL price history remains a fallback when no bound-resource price
is stored, preserving price constraints across the URL-binding upgrade.


Unsupported mechanism refusals (P2.07): `upto` and `batch` use the existing
`scheme_not_supported` code. An explicit `extra.paymentFlow` other than
`authorization` blocks with `payment_flow_not_supported`; omit the field or
request authorization flow. A signed EIP-3009/Permit2 shape that disagrees with
approved `extra.assetTransferMethod` blocks with `authorization_terms_mismatch`
and retains the signed hold. Solana transaction message v1 (and future versions)
blocks with `solana_transaction_version_not_supported`; use legacy/v0 and resolve
any signed hold before retrying. This is the chain transaction version, separate
from the x402 envelope version. These are structural checks, not instruction or
signature verification. See the generated reason catalogue for categories and fixes.

Empty `accepts: []` is `malformed_requirements` in the evaluator. The real SDK
wrappers can refuse it earlier with their stable `No network/scheme registered`
error; no signing, reservation or paid retry occurs. Signed failure results,
including `AfterSettleAbortError` with a transaction and
`settlement_preflight_failed`, retain capacity pending trusted final evidence.
