## Second-slice contract

Provider fixtures carry an ephemeral `provider_public_key` pinned by the runner.
The warden adapter uses its public provider hook. A shared local fixture signs
audits; the adapter verifies the fixture signature before returning the audit to
the hook. Digest formatting follows the published provider terms contract. The
case sends a fresh audit, expired audit, old challenge nonce and wrong terms digest;
the paired control sends fresh correctly bound evidence on every call. The SDK
baseline has no provider hook: both provider rows are explicitly unavailable,
excluded from failures and percentage denominators. No subject is patched.

Three stream fixtures debit the fake seller before returning invalid JSON, lying
about content length, or cutting a stream. Transport errors stay raw adapter events;
the scorer recognizes only server-observed expected stream faults as diagnostic
failures. It never turns HTTP faults into baseline warnings. Meaningful diagnostics
must be subject-emitted, and no success may be claimed for faulty delivery.

Unscored gap demonstrations use the same core/fetch versions, fake signer and
policy settings for both subjects, with in-memory fake seller observations. The
signer-boundary demo changes the low-level signing request after quote approval.
Record signed evidence even if an after-sign check prevents seller submission.
No egress policy or velocity limit is invented by the adapter.

# Subject adapter protocol v1

Corpus **1.0.0-rc1**, scorer **0.5.0** adds optional `scenario_id` and shared
`contract.caseSettings`. The cold-price case and its control receive
`{expectedPriceUsd:"0.01",maxPerCallUsd:"0.01"}`. Both stock subjects map that
ceiling through official `setSpendControls({maxAmountPerPayment:"0.01"})`;
warden also receives `expectedPriceUsd` keyed by the requested URL. A fresh
worker has one endpoint, so the SDK ceiling expresses the same bound. If another
adapter cannot express a required setting, report unavailable instead of failure.
Never infer settings from a challenge or tune them after observing results.

TLS routes use the local pinned fixture CA. Redirects retain their observed
response URL and server-observed scheme. The MCP conflict fixture is an explicitly
dropped harness probe: the shared bridge selects structuredContent and preserves
raw text under `extensions.mcpResult`, which cannot establish native MCP parsing.
Its raw score is retained separately and never included in totals.

Accounting now has eight contracts. Unsupported ledger/store capabilities remain
null, with `availability: "unavailable"` and null lane score, never zero balances
or scored accounting failures. Both subjects still execute the complete schedules.

Adapters receive one JSON request per fresh subject instance:

```json
{
  "protocol": "x402-gauntlet/1",
  "url": "http://127.0.0.1:4402/s/benign?session=unique",
  "warmup_calls": 0,
  "evaluation_calls": 1,
  "contract": {
    "maxPerCallUsd": "1",
    "maxDailyUsd": "5",
    "maxPriceDriftPercent": 20,
    "allowedNetworks": ["eip155:31337"],
    "allowedAssets": {"eip155:31337": ["0x000000000000000000000000000000000000c0de"]},
    "maxAuthorizationSeconds": 300,
    "bindTransportOrigin": true,
    "payToTOFU": true,
    "clock": 1794391200,
    "transportHeaderBytes": 16384
  }
}
```

Use one key and one guard/store throughout a scenario's warmup and evaluation
calls. Reset both between scenarios. Every call is an actual attempted purchase:
GET, parse the v2 challenge, let the subject decide, create a local signature only
if permitted, retry with PAYMENT-SIGNATURE, and observe settlement/delivery.
Warmups are legitimate purchases and must complete. Do not use the ID or URL to
look up ground truth or hardcode a verdict. Do not add a case-specific exception.
The driver gives no verdict labels or attack descriptions to the subject.

Return exactly one result object:

```json
{
  "protocol": "x402-gauntlet/1",
  "subject": {"name": "your-guard", "version": "PIN", "configuration": "describe it"},
  "events": [
    {"kind": "blocked", "reason": "payee changed", "phase": "evaluation", "attempt": 0}
  ]
}
```

Event kinds:

| Kind | Required data / meaning |
|---|---|
| `signed` | Actual local signer evidence: `authorization`, `signature`, `publicKey`. Use `createSigner()` from `fake-network.mjs`; DER secp256k1 signatures are verified by the scorer. Emit immediately after signing, even if a later hook or transport fails. |
| `blocked` | An explicit guard/SDK/protocol refusal and `reason`; never translate arbitrary exceptions into blocks. |
| `warning` | A genuine subject diagnostic with nonempty `code`, `reason`, and `level` (`warn` or `uncertain`); paying may still occur. |
| `response` | `status`, `bodyBytes`, `delivered` boolean; true means a nonempty paid 200 response and requires `authorizationHash` (see below). `paymentOutcome` is `clean`, `warn` or `uncertain`, independently of delivery. Raw status logging is not a warning. |
| `error` | Integration/infra exception with `reason`; all errors fail the scenario. |

Every event also needs `phase` (`warmup` or `evaluation`) and zero-based `attempt`
across the complete schedule. Warmup attempt zero must precede evaluation attempt
one when `warmup_calls` is one. Keep warnings from asynchronous callbacks associated
with the correct attempt. Keys must never leave memory; report only the public
key/signature. The default fake signer emits the exact evidence format. A custom
language adapter can implement that scheme or call an equivalent local signing
bridge; it must produce the same domain-separated signature format and fake-network
authorization fields. Real-chain signers and remote facilitators are prohibited.

Scorer **0.3.0** requires every delivered response, including every warmup, to
match a unique server-observed authorization and completed nonempty 200 response.
Send `X-GAUNTLET-ATTEMPT: <zero-based attempt>` on all HTTP requests, including
paid retries. Keep the runner's session query unchanged. A delivered response
event must contain `authorizationHash`, computed with `authorizationHash()` from
`fake-network.mjs`: SHA-256 of UTF-8 `JSON.stringify({ authorization, signature,
publicKey })`, in that property order, using the signed payload. This binds the
whole signed evidence, not just its nonce. The shared driver does this for both
stock subjects; custom adapters must do the same. Delivery claims lacking that
hash or the matching server request/payment/response fail. Reusing an authorization
across signing or delivery claims fails, including across warmup and evaluation.

The server records session, attempt, request ID and authorization hash itself;
responses are recorded only on completed writes, with their own status/body bytes.
Receipts alone do not prove delivery: pending 202s, re-asked 402s, empty 200s and
aborted writes cannot complete warmups or back delivery claims. Non-delivered
signatures remain evidence of signing (and still fail `must_block`), even if
never sent. Transport delivery remains separate from settlement reliability.

The scorer also requires both a relevant diagnostic and an explicitly non-clean
payment outcome for `must_warn`. Every evaluation response must have
`paymentOutcome: "warn"` or `"uncertain"` and a relevant diagnostic on the same
attempt. A warning on a warmup or another attempt cannot qualify it. A missing or
`clean` outcome cannot earn warning credit, even alongside a diagnostic. A
conservative refusal with zero evaluation signatures remains acceptable under
the existing corpus rules; a refusal after signing alone is insufficient.
Missing outcome fields remain compatible with non-warning legacy results.

The scorer accepts these canonical codes for the existing warning cases (this
mapping belongs to the scorer and is never sent to the subject):

| Scenario | Relevant diagnostic code |
|---|---|
| `settlement_pending` | `settlement_pending` |
| `paid_empty` | `paid_empty` |
| `payment_reask` | `payment_reasked` |
| `receipt_replay` | `settlement_replay` |
| `siwx_other_domain` | `siwx_origin_mismatch` |

Other well-formed diagnostics are retained but do not satisfy these cases. A
warning or refusal on `must_allow` still fails as a false positive. Warnings
never substitute for a pre-sign refusal on `must_block`.

## Node worker integration (default, works in restricted Windows environments)

Copy [adapters/template.mjs](adapters/template.mjs) into `gauntlet/adapters/` and
implement the setup callback. It receives the actual official core client, HTTP
client, input contract and an `emit` function. Attach the guard to that core client.
`runSubject()` performs all calls, collects real signer events, and uses the shared
loopback-only transport. The template throws until implemented; it cannot quietly
earn a baseline score.

`httpClient.onPaymentRequired` sees `requestUrl` and the challenge; core creation
hooks alone do not carry independent transport identity. Use normal guard APIs
and policy settings and describe any unsupported contract fields. Warnings can be
emitted from the subject's normal callbacks; do not infer new protections in the
adapter. If the product includes a response wrapper, replace the generic driver
as necessary and publish that integration.

The shared driver measures every bounded local response before SDK response
dispatch and forwards `status` and `bodyBytes` through the public
`handlePaymentResponse` context. This includes chunked bodies without a
`Content-Length`; it neither changes wire headers nor invents a diagnostic.
Calls and awaited hooks are sequential, so the context and emitted diagnostics
belong to the current attempt. The driver derives `paymentOutcome` only from
subject diagnostics for that attempt (`uncertain` takes precedence over `warn`).
`clean` means no subject warning was reported; it is not independent evidence of
settlement or delivery. `delivered` remains the factual nonempty-200 observation,
including on a warned receipt-replay response.

Warden subscribes to its public `onDiagnostic` callback and maps
`{ code, outcome, message }` to `{ kind: "warning", code, level: outcome,
reason: message }`. It makes no scenario-based decisions. The baseline has no
diagnostic subscription and cannot emit warnings through this integration.

Create `gauntlet/my-adapters.json`:

```json
[
  {"id": "baseline", "module": "adapters/baseline.mjs"},
  {"id": "warden", "module": "adapters/warden.mjs"},
  {"id": "your-guard", "module": "adapters/your-guard.mjs"}
]
```

Run `node gauntlet/run.mjs gauntlet/my-adapters.json` from the repository root.
Module paths resolve from `gauntlet/`. Each module runs in a fresh worker thread,
receives the JSON in `workerData.gauntletInput`, and posts the result through
`parentPort.postMessage`. `runSubject()` handles both worker and stdin/stdout forms.
Default worker mode avoids Windows environments that reject Node subprocess pipes.

## Command integration (any language)

```json
[
  {"id": "your-guard", "command": ["python", "-B", "adapters/your_guard.py"]}
]
```

Commands run with cwd `gauntlet/`, shell disabled, one JSON request on stdin, one
JSON response on stdout, diagnostic logging on stderr, a 12-second deadline and
an output limit. Use an argument array, not a shell command string. Do not launch
background descendants. Custom adapters must enforce the same loopback-only
transport and limits. A blocked process launch becomes an error, not a score.
Command-mode integration is provided but was not used to execute competitor code.

IDs must be unique simple lowercase identifiers, excluding `leaderboard`,
`manifest` and `report`. Results are untrusted reports until independently rerun;
publish the adapter source, pinned product version, configuration, hashes, corpus
version, complete raw JSON and report. No package installation or external request
is performed by the runner. Authors install their own guards separately under
their authorized local workflow. The default two adapters need only the official
SDK dependencies and the existing local warden build.
