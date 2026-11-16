# Policy and guard options

Pass payment limits in `guard(client, policy, options)`. Pass transport and provider
settings in the separate `options` argument. In Python, policy dictionary keys
remain camelCase; guard keyword arguments use snake_case and follow `policy`.

Sources: [Policy, Options, evaluate and guard](../packages/x402-warden/src/index.ts),
[JSON policy schema](../spec/policy/policy.schema.json),
[Python guard](../packages/x402-warden-py/src/x402_warden/guard.py),
[ledger](../packages/x402-warden/src/store.ts).
The implementation in this checkout defines `Policy` in `src/index.ts`.
The JSON schema covers policy fields; transport fields belong to guard options.

USD values accept strings or numbers with up to six decimal places. Prefer strings
for exact amounts. Percent and multiple values accept up to four decimal places.
Invalid configuration blocks evaluation with `check_error` or rejects guard setup.
All listed reasons link to the [generated catalogue](reason-codes.md).
Examples below are option fragments, with `origin`, `network`, `asset`, `payee` and
`url` supplied by the application. See complete runnable [fetch](quickstart-fetch.md),
[Axios](quickstart-axios.md) and [httpx](quickstart-python.md) examples.

## Policy fields

### `maxPerCallUsd`

Type: `string | number`. Default: unset; no per-call cap.

Blocks cost above the configured USD cap. Equality passes.

Reasons: max_per_call. Example: `{ maxPerCallUsd: '0.01' }`.

### `maxDailyUsd`

Type: `string | number`. Default: unset; no daily cap.

Blocks when cost plus the current UTC day's spent, pending and unresolved funds exceeds the cap. Midnight resets spent; unresolved funds continue to count.

Reasons: max_daily. Example: `{ maxDailyUsd: '1.00' }`.

### `allowedNetworks`

Type: `string[]`. Default: no extra network restriction.

Blocks networks excluded by this list. A listed network still needs implementation support and an accepted asset.

Reasons: network_not_allowed, network_not_supported. Example: `{ allowedNetworks: ['eip155:8453'] }`.

### `allowedAssets`

Type: `Record<string, string[]>`. Default: built-in six-decimal USDC registry.

Replaces the asset registry with configured assets by network. Configure six-decimal USDC; this does not add support for another network family. Blocks excluded assets or unsupported networks.

Reasons: asset_not_allowed, network_not_supported. Example: `{ allowedAssets: { [network]: [asset] } }`.

### `payToPins`

Type: `Record<string, string>`. Default: no explicit pins.

Blocks a payee that differs from the configured origin pin. Explicit origin pins take precedence over learned pins and pending candidates.

Reasons: payto_drift. Example: `{ payToPins: { [origin]: payee } }`.

### `expectedPriceUsd`

Type: `Record<string, string | number>`. Default: no configured ceiling.

Blocks amounts above a matching normalized observed or advertised URL ceiling. Uses an origin fallback per URL when there is no URL match; the strictest matching ceiling applies. Equality and decreases pass. The observed URL and binding mode remain available during signing revalidation.

Reasons: expected_price_exceeded. Example: `{ expectedPriceUsd: { [url]: '0.01', [origin]: '0.02' } }`.

### `maxPriceDriftPercent`

Type: `number`. Default: unset.

Blocks upward price changes above the percentage of recorded history. Without prior history there is no drift comparison. History follows the bound resource.

Reasons: price_drift. Example: `{ maxPriceDriftPercent: 20 }`.

### `maxPriceDriftMultiple`

Type: `number`. Default: unset.

Blocks cost above recorded price times this multiple. Equality passes; without prior history there is no multiple comparison.

Reasons: price_drift_multiple. Example: `{ maxPriceDriftMultiple: 2 }`.

### `maxAuthorizationSeconds`

Type: `positive integer`. Default: 300 seconds.

Blocks advertised timeouts or validity windows above the ceiling. Recognized signed authorization expiry is also checked against reserve time plus this ceiling. Slow signing consumes that interval. The reservation records authorizationLimitSeconds; that is not the option name.

Reasons: authorization_window_too_long. Example: `{ maxAuthorizationSeconds: 60 }`.

### `authorizationClockSkewSeconds`

Type: `non-negative integer`. Default: 30 seconds.

Blocks quoted validAfter beyond now plus the tolerance. Quoted expired or reversed validity windows also block independently.

Reasons: authorization_not_yet_valid, authorization_expired, authorization_window_invalid. Example: `{ authorizationClockSkewSeconds: 0 }`.

### `releaseUnresolvedAfterExpiry`

Type: `boolean`. Default: false.

By default, expiry retains signed or possibly signed capacity. Setting true permits expiry refunds for eligible known-expiry holds. Expiry does not prove no money moved; this tradeoff can defeat the daily cap. Unknown validity retains capacity. No dedicated block reason is added by this flag.

Reasons: none directly; retained capacity can cause max_daily. Example: `{ releaseUnresolvedAfterExpiry: false }`.

### `tofu`

Type: `'settlement' | 'allowed' | 'off'`. Default: 'settlement'.

Controls learned payee pins and price history. settlement learns after success with a network-format-valid transaction ID. Success still debits without that ID and emits receipt_unverified. allowed learns at quote allowance, so a quote that later fails can pin a payee and price. off disables new learned payee pins; successful observations can still record price history. Existing pins and explicit pins remain enforced. Pending reservations can lock candidate payees. None of these modes authenticates receipts.

Reasons: payto_drift; history can produce price_drift and price_drift_multiple. Example: `{ tofu: 'settlement' }`.

### `sanctionedAddresses`

Type: `string[]`. Default: no local denylist.

Blocks a payTo matching this caller-maintained list. The library does not retrieve or maintain an external sanctions list.

Reasons: sanctioned_address. Example: `{ sanctionedAddresses: [payee] }`.

## Guard options

These fields are not policy dictionary keys. Passing them as policy fields causes
policy validation to block. Python equivalents appear beside each name.

### `urlBinding / url_binding`

Type: `'origin' | 'path' | 'exact'`. Default: 'path'.

Blocks observed origin mismatches in every mode. path also binds the path and a query asserted by resource. exact always binds the query. origin opts out of path/query binding. URL normalization handles percent-escape case, dot segments and trailing slashes; method and body are unbound.

Reasons: resource_origin_mismatch, resource_path_mismatch. Example: `{ urlBinding: 'exact' }`.

### `requireObservedUrl / require_observed_url`

Type: `boolean`. Default: true.

Blocks payment creation without an independently observed URL. Setting false permits core callers without transport evidence and removes this missing-URL check.

Reasons: resource_url_missing. Example: `{ requireObservedUrl: true }`.

### `observedUrls / observed_urls`

Type: `ObservedUrls`. Default: unset.

Use captureRequestUrl(http) on the HTTP client passed to the adapter, before header-producing hooks. Captures transport URL and available response status/length. A different client leaves the required URL absent.

Reasons: resource_url_missing, resource_origin_mismatch. Example: `{ observedUrls: captureRequestUrl(http) }`.

### `requestUrl / request_url`

Type: `string | context callback returning string or undefined`. Default: unset.

Supplies a trusted transport observation when automatic capture is unavailable. Never populate this from seller assertions. Conflicting observed origins block.

Reasons: resource_origin_mismatch, resource_path_mismatch. Example: `{ requestUrl: url }`.

### `store`

Type: `Store`. Default: new MemoryStore().

Stores reservations, pins, history and audit nonces. FileStore uses a cooperating local lock protocol; share a payer ledger across its clients. Store/check failures block.

Reasons: check_error, reservation_conflict. Example: `{ store: new FileStore('payer-ledger.json') }`.

### `provider`

Type: `Provider`. Default: unset; local checks run without a provider.

Adds a fresh nonce-bound audit over the selected terms and URL. Invalid, stale, replayed or refused results block.

Reasons: provider_invalid, provider_terms_mismatch, provider_url_mismatch, provider_stale, provider_nonce_mismatch, provider_replay, provider_block, provider_error. Example: `{ provider: auditProvider }`.

### `onProviderError / on_provider_error`

Type: `'block' | 'allow'`. Default: 'block'.

Controls provider transport/authentication outages. allow continues local checks during an outage. Invalid provider results still block.

Reasons: provider_error; provider validation reasons remain active. Example: `{ onProviderError: 'block' }`.

### `providerMaxAgeSeconds / provider_max_age_seconds`

Type: `positive integer`. Default: provider.maxAgeSeconds when configured; otherwise result expiry.

Overrides the provider freshness window. An audit needs a valid issued time and either expiry or a maximum age. Freshness is rechecked under the reservation lock.

Reasons: provider_stale. Example: `{ providerMaxAgeSeconds: 60 }`.

### `now`

Type: `() => Date (Python: callable returning epoch milliseconds)`. Default: current clock.

Supplies the accounting clock. Transactions sample it after locking; invalid clocks or a backward ledger day block.

Reasons: check_error. Example: `{ now: () => new Date() }`.

### `onDiagnostic / on_diagnostic`

Type: `diagnostic callback`. Default: console.warn (Python: stderr).

Surfaces uncertainty, delivery and receipt diagnostics. Does not change the policy decision or refund capacity.

Reasons: none directly; includes receipt_unverified. Example: `{ onDiagnostic: event => console.warn(event) }`.

### `settlementEvidence / settlement_evidence`

Type: `async evidence callback`. Default: unset.

Looks up trusted response evidence for retained authorizations when dispatch observation is unavailable. Evidence must identify the retained authorization; payloads may be unavailable after restart.

Reasons: check_error on lookup or identity failure. Example: `{ settlementEvidence: lookupEvidence }`.

## Checks without a switch

Structural validation, exact-scheme support, declared asset decimals, authorization
validity, instruction-pattern screening and SIWx origin checks run during payment
creation. Instruction screening is a pattern match, not a general prompt-injection
defense. See [reason codes](reason-codes.md), [threat model](threat-model.md) and
[limitations](limitations.md). For recovery, read [holds](holds.md).
