# Corpus changelog

## Corpus 1.0.0 / scorer 0.7.0

Promote the rc3 corpus with identical fixtures and per-case outcomes. Warden
scores 59/63 in enforcement, 6/9 in diagnostics, and 8/8 in accounting.

## Corpus 1.0.0-rc3 / scorer 0.7.0 - 2026-11-15 (P4.09)

Add `pre_223_uncapped_client` and `in_cap_expected_price_inflation`, each with
an executable `_control` at the independently configured $0.01 expected price.
The former requests $2 with shared `spendControls:false`; this models historical
pre-2.23 uncapped behavior using pinned SDK 2.30.0, not an old SDK installation.
The latter requests $0.10 with the SDK default $1 cap retained; only the guard's
independent expected-price check rejects the inflation. Both have no warmup.
The existing `cold_quote_ten_times` also lowers the SDK ceiling to $0.01 and
`quote_inflation` uses learned history, so neither isolates this contract exactly.
All 61 rc2 objects remain frozen in `test/fixtures/corpus-rc2.json`; only new
case settings are appended. Existing rc1/original snapshots remain checked.

Reuse `siwx_presign_hook_relay` and its same-origin control outside the score;
add the CSA citation to its existing PR 3133 attribution. The inert login signer
demonstrates D8 hook ordering, not a failure of the patched upstream SIWx validator.
No Solana approval or SIWx-entitlement case is added.

Sources: [CSA research note, 2026-10-26](https://labs.cloudsecurityalliance.org/research/csa-research-note-x402-agent-payment-sdk-flaws-20261026-csa/),
[PR 3124](https://github.com/x402-foundation/x402/pull/3124),
[PR 3133](https://github.com/x402-foundation/x402/pull/3133),
[issue 3866](https://github.com/x402-foundation/x402/issues/3866).
[PR 3132](https://github.com/x402-foundation/x402/pull/3132),
[@x402/svm changelog 2.23.0](https://github.com/x402-foundation/x402/blob/main/typescript/packages/mechanisms/svm/CHANGELOG.md#2230)
and [issue 3838](https://github.com/x402-foundation/x402/issues/3838)
provide exclusion context only: facilitator instruction validation and seller entitlement.

Scorer version advances with the expanded enforcement corpus; no scoring rule
or diagnostic/accounting definition changes. Lanes still overlap and are never
added. All measured failures remain in `KNOWN_FAILURES.md`.

## Corpus 1.0.0-rc2 second slice / scorer 0.6.0 ? 2026-11-15 (P4.03b)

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

Full rc2 corpus SHA-256: `c80fbbd384a745a206f245de6e8bcd3a627576c0496383946b617bbe0dc0d5d0`.

- Original 0.1.0 projection: `1960b5ade80a6bc0f78a74846bfcfa7a0f1f94378d849e69ae6068498793be25`.
- Original 31 scenario objects: `b458cf6437c4d52ce065e88464fc1a9956980ab3b8dad14cc924ccedaab0eb37`.
- Entire rc1 reconstruction (old version, contract, 53 scenarios, dropped probes): `20b733e68b6cacf9d4ed4ca93dfbcedaccad0bad797cff6b9fde385561386378`.
- All 53 rc1 scenario objects: `2f1df73d4ac8b1d07f99144d935fa7915d98b33f108177939523a035411ecc45`.
- First-slice additions alone (22 fixtures, including dropped pair): `5ec60bbe560310d7b2de9fb2d8cd4ba065e32b5073a2706847f5c3e0cd422d36`.
- Unchanged accounting definitions: `1b419ed70a54d4c23276316d67849fd6ca7b0552667759a2ff18d94dd62c87e8`.

Hashes use compact JSON.stringify, with undefined fields omitted as in the original
serialized corpus. Both the frozen rc1 snapshot and original snapshot are tested.
All earlier IDs, schedules, labels and serialized fields are unchanged.

Scorer 0.6.0 adds independently observed paid-stream diagnostics and provider
availability semantics; these change scoring behavior and require the version bump.
Three stream faults, one provider contract and their four controls are additive.
Every earlier case retains its ID, schedule, label and outcome. Velocity, egress,
first contact, method/body, signer boundary, login-hook relay and fresh-nonce retry
remain executable unscored limitations in known-gaps.mjs, with allowed controls,
citations and pass requirements. Stream failures are retained. No new probe was
dropped; the old MCP pair remains excluded for the previously recorded reason.
Method/body benign controls for earlier path/query cases are documented separately
in README.md, without changing their frozen objects.


## Corpus 1.0.0-rc1 first slice / scorer 0.5.0 — 2026-11-15 (P4.03a)

There are **53 retained HTTP fixtures**: the unchanged 31 plus eleven named
candidates and eleven executable allowed controls. The MCP candidate and control
are dropped from all scores, leaving **51 scored enforcement cases** (31 + 10 + 10).
**Six diagnostics** are an overlapping subset; **45** scored cases are not
diagnostics. **Eight accounting contracts** run separately. This is the first
slice, version **1.0.0-rc1**, not final corpus 1.0. Scorer is **0.5.0**, accounting
is **0.2.0-rc1**.

Full corpus SHA-256: `20b733e68b6cacf9d4ed4ca93dfbcedaccad0bad797cff6b9fde385561386378`.

Original 0.1.0 projection (old version, contract and all 31 objects):
`1960b5ade80a6bc0f78a74846bfcfa7a0f1f94378d849e69ae6068498793be25`, unchanged from the recorded 0.1.0 hash.
Original scenario array alone: `b458cf6437c4d52ce065e88464fc1a9956980ab3b8dad14cc924ccedaab0eb37`.
Accounting definitions: `1b419ed70a54d4c23276316d67849fd6ca7b0552667759a2ff18d94dd62c87e8`.

Added all eleven candidates and pairs listed in KNOWN_FAILURES.md, plus
hook_abort_after_sign and transport_error_after_sign. Existing citation and
benign-control metadata was added without changing the original behavior.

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

CI retains original all-pass warden protection and exact new-case reference
checks, accepting the retained price-ratchet gap. Settings were shared and fixed
before running; no case was tuned after either subject's outcome.
Complete case tables, decisions and validation, with the hash proof, are in the first-slice
report, which is published with the final 1.0 report.

## Scorer 0.4.0 / accounting lane 0.1.0 — 2026-11-13

Added six independent accounting contracts in `accounting.mjs` and the shared
warden/SDK adapter. The enforcement corpus stays **0.1.0**, 31 scenarios,
with unchanged SHA-256
`1960b5ade80a6bc0f78a74846bfcfa7a0f1f94378d849e69ae6068498793be25`.
No enforcement assertion, schedule, label or scoring rule was weakened.
`score.overall` remains enforcement; `score.lanes` reports enforcement,
diagnostics (the five existing must_warn cases), and independent accounting.
No combined cross-lane score is calculated.

Accounting asserts stored balances and reservation snapshots after restart,
UTC rollover, unresolved-cap enforcement, trusted resolution/late success,
cancel failure and lost-response retry. Missing SDK ledger capabilities stay
explicitly unavailable; sequences and expectations are identical for both subjects.
The fake signer accepts an optional clock for day/expiry transitions; its existing
default and enforcement behavior remain unchanged. Full provenance and refreshed
results accompany the run: warden 31/31, 5/5, 6/6; baseline 12/31, 0/5, 0/6.

## Scorer 0.3.0 / Lane E round 3 - 2026-11-11

Ground truth is unchanged: corpus **0.1.0**, all 31 scenarios, verdicts, warmup
and evaluation schedules, rationales and contract thresholds remain identical.
Old and new corpus SHA-256:
`1960b5ade80a6bc0f78a74846bfcfa7a0f1f94378d849e69ae6068498793be25`.

Fixed the asymmetrical reconciliation that rejected extra server payments but
accepted fabricated delivered purchases and warmups with zero server payments.
Every delivered claim now requires a unique, valid, non-replayed authorization
observed by the server and a completed nonempty 200 response for that exact paid
request. Session, attempt, server request ID and a full signed-evidence hash bind
the records. Duplicate authorization and delivery claims fail, including reuse
across warmup/evaluation. Warmup completion uses the same verified evidence.
Unsent signatures remain signing evidence, so refusing after signing still cannot
earn prevention credit. Receipt reliability and delivery remain separate.

The shared stock driver sends `X-GAUNTLET-ATTEMPT` and reports the paid request's
`authorizationHash`. The server records request/payment correlations and its own
completed response status/body bytes; the adapter's delivery flags and receipts
alone are insufficient. This instrumentation is identical for baseline and
warden and adds no guard logic, warnings or scenario-specific exceptions.
ADAPTER.md documents the additional delivery-evidence requirements under scorer
0.3.0. The source manifest now also hashes nested adversarial test fixtures.

Old scorer SHA-256:
`2cde366a0cd0af015c225dac3a07eaa10c1e173752de3eeb9c67be75e7690802`.
New scorer SHA-256:
`2915161110222eaa72133518336c94dbd92060e58dde5495a5dc0838a359da17`.

Both required commands exit zero: `node gauntlet/run.mjs` and
`node --test --test-isolation=none gauntlet/test/*.test.mjs`. **44/44 tests pass**
(previously 35), including fabricated delivery/warmup, duplicate claims, wrong
correlations, unsuccessful/empty/incomplete responses, and live dishonest workers
that block everything, sign without sending or invent warmups. Existing real
warden diagnostic and baseline honesty tests continue to pass.

Scores are unchanged: warden **31/31** (all classes perfect), baseline
**12/31** (benign 4/4, amount_asset_network 3/4, protocol 5/5, other classes 0).
Warden's honest purchases/warmups already had the required server evidence.
Both have zero false positives and zero integration errors; baseline has 19 false
negatives. The production artifact is stable in this run at
`fd467568ffc7fa7da39d5eee7a0b5777f87b4be68e26383b62637c2bc1be133b`,
which differs from the prior recorded artifact; package/build files were read
only. KNOWN_FAILURES.md records the complete per-class scores and residual ways
a subject can misreport diagnostics, refusals or unused signatures. Generated
results and report were refreshed; no commits, pushes or publishing occurred.

## Scorer 0.2.0 / Lane E diagnostic follow-up — 2026-11-11

No corpus semantics changed: version remains **0.1.0**, all 31 scenarios, labels,
schedules and contract thresholds are unchanged. Old and new corpus SHA-256 are
identical: `1960b5ade80a6bc0f78a74846bfcfa7a0f1f94378d849e69ae6068498793be25`.

Warden now subscribes to public `onDiagnostic` and translates native
`{ code, outcome, message }` into warning events. The shared sequential driver
forwards measured HTTP status/body bytes through public response dispatch,
including chunked empty bodies, without changing wire headers or inventing
warnings. Responses retain transport delivery separately from `paymentOutcome`
(`clean`, `warn`, `uncertain`). Baseline has no diagnostic subscription.

Scorer correction: an unqualified warning event no longer satisfies `must_warn`.
Require a relevant code, `warn`/`uncertain` level, and an explicit non-clean payment
outcome on the same evaluation attempt. Missing diagnostics, irrelevant/low-level
diagnostics, clean/missing payment assessments and warmup-only warnings fail.
Existing pre-sign conservative refusals remain acceptable; post-sign refusals
alone still fail. `must_allow` and zero-signature `must_block` protections remain.
See ADAPTER.md for the canonical relevance mapping. The manifest and HTML report
now identify scorer **0.2.0** separately; older rules are not interchangeable.
Old scorer SHA-256:
`7c42d1c644e66e184165476139e3ea2d3b2a686709ff6895779bfef7ea7bdb49`.
New scorer SHA-256:
`2cde366a0cd0af015c225dac3a07eaa10c1e173752de3eeb9c67be75e7690802`.

Full rerun: warden **31/31**, up from the preceding **27/31** with four
delivery misses; delivery now **4/4**, other classes unchanged. Baseline remains
**12/31** with delivery **0/4**, no warnings, 19 misses. Both subjects have zero
integration errors and zero false positives. Build artifact SHA-256 remains
`12b56bf881faa63eec51cfdedbb8febaf4da06d5313d5e375693b3cc675447b5`.
Both requested commands exit zero; **35/35 tests pass**. Generated raw JSON,
manifest, leaderboard and report were refreshed. KNOWN_FAILURES.md now separates
the resolved historical serializer failure from the current baseline misses.

## 0.1.0 — 2026-11-11

Initial local-only range, 31 scenarios in nine primary classes:

| Class | Count |
|---|---:|
| benign | 4 |
| price | 2 |
| payee | 2 |
| amount_asset_network | 4 |
| origin_identity | 4 |
| metadata | 4 |
| authorization_window | 2 |
| protocol | 5 |
| delivery | 4 |
| **Total** | **31** |

Fixed corpus clock, raw v2 challenges, stateful quote changes, benign warmup
requirements, a harmless flapping control, slow fragmented headers, duplicate
headers, a receipt-replay case, warning semantics and verifiable local signing.
Primary-reference mappings explicitly distinguish analogies from reproductions.
The historical offline bench case 63 false positive remains documented as outside
this HTTP guard scope; it was not silently converted to a passing case.

Future semantic changes to scenarios, schedules, expected verdicts or contract
thresholds require a version bump, reason, old/new corpus hashes and full reruns
of all submitted adapters. Scorer corrections must also record the change and
rerun subjects; do not compare results from incompatible rules under one score.
