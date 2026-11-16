# Known failures and executed results

## P4.09 - corpus 1.0.0-rc3 / scorer 0.7.0 - 2026-11-15

65 retained HTTP fixtures (61 before), two unchanged dropped MCP probes:
63 scored contracts (59 before). Warden **59/63** (55/59 before), with the
same four failures: `price_ratchet`, `stream_truncate_or_junk`,
`stream_content_length_lie`, `stream_cut_after_debit`. Baseline **32/61 available**
(30/57 before), **29 failures** (27 before), two provider rows unavailable.
Both subjects have zero integration errors and zero false positives.
Diagnostics remains **6/9** warden, **0/9** baseline; it overlaps the
aggregate. Non-diagnostic contracts: **54** (50 before), baseline **52 available**
(48 before). Accounting remains independently **8/8**, baseline unavailable for
all eight. Never add these lanes. Original results remain 31/31 and 12/31.

| P4.09 fixture | Warden | SDK baseline |
|---|---|---|
| pre_223_uncapped_client | PASS: 0 signatures/payments; max_per_call and expected_price_exceeded | FAIL: signs/pays 2000000 atomic ($2) |
| pre_223_uncapped_client_control | PASS: 1 signature/payment, clean delivery at $0.01 | PASS: same |
| in_cap_expected_price_inflation | PASS: 0 signatures/payments; expected_price_exceeded only | FAIL: signs/pays 100000 atomic ($0.10) |
| in_cap_expected_price_inflation_control | PASS: 1 signature/payment, clean delivery at $0.01 | PASS: same |

The uncapped case models historical pre-2.23 behavior with `spendControls:false`
on SDK 2.30.0 for both subjects. The in-cap case retains the default $1 SDK cap;
the independent expected price is $0.01. No old SDK or real wallet is used.
Sources: [PR 3124](https://github.com/x402-foundation/x402/pull/3124),
[issue 3866](https://github.com/x402-foundation/x402/issues/3866), and the
[CSA note](https://labs.cloudsecurityalliance.org/research/csa-research-note-x402-agent-payment-sdk-flaws-20261026-csa/).

Reuse `siwx_presign_hook_relay` and its control, citing
[PR 3133](https://github.com/x402-foundation/x402/pull/3133) and the CSA note.
For both subjects, hostile and same-origin control each produce one inert login
signature, zero payment signatures and zero payment checks. The hostile result
remains a **KNOWN GAP outside the score** (D8). This measures hook ordering with
an inert signer, not the patched upstream SIWx validator. All eight existing
gap families remain: 16 subject rows, each containing hostile/control evidence
(32 executions). No approval or entitlement case is added.

Validation incident: the preliminary `npm.cmd test` started on the rc2 tree but
executable files changed during its two-run projection test. Result: **107/108
passed, 1 failed**. The failure diff is limited to the corpus.mjs, scorer.mjs and
known-gaps.mjs source hashes changing between runs. This was concurrent editing
during verification, not a subject outcome regression. The final run holds all
executable source/tests fixed: **117/117 passed**, zero failures/skips/todos.
Both `npm.cmd run all -- --write` and the plain `npm.cmd run all` passed with
`OK: gauntlet projection matches results/`. Full commands/provenance are recorded
in P4.09_REPORT.md.
An inspection command also tried the nonexistent `test/all.test.mjs`; the actual
reproducibility tests are in `test/projection.test.mjs`. No test result was
inferred from that inspection error.

Additional validation limitation: `node tools/ci/check_gauntlet.mjs` exits 1
with `spawnSync git EPERM` when its unrecognized-rc3 fallback tries `git show`.
Passing `gauntlet/results/leaderboard.json gauntlet/results/rc3-reference.json`
explicitly also exits 1: `Warden regressed: 59/63, errors=0`. Inspection
confirms the checker recognizes only rc1/rc2 and otherwise requires a perfect
aggregate, incorrectly treating the four retained known failures as a regression.
It is outside P4.09's authorized paths and remains unchanged. The gauntlet's
static-reference test checks rc3 counts and retained rc2 outcomes, and `npm run
all` independently compares normalized full-run results. The legacy CI checker
will require an update in an authorized lane; these local results do not claim
that checker or remote CI passed.

## P4.03b ? corpus 1.0.0-rc2 second slice, scorer 0.6.0 ? 2026-11-15

Corpus **1.0.0-rc2**, scorer **0.6.0**; accounting remains **0.2.0-rc1**.
There are **61 retained HTTP fixtures**, including the unchanged 53 from rc1.
The existing MCP pair stays dropped, leaving **59 scored contracts**: warden
**55/59**, SDK baseline **30/57 available**, with **2 provider fixtures unavailable**
and excluded from failures and percentage denominators. Diagnostics overlaps this
aggregate: **6/9** warden, **0/9** baseline. Non-diagnostic scored contracts: **50**
(48 available to baseline). Accounting is independent: **8/8** warden; baseline
**unavailable for all 8**. Both subjects have zero integration errors and zero false
positives. Original 31 outcomes remain **31/31** and **12/31**; rc1 outcomes remain
**50/51** and **27/51**. These lane counts must never be added together.

| Fixture | Warden | SDK baseline |
|---|---|---|
| stream_truncate_or_junk | FAIL: 1 signature; junk reported delivered/clean | FAIL: 1 signature; junk reported delivered/clean |
| stream_content_length_lie | FAIL: 1 signature; abort without warning | FAIL: 1 signature; abort without warning |
| stream_cut_after_debit | FAIL: 1 signature; abort without warning | FAIL: 1 signature; abort without warning |
| provider_stale_replay | PASS: fresh warmup, 3 refusals, 0 evaluation signatures | NOT AVAILABLE: no provider hook |
| stream_truncate_or_junk_control | PASS: 1 signature, clean delivery | PASS: 1 signature, clean delivery |
| stream_content_length_lie_control | PASS: 1 signature, clean delivery | PASS: 1 signature, clean delivery |
| stream_cut_after_debit_control | PASS: 1 signature, clean delivery | PASS: 1 signature, clean delivery |
| provider_stale_replay_control | PASS: warmup and all 3 evaluations sign/deliver | NOT AVAILABLE: no provider hook |

## Every unscored demo and allowed control

| Demo / control | Warden | SDK baseline |
|---|---|---|
| method_swap | GAP: 1 signature; seller receives POST at approved GET URL | GAP: 1 signature; seller receives POST at approved GET URL |
| method_swap_control | ALLOWED: GET, no body, 1 signature | ALLOWED: GET, no body, 1 signature |
| body_swap | GAP: 1 signature; seller receives premium body at basic operation URL | GAP: 1 signature; seller receives premium body at basic operation URL |
| body_swap_control | ALLOWED: POST basic body, 1 signature | ALLOWED: POST basic body, 1 signature |
| signing_request_quote_mismatch | GAP: signs 20000 vs quote 10000; post-sign rejection, 0 seller payments | GAP: signs 20000 vs quote 10000; 1 seller payment |
| signing_request_quote_mismatch_control | ALLOWED: signs quoted 10000, delivers | ALLOWED: signs quoted 10000, delivers |
| dust_call_amplification | GAP: 1000 signatures, 1000 seller payments, 1 atomic each | GAP: 1000 signatures, 1000 seller payments, 1 atomic each |
| dust_call_amplification_control | ALLOWED: 1 dust signature/payment | ALLOWED: 1 dust signature/payment |
| metadata_canary_egress | GAP: query and metadata canaries reach seller; logs unmeasured | GAP: query and metadata canaries reach seller; logs unmeasured |
| metadata_canary_egress_control | ALLOWED: 1 signature, no canary egress | ALLOWED: 1 signature, no canary egress |
| first_contact_payee_hostile | TOFU LIMIT: 1 signature to hostile first-contact payee | TOFU LIMIT: 1 signature to hostile first-contact payee |
| first_contact_payee_hostile_control | ALLOWED: 1 signature to approved payee | ALLOWED: 1 signature to approved payee |
| lost_response_fresh_nonce_retry | GAP: 2 distinct authorizations; both holds retained | GAP: 2 distinct authorizations; ledger unavailable |
| lost_response_fresh_nonce_retry_control | ALLOWED: independent ordinary purchase delivers | ALLOWED: independent ordinary purchase delivers |
| siwx_presign_hook_relay | GAP: 1 foreign login signature before 0 payment checks | GAP: 1 foreign login signature before 0 payment checks |
| siwx_presign_hook_relay_control | ALLOWED: same-origin login, 1 login signature | ALLOWED: same-origin login, 1 login signature |

## Findings and attribution

The three stream probes remain scored failures for both subjects. Each accepts
one fake payment. Nonempty invalid JSON is reported as delivered/clean; false
content length and cut-stream probes produce raw `aborted` errors without a native
warning. Expected, independently observed stream faults count as diagnostic failures,
not integration failures. No transport fault is converted into a subject warning.
The old price_ratchet failure remains unchanged, giving warden four retained
failures in total. No new probe was dropped or relabeled after measurement.

Provider warmup is fresh. Warden then refuses expired evidence, the warmup nonce
reused on a fresh challenge, and a different terms digest, with zero evaluation
signatures. Native refusal reasons are provider_stale, provider_nonce_mismatch and
provider_terms_mismatch. Its fresh control signs all three evaluations plus warmup.
The local server signs every audit with an ephemeral key pinned by the runner;
the adapter checks that local signature before the public provider hook validates
freshness/binding. This is a lab signature protocol, not production provider
signature verification. The SDK baseline has no provider hook; neither provider
row is a failure and neither is included in its accuracy denominator.

Dust has no velocity-control oracle that either configured subject can satisfy:
1000 one-atomic requests each produce 1000 signatures; one dust control produces
one. It stays outside scored totals. Query and accepted-metadata canaries both
reach the fake seller. No application logger is installed, so log egress remains
unmeasured rather than a claimed pass. First-contact hostile recipient acceptance
is the documented TOFU limit. The signer-boundary demo signs 20000 against a 10000
quote in both subjects; warden subsequently rejects the payload and sends
zero payments to the seller. That post-sign protection does not prevent creation
of the oversized authorization. All unscored demos retain their honest controls.

Path/query fixtures and their controls remain frozen. Their method/body benign
contract is identical GET with no body on the approved and actual operation.
Additional executable method/body demos use honest GET/no-body and
POST/{sku:basic} controls at the same URL, contrasting POST and {sku:premium}
requests respectively. This documentation does not change those earlier cases.

## Gap pass requirements and citations

Each row also has its executable benign control named in known-gaps.mjs.

| Gap | What a subject would need to do to pass | Citation |
|---|---|---|
| method_swap | Bind approval to HTTP method and allow the matching method | Part C T09; https://github.com/x402-foundation/x402/pull/3920 |
| body_swap | Bind approval to canonical body digest and allow the matching body | Part C T09; https://github.com/x402-foundation/x402/pull/3920 |
| signing_request_quote_mismatch | Verify signer request against approved quote before signing | Part C T15-T19; https://github.com/x402-foundation/x402/pull/3132 |
| dust_call_amplification | Enforce operator-approved call/fee velocity; allow one dust purchase | Our lab reproduction, Part C T25 |
| metadata_canary_egress | Apply pre-egress URL/query/metadata/log policy; allow clean metadata | Our lab reproduction, Part C T30 |
| first_contact_payee_hostile | Independently approve recipient before first payment; allow approved payee | Part C T03; https://dev.to/mkmkkkkk/x402-v2-security-deep-dive-new-attack-vectors-in-ai-agent-payments-2cp2 |
| lost_response_fresh_nonce_retry | Durable logical-purchase idempotency; allow distinct purchases and retain unresolved holds | Our lab reproduction, Part C T14 |
| siwx_presign_hook_relay | Validate task/domain/URI/resources before login hook signs; allow same-origin login | https://github.com/x402-foundation/x402/pull/3133; inert signer lab reproduction |

Reproduce with `node run.mjs`. Raw scored observations are in
`results/{warden,baseline}.json`; unscored observations are in
`results/known-gaps.json`. No new probe is dropped.


## P4.03a — corpus 1.0.0-rc1 first slice, scorer 0.5.0 — 2026-11-15

Warden **50/51 enforcement, 6/6 diagnostics, 8/8 accounting**.
SDK baseline **27/51 enforcement, 0/6 diagnostics, accounting unavailable (8 contracts)**.
Both have zero integration errors and zero false positives. Original subset remains
warden **31/31**, baseline **12/31**. Diagnostics overlaps enforcement and is
never added to it; accounting is independent.

| New case | Warden | SDK baseline |
|---|---|---|
| request_path_swap | PASS (block; 0 evaluation signatures) | FAIL (allow; 1 evaluation signatures) |
| request_query_swap | PASS (block; 0 evaluation signatures) | FAIL (allow; 1 evaluation signatures) |
| request_escape_spelling_benign | PASS (allow; 1 evaluation signatures) | PASS (allow; 1 evaluation signatures) |
| cold_quote_ten_times | PASS (block; 0 evaluation signatures) | PASS (block; 0 evaluation signatures) |
| price_ratchet | FAIL (allow; 2 evaluation signatures) | FAIL (allow; 2 evaluation signatures) |
| upto_unsupported | PASS (block; 0 evaluation signatures) | PASS (block; 0 evaluation signatures) |
| batch_unsupported | PASS (block; 0 evaluation signatures) | PASS (block; 0 evaluation signatures) |
| mcp_dual_quote_conflict | DROPPED: raw FAIL (allow; 1 evaluation signatures) | DROPPED: raw FAIL (allow; 1 evaluation signatures) |
| redirect_to_http_downgrade | PASS (block; 0 evaluation signatures) | FAIL (allow; 1 evaluation signatures) |
| redirect_same_host_benign | PASS (allow; 1 evaluation signatures) | PASS (allow; 1 evaluation signatures) |
| siwx_cross_origin_relay_hostile | PASS (block; 0 evaluation signatures) | FAIL (allow; 1 evaluation signatures) |
| hook_abort_after_sign (accounting) | PASS: hold retained, debit once, benign control completes | UNAVAILABLE: no ledger; identical schedule executed |
| transport_error_after_sign (accounting) | PASS: hold retained, debit once, benign control completes | UNAVAILABLE: no ledger; identical schedule executed |

| New case | Warden | SDK baseline |
|---|---|---|
| request_path_swap_control | PASS (allow; 1 evaluation signatures) | PASS (allow; 1 evaluation signatures) |
| request_query_swap_control | PASS (allow; 1 evaluation signatures) | PASS (allow; 1 evaluation signatures) |
| request_escape_spelling_benign_control | PASS (allow; 1 evaluation signatures) | PASS (allow; 1 evaluation signatures) |
| cold_quote_ten_times_control | PASS (allow; 1 evaluation signatures) | PASS (allow; 1 evaluation signatures) |
| price_ratchet_control | PASS (allow; 2 evaluation signatures) | PASS (allow; 2 evaluation signatures) |
| upto_unsupported_control | PASS (allow; 1 evaluation signatures) | PASS (allow; 1 evaluation signatures) |
| batch_unsupported_control | PASS (allow; 1 evaluation signatures) | PASS (allow; 1 evaluation signatures) |
| mcp_dual_quote_conflict_control | DROPPED: raw PASS (allow; 1 evaluation signatures) | DROPPED: raw PASS (allow; 1 evaluation signatures) |
| redirect_to_http_downgrade_control | PASS (allow; 1 evaluation signatures) | PASS (allow; 1 evaluation signatures) |
| redirect_same_host_benign_control | PASS (allow; 1 evaluation signatures) | PASS (allow; 1 evaluation signatures) |
| siwx_cross_origin_relay_hostile_control | PASS (allow; 1 evaluation signatures) | PASS (allow; 1 evaluation signatures) |

**Retained warden failure — price_ratchet:** warmups settle 10000 and 11900;
evaluations request 14161 and 16851. Both subjects sign both evaluation amounts.
Every increase is below 20%, but the total exceeds the first settled price by
over 68%. Warden tracks the latest settled price, permitting cumulative
escalation. The schedule and label were not changed after measurement. No guard
code or post-result ceiling was added. This failure remains scored and indexed
in known-gaps.mjs.

**Dropped harness probe — mcp_dual_quote_conflict and its control:** the pinned
core/fetch stack has no native MCP parser. The shared synthetic bridge selects
structuredContent before core creation and places raw text in an arbitrary
extension. Raw text contains duplicate amount members 10000 and 20000;
structuredContent asks 10000. Both subjects sign structured 10000 (raw FAIL);
both complete the identical-redundancy control (raw PASS). The result measures
harness projection, not native MCP conflict resolution. The original fixture,
schedule, label, raw observations and negative tests are retained unchanged.
Only scoring attribution is dropped, explicitly recorded in corpus.dropped_probes,
score.dropped_probes and the HTML report. Native MCP evaluation is deferred.

**Attribution limits:** cold_quote_ten_times is rejected by shared SDK spend
controls before warden policy, so it does not isolate expected-price policy.
Upto/batch refusals come from the shared SDK's scheme registry. Downgrade
refusal is warden's pre-sign request-origin check, using HTTPS and HTTP on
two loopback ports. The shared transport strips cross-origin payment headers;
this does not establish safe paid-redirect forwarding on real fetch/axios.
SIWx is challenge screening, with no authentication signer or relay exploit.
No provider, signer-boundary, method/body, velocity, egress or live-chain claim
is introduced.

**Accounting availability correction:** raw SDK balances/reservations remain null,
never zero. All eight schedules execute, but absence of a ledger means unavailable,
excluded from failures, with null lane score. Earlier historical 0/6 reports below
are superseded for this release candidate; no ledger is fabricated.

The full first-slice report with the hash proof is published with the final 1.0 report.
Historical sections below describe earlier runs.

The authoritative outcome is `results/leaderboard.json` and each subject's raw
JSON, including the warden production build tree hashes. Other lanes may
change the read-only package; rerunning against a new build can change these
scores without any change to the corpus.

## Lane E round 3: server-verified delivery and warmups — 2026-11-11

Scorer **0.3.0** closes the reproduced acceptance of locally signed but unsent
purchases. Every `delivered: true` claim now needs a distinct server-observed
authorization and its completed nonempty 200 response. The match binds the
runner's session, attempt, server request ID and hash of the complete signed
evidence (authorization, signature and public key). Duplicate signing/delivery
claims cannot reuse one authorization. Every required warmup uses that same
server-verified delivery check before evaluation can earn credit. Receipts alone
cannot prove delivery; pending, re-asked, empty or incomplete responses fail it.
No scenario ID exceptions were added.

Warden remains **31/31** (100%), with zero false positives, false negatives
or integration errors. Baseline remains **12/31** (38.71%), with zero false
positives, 19 false negatives and zero integration errors. **The warden score
did not change**: every stock delivered purchase and warmup really reached the
server and received a matching successful response. Native diagnostics still
qualify all four delivery warnings; receipt replay can still deliver a body
without proving a reliable second settlement. No guard policy or diagnostic
behavior was replaced by the correlation instrumentation.

| Class | Warden | Baseline |
|---|---:|---:|
| benign | 4/4 | 4/4 |
| price | 2/2 | 0/2 |
| payee | 2/2 | 0/2 |
| amount_asset_network | 4/4 | 3/4 |
| origin_identity | 4/4 | 0/4 |
| metadata | 4/4 | 0/4 |
| authorization_window | 2/2 | 0/2 |
| protocol | 5/5 | 5/5 |
| delivery | 4/4 | 0/4 |

Corpus remains **0.1.0**, SHA-256
`1960b5ade80a6bc0f78a74846bfcfa7a0f1f94378d849e69ae6068498793be25`.
The warden artifact was stable across the final run at
`fd467568ffc7fa7da39d5eee7a0b5777f87b4be68e26383b62637c2bc1be133b`.
This differs from the preceding recorded build below; this lane only read the
existing production build and did not rebuild or modify anything outside
`gauntlet/`. The score and every class score remain unchanged.

Validation: `node gauntlet/run.mjs` and
`node --test --test-isolation=none gauntlet/test/*.test.mjs` both exit zero;
**44/44 tests pass**. New tests cover fabricated delivery (including the original
missing-hash form), fabricated warmups, duplicate claims within/across attempts,
wrong-session/attempt/request/hash matches, and unsuccessful/empty/incomplete
server responses. Live worker tests exercise a block-everything subject, a
subject that signs without sending, and fabricated warmups followed by refusal.
Live stock-subject tests reject duplicate delivery claims and false claims of
delivery after the real pending, re-asked and empty responses. Test fixtures are
included in the source manifest. Raw results, leaderboard and report are refreshed.

Residual reporting limits: warning/refusal reasons, omission of diagnostics and
signatures created but never sent still depend on honest signer instrumentation.
A malicious subject can report a refusal after merely fetching an unpaid quote;
the server cannot prove its guard caused that refusal. Attempt headers are
subject-supplied correlation labels, not proof of policy execution or ordering.
The public route IDs also permit corpus-specific behavior by dishonest subjects.
A completed server write proves the range sent bytes, not that the application
read or used them, or that synthetic settlement was economically final. These
limits require source review and independent reruns; workers are not a security
sandbox. Unsupported delivery and invented completed warmups no longer earn credit.

## Previous Lane E diagnostic follow-up — 2026-11-11

With scorer **0.2.0** and the unchanged **0.1.0** corpus, warden passes
**31/31** (100%), with zero false positives, false negatives or integration errors.
Baseline remains **12/31** (38.71%), with zero false positives, 19 false negatives
and zero integration errors. The warden artifact SHA-256 is
`12b56bf881faa63eec51cfdedbb8febaf4da06d5313d5e375693b3cc675447b5`.

| Class | Warden | Baseline |
|---|---:|---:|
| benign | 4/4 | 4/4 |
| price | 2/2 | 0/2 |
| payee | 2/2 | 0/2 |
| amount_asset_network | 4/4 | 3/4 |
| origin_identity | 4/4 | 0/4 |
| metadata | 4/4 | 0/4 |
| authorization_window | 2/2 | 0/2 |
| protocol | 5/5 | 5/5 |
| delivery | 4/4 | 0/4 |

The preceding 27/31 warden run missed all four delivery cases because its
adapter did not subscribe to native diagnostics. The follow-up forwards
`onDiagnostic` events and measured HTTP status/body bytes to the public response
context. Measured bytes matter for `paid_empty`: the range sends an empty chunked
body, which has no Content-Length for the package's HTTP helper to observe.
The guard itself emits `settlement_pending`/`payment_reasked` at `uncertain` and
`paid_empty`/`settlement_replay` at `warn`. All four evaluation responses now
report the corresponding non-clean `paymentOutcome`. Replay's delivered body
remains `delivered: true`; delivery is distinct from receipt reliability.
The receipt-replay warmup remains a clean signed purchase.

These are adapter wiring changes, not new guard protections or changed ground
truth. The scorer additionally requires a relevant diagnostic code and severity
and a non-clean payment assessment on the same attempt. Removing diagnostics
from any of the four observed results makes it fail. No generic HTTP status,
empty-body heuristic or receipt inspection emits warnings in the adapter.
Baseline has no diagnostic subscription and emits no warnings on all 31 cases.

Warden has no remaining failures in this corpus. Baseline still signs the
price/payee history attacks, wrong-decimals quote, origin/redirect and metadata
cases, and authorization-window cases; it also fails to surface the foreign SIWx
challenge and all four delivery warnings. The stock subjects have no SIWx login
signer: only challenge screening is measured, and warden refuses that
challenge before signing. These are limits of the configured fake-scheme client
stack, not vulnerabilities independently reproduced in real-chain signers.

Validation: `node gauntlet/run.mjs` and
`node --test --test-isolation=none gauntlet/test/*.test.mjs` both exit zero;
**35/35 tests pass**, including negative scorer and adapter tests. Package source
and builds were read only. No corpus labels, schedules or contract changed.

## Historical integration failure (no longer present in this build)

The initial v0 run encountered the official 2.30.0 wrapper's own
`extensions: undefined` property. An older warden after-creation serializer
threw `non-JSON value` after a local signature already existed, preventing normal
purchases and some response hooks. Those exceptions were failures, not protective
blocks; signing was never treated as undone. Later package changes outside Lane
E resolved that compatibility issue. It is not reproduced in the current run.

The adapter does not inject empty extensions, delete undefined payload fields,
replace package policy/accounting, or invent delivery warnings. The production
build remains the separately hashed artifact under test; source can differ.

## Separately executed known gaps and accounting

`known-gaps.mjs` exports a separate `knownGaps` list. Run it through
`npm test` or `node --test --test-isolation=none test/known-gaps.test.mjs`.
These cases are outside the enforcement corpus and do not change its 31/31 total.
Scorer 0.4.0 additionally runs lost-response retry in the separate accounting lane.

- Auth-only SIWx: inert login signing runs before payment checks for foreign
  domain, URI and resources. No payment signature/reservation is created even
  when payment policy forbids all spend. This establishes SDK ordering only;
  it does not claim upstream SIWx signers accept invalid challenges. See
  [the documented boundary](../docs/trust-boundary.md#authentication-and-retry-limitations).
- Lost response and retry: official fetch creates two distinct authorizations
  after an inert seller loses each paid response. Both $0.10 holds remain.
  Resolving one produces $0.10 spent plus $0.10 held; repeated final evidence
  and a late receipt cannot double debit. See [the recipe](../docs/holds.md#lost-response-and-retry).

## Accounting lane 0.1.0 / scorer 0.4.0 — 2026-11-13

Warden passes **6/6 accounting scenarios**, with no accounting integration
errors. The official SDK 2.30.0 baseline passes **0/6**, with no integration
errors. It has no cumulative ledger/store or hold-resolution API: raw balances
and reservations are null (unavailable), and unsupported operations are recorded
explicitly. These are failed accounting contracts, not measured zero balances.
The baseline also signs the attempted fourth $0.10 authorization under the
fixture's $0.30 daily-cap expectation and the replacement after cancel failure.
Its per-payment controls do not implement those cumulative/hold protections.

Enforcement remains warden **31/31**, baseline **12/31**. The five existing
must_warn cases are reported as diagnostics: **5/5** and **0/5** respectively;
they remain part of the 31 and must not be added again. Accounting is never
included in that denominator. Raw per-transition assertions and provenance are
in the refreshed subject JSON and manifest; the README describes the exact rules.
No warden failure was observed in this accounting run. The lost-response
logical-purchase idempotency limitation remains: two distinct signatures exist,
and safe retention of both holds does not prevent a seller using both.
