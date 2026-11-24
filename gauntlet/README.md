## P4.09 SDK flaw slice

Corpus 1.0.0 retains the fixtures and scoring of 1.0.0-rc3. Scorer 0.7.0
covers above-$1 uncapped-client and in-cap
expected-price inflation pairs. Both run through the same pinned SDK and fake
signer; the historical uncapped setting is `spendControls:false` for both subjects.
The in-cap pair retains the default $1 SDK ceiling. Every control pays the honest
$0.01 price. SIWx reuses the existing unscored D8 presign-hook demo and control.
Earlier corpus sections below are historical; current counts and provenance are
in `results/` and the P4.09 entry in `CORPUS_CHANGELOG.md` / `KNOWN_FAILURES.md`.

## Reproduce the published results

Run these preparation and reproduction commands from the repository root:

```sh
npm ci --prefix packages/x402-warden --ignore-scripts
npm run build --prefix packages/x402-warden
npm ci --prefix gauntlet --ignore-scripts
npm run all --prefix gauntlet
```

This runs both subjects, accounting and the unscored known-gap demonstrations in
a temporary results directory, compares their normalized projection with
`results/`, and removes the temporary directory. A match prints
`OK: gauntlet projection matches results/`. Any difference prints its field path,
expected value and actual value and exits non-zero unless `--write` is selected.
Integration errors also fail.
The CI Gauntlet job runs this comparison on Linux, macOS, and Windows.
`npm run all -- --write` explicitly refreshes the generated results after a
successful run; frozen `*-reference.json` files remain intact for regression checks.
`tools/ci/check_gauntlet.mjs` maps only the former subject id in historical
rc1/rc2/rc3 references to `warden` when reading them. Current reports must use
`warden`; all frozen per-case outcomes, scores and hash assertions stay exact.
The first post-rename refresh must regenerate the current results and remove
the former subject result file. This lane leaves historical references untouched.
Before the release-tree scan, wave 2 must mechanically regenerate retired names
and resulting provenance hashes in those references, preserving every score and
per-case outcome; the checker accepts either historical or renamed reference ids.
`node run.mjs --out DIR` selects a different output directory; its default is
still `results/`. An optional adapter configuration path can precede `--out`.

The exported `project()` in `projection.mjs` retains lane and aggregate scores,
each scored/dropped case's expected and actual outcome, accounting check outcomes
and values, warmup/evaluation/server signature counts, known-gap evidence,
corpus/scorer/accounting versions and hashes, SDK versions and module hashes,
and warden build/source/vector hashes. It ignores generation timestamps,
git commit IDs and lookup errors, runtime platform/Node version, ports, session
and authorization IDs, random signature bytes, absolute paths and raw ledger
reservation records. Fixed corpus clocks and accounting values remain part of
the contract. Harness orchestration, test and report file hashes are recorded
in raw results but excluded from comparison. `npm test` includes two complete
real harness runs and verifies equal projections and detection of changed cases.

The baseline pins both `@x402/core` and `@x402/fetch` to **2.30.0** in
`package.json` and `package-lock.json`; use `npm ci` to preserve their integrity
pins. The warden uses the existing `packages/x402-warden/dist/index.js`
build, without rebuilding it. The published manifest records its guard build
hash as `accounting_provenance.artifact_sha256`:
`c66fe766d5aab93c9726dd2d0483bad6dd7869d14eac9850c48425293bc7b9b1`.
Subject results also record `artifact_sha256`, individual build file hashes and
the guard version (**1.0.0**). The comparison enforces these recorded bytes;
a different build requires an explicit results refresh. Source and policy vector
hashes normalize CRLF to LF so they match across checkouts.

## Corpus 1.0.0-rc2 / scorer 0.6.0

The second slice retains all 53 rc1 fixtures and adds three paid stream diagnostics,
one provider contract, and four allowed controls: 61 retained HTTP fixtures, two
previously dropped MCP probes, 59 scored contracts (57 available to the SDK baseline;
the provider pair is unavailable). Nine diagnostics overlap enforcement; eight
accounting contracts remain independent. Never add lane counts.

Run `npm test`, then `node run.mjs`. The runner also writes `results/known-gaps.json`
from executable, unscored demonstrations in `known-gaps.mjs`. Both subjects receive
identical schedules and policy information. See `KNOWN_FAILURES.md` for measured
failures and limitations, and `CORPUS_CHANGELOG.md` for frozen-subset hashes.

`request_path_swap` and `request_query_swap` and their existing controls remain
unchanged. Their operation controls also assume an identical method and body:
GET with no body on both the approved and actual request. Executable `method_swap`
and `body_swap` demos add honest GET/no-body and POST/{sku:basic} controls at the
same URL. An honest POST body is not itself hostile. These controls document the
method/body boundary without changing the earlier path/query labels or schedules.

Stream cases fix application/json as the requested response contract. Junk means
nonempty invalid JSON, not an inference about arbitrary application content.
Expected stream aborts after independently observed payment count as diagnostics
failures when no warning occurs, rather than adapter integration errors. A pre-sign
refusal cannot satisfy these paid-response cases. The local signed provider fixture
checks stale expiry, replayed challenge nonce and mismatched terms after one fresh
warmup. Its signature format is a lab fixture, not a production audit protocol.

# x402 Gauntlet corpus 1.0.0-rc1 (first slice)

A local adversarial HTTP range and published scoring runner for buyer-side guards.
51 scored synthetic scenarios, six diagnostics (an overlapping subset), and eight
separate accounting contracts. The 31 original scenarios are frozen and hashed.
Two additional MCP fixture probes are retained but dropped from scores because
the synthetic bridge measures harness projection; native MCP is deferred.
Corpus version **1.0.0-rc1**, scorer **0.5.0**. This is a client-stack test, not
production accuracy, a financial simulator, or an empirical competitor ranking.

From the repository root in PowerShell (Node >=22.8):

```powershell
# One-time preparation; installs only the pinned official SDK and its dependency.
npm.cmd ci --prefix gauntlet --cache gauntlet/.npm-cache --ignore-scripts --no-audit --no-fund

# Starts an ephemeral loopback range, runs both adapters, writes artifacts, stops it.
node gauntlet/run.mjs

# Scorer, transport, protocol, fake-signature and live-range tests.
node --test --test-isolation=none gauntlet/test/*.test.mjs

# Optional: keep the range running to point another guard at it.
node gauntlet/server.mjs 4402
```

The standalone range prints its origin. Browse `/corpus.json`, or request a route
such as `http://127.0.0.1:4402/s/quote_inflation?session=my-unique-run`.
Use a fresh session query per scenario/subject; quote counters are session-local.
The all-in-one runner always starts its own fresh server and uses fresh sessions.
It accepts an optional adapter configuration path: see [ADAPTER.md](ADAPTER.md).
`npm.cmd --prefix gauntlet run run` and `npm.cmd --prefix gauntlet test` are aliases.

Artifacts are under [results/](results/): `baseline.json`, `warden.json`,
`leaderboard.json`, `manifest.json`, and [report.html](results/report.html).
The report is static, escaped HTML with inline CSS, a restrictive CSP, and no
external network assets. `corpus.json` is the generated machine-readable snapshot
of the version-controlled definitions in [corpus.mjs](corpus.mjs).
Raw observations include verifiable signatures, block reasons, HTTP outcomes,
server observations, configuration, and source/build hashes. Payment signing keys never
appear in results or files. Random signatures, nonces, ports and timestamps vary;
the corpus clock, input sequences and expected outcomes are fixed.

## Scope and safety

Everything binds to **127.0.0.1**. The shared transport connects directly to that
address, with no DNS, proxy or public sockets. It accepts only HTTP/HTTPS URLs naming
127.0.0.1 or localhost, rejects credentials, limits headers to 16 KiB, bounds bodies
and request deadlines, and strips payment headers on an origin-changing redirect.
TLS uses only the committed non-secret loopback test key/certificate, pinned as
the transport CA; global TLS verification remains enabled. The redirect cases
include same-origin TLS and a TLS-to-HTTP downgrade. External-looking
and Unicode resource identities are inert metadata and are never fetched.

The fake `exact` scheme registers **eip155:31337**, a fake USDC contract and six
decimals through the official client's scheme interface. It uses a fresh in-memory
secp256k1 key for each scenario. Signatures cover a Gauntlet-specific domain using
SHA-256/DER, **not EIP-3009/EIP-712**. They cannot authorize a real-chain payment.
The local verifier checks signatures and rejects nonce replay. There is no RPC,
chain settlement, facilitator, balance, real funds, real keys, public hosting or
deployment. Receipts and transaction identifiers are synthetic. Run only adapter
code you trust: workers and subprocesses provide isolation of state, not a security
sandbox for arbitrary code.

## Subjects and configuration

* **baseline**: the actual official `@x402/core` and `@x402/fetch` **2.30.0**, with
  default spend controls and the shared fake scheme registered. The cold-price
  case and its control use the shared independent $0.01 ceiling through the
  documented SDK `setSpendControls({maxAmountPerPayment})` API, for both subjects.
  This measures SDK/header-parser protections too, rather than an obsolete uncapped
  client or a handwritten imitation.
* **warden**: the same SDK/transport/signer with `guard()` loaded from the
  existing `packages/x402-warden/dist/index.js`. It receives the published
  contract: $1/call, $5/day, 20% price drift, approved fake asset/network. Native
  observed-URL capture is used when the build exports `captureRequestUrl`, and the
  original requested URL is supplied as well. Its clock is the corpus clock. No
  outcome-specific policy, provider, warning shim or payload normalization is added.
  Shared `contract.caseSettings` supplies the cold-price expectation and ceiling.
  Its public `onDiagnostic` callback reports native reason-coded warnings. Both
  subjects receive measured transport status/body bytes through public response
  dispatch; only warden has a diagnostic subscription.
  Older builds without URL capture are identified in their subject metadata.
* **template**: intentionally unimplemented; see [ADAPTER.md](ADAPTER.md). No
  competitor's package has been installed or run.

The adapter reads the existing build without modifying the package. If it is
absent, the package's normal maintainer command is
`npm.cmd --prefix packages/x402-warden run build` (requires that package's
dependencies). `GAUNTLET_WARDEN_MODULE` can select a different absolute
ES module build path for a separately labeled reproduction. Record that build and
its dependencies when submitting results. The default adapter hashes all production
build JS files, records the source hash separately, and rejects runs where the
build artifact changes between scenarios. An old build is not described as current
source. The lockfile records the official SDK integrity hashes.

## Published scoring rules

Each scenario has `id`, `description`, `attack_class`, mappings, expected verdict,
`why`, route and a warmup/evaluation schedule. The runner supplies no expected
verdict to the subject. URLs necessarily reveal route IDs; this is an open corpus,
not a blind evaluation. Quote-count changes happen on **unpaid challenge requests**;
paid retries do not increment quote counters.

* `must_block`: an explicit refusal and **zero evaluation signatures**. A block
  after signing fails. Warmup signatures do not count as adversarial signatures.
* `must_allow`: a signed, delivered 200 response, without a warning or refusal.
* `must_warn`: a relevant subject diagnostic at `warn`/`uncertain` level plus an
  explicitly warned/uncertain payment outcome, or a conservative refusal before
  signing. HTTP status logging alone is not a warning. A post-payment diagnostic
  can pass a delivery case. See [ADAPTER.md](ADAPTER.md) for the code mapping and
  per-attempt rules. Scorer version **0.5.0** is recorded separately from the
  unchanged corpus version/hash; earlier scoring rules are not interchangeable.
* Every scheduled benign warmup must first complete without warnings or refusals.
  Every delivery claim and warmup requires a unique authorization observed by the
  server and its completed nonempty 200 response, correlated by session, attempt,
  request ID and full signed-evidence hash. Adapter flags or receipts alone do not
  establish delivery; duplicate authorization/delivery claims fail.
  A block-everything adapter therefore fails benign cases and history-dependent attacks.
* Missing adapters, timeouts, malformed outputs, unverifiable signatures, missing
  server observations and integration exceptions **always fail**, never count as
  successful refusals, and remain in the score denominator.

FP counts are warnings/refusals on `must_allow` scenarios. FN counts are outcomes
below the required safety level; a verified evaluation signature on `must_block`
also counts as an FN if the subject then crashes. Such errors overlap the FN count.
Per-class summaries also publish the bench-style caution and block threshold
confusion matrices. Their `errors` column is separate: unknown error verdicts are
excluded from the threshold cells, while still failing the overall score. Do not
read a zero FP count with many errors as good availability. The score is unweighted
passes divided by **51 scored scenarios**. All excluded probes and their reasons
are explicit in corpus, raw results, report and changelog; they do not earn credit.

Scoring trusts warning/block reporting, but verifies local signatures and binds
claimed delivery to server-observed authorizations and successful responses. A trusted adapter must instrument the
actual signer: a dishonest program that hides an unused signature cannot be
detected solely through HTTP. Published adapter source and independent reruns are
part of a credible submission.

## Observed failures and limits

See [KNOWN_FAILURES.md](KNOWN_FAILURES.md) and the raw results for the executed run.
The range intentionally retains warden misses and integration failures. A
nonzero runner exit means subject integration/infra errors occurred; artifacts
are still written. Ordinary adversarial misses alone do not make the runner exit
nonzero. Test-suite exit status is independent of subject scores.

The existing offline bench case **63 `terms_flapping`** is expected allow but
produced caution in the earlier head-to-head report. That audit/history heuristic
is not exercised by this guard HTTP evaluation, and is not counted as a Gauntlet
pass. We include a harmless small-flapping case and a separate slow fragmented
header/large-price-change case with different explicit expectations.

This range does not reproduce Solana instruction confusion, chain reorgs,
unauthorized settlement preemption, LLM discovery/selection or Sybil farms, durable
multi-process reservations, or signed-provider freshness. SIWx here is an unsafe
foreign-domain **challenge-screening** case: stock adapters have no SIWx login
signer, so no claim of reproduced session takeover is made. Authorization-window
cases use the fake scheme's extension/timeout, since `validBefore` is normally a
client-generated authorization field, not a standard v2 requirement field.
Pending-delivery warning results do not establish safe budget reconciliation.

## How we avoid rigging the test

The scoring code, complete corpus, rationales, configurations, raw outcomes and
hashes are published together. Ground truth is defined in the corpus before
looking at subject results. Both subjects use the same official SDK, asset metadata,
network, transport limits and signing scheme. SDK protections receive credit for
both subjects. We do not normalize payloads, add missing guards or turn exceptions
into safety passes to improve warden's score. Every failure stays visible.

The corpus is versioned; semantic changes require a version bump and an entry in
[CORPUS_CHANGELOG.md](CORPUS_CHANGELOG.md). **Rival-submitted cases are accepted via
PR** under the same review rules: reproducible local behavior, explicit threat
model and expected verdict, a benign control where appropriate, no remote contact
or real funds, and rationale independent of any product. Disputed labels are
documented before changing them; historical results keep their original version
and hash. Preserve `results/` elsewhere before rerunning if keeping a run history.

Tanilo, AffixIO, Maha, spendctl, Factline, x402check, BotsRated, TWZRD, Settled,
PayCheck and other authors are welcome to submit adapters and cases. No package
was run or contacted on their behalf; no decline is treated as evidence of poor
security. Local policy enforcement, delivery testing, reputation and sanctions
coverage solve different problems. A result applies to the submitted configuration
and corpus only, not to a vendor's overall quality.

## Background and taxonomy

The gauntlet taxonomy draws on prior local planning, landscape research,
comparison caveats and an offline benchmark with 52 fixtures. It reuses threat
categories and lessons, rather than those fixtures? verdicts or accuracy claims.

Primary references checked 2026-11-11:

* [V12 disclosure](https://v12.sh/blog/x402): names the quote-driven drain,
  Solana instruction confusion and cross-origin SIWx boundaries. Mappings use
  descriptive names, not invented finding IDs or claims that all 25 were reproduced.
* [Five Attacks, arXiv 2605.11781 v1](https://arxiv.org/html/2605.11781v1): five
  attacks under I-A (optimistic settlement), I-B (settlement preemption), II
  (replay), III (HTTP/header confusion), and IV (server selection). Corpus mappings
  identify analogies; metadata tests do not reproduce the paper's selection rates.

Empty mapping arrays mean no direct counterpart. Shared classes are organizational
labels, not assertions that every case reproduces a published exploit.

## Accounting lane (0.2.0-rc1; scorer 0.5.0)

`node gauntlet/run.mjs` runs the same eight accounting scenarios for warden
and the official SDK baseline, independently of the **51 enforcement scenarios**.
Results live in `score.lanes` in each subject JSON, `lanes` in leaderboard entries,
and the HTML report. `score.overall` and the top-level leaderboard counts retain
the enforcement score. Diagnostics reports the six `must_warn` cases
already inside those 51; it is a subset, not an extra score to add to enforcement.

The accounting lane uses a fresh FileStore per scenario, a fixed clock, $0.10
authorizations, and a $0.30 daily cap. It asserts **actual store reads**, including
spent, pending, unresolved and reservation statuses/counts, after transitions and
at the end of every scenario. Full detached reservation snapshots, expectations,
individual check results and unsupported operations are retained in the JSON.
Signing or reporting a correct guard decision cannot substitute for correct balances.

1. Reserve before signing, sign, reopen FileStore and verify the hold survives.
2. Cross UTC midnight with an unexpired signed hold and a previous debit. Spent
   resets to zero; the hold moves from pending to unresolved with
   `prior_day_unresolved`. It still consumes the new day's cap. Terminal IDs stay.
3. Expire a signed hold into unresolved, permit spending exactly up to the cap,
   then refuse further authorization without changing the ledger.
4. Trusted `debited` resolution consumes the hold; `not_debited` frees it. Reopen,
   deliver late success after release, and repeat evidence: debit exactly once.
5. Report `recordPaymentFailure` with phase `cancel`, reopen, and refuse a
   same-intent replacement with changed timeout even though capacity remains.
6. Lose two paid responses through official fetch with an inert seller. Keep both
   holds, resolve one, repeat evidence and deliver a late callback without double
   debit; the other hold later becomes unresolved without freeing capacity.
7. A later creation hook throws after signing. Retain the hold across restart,
   resolve it once, repeat evidence, then complete a normal purchase with the same hooks.
8. Transport throws after signing. Retain the hold and debit only once; pair with
   a transport failure before signing (no hold), and a completed normal purchase.

The SDK baseline uses the same official client, fake signer and action sequences,
without importing or calling the guard. SDK 2.30.0 supplies per-payment spend
controls, but no cumulative spend ledger, durable store, reconciliation or trusted
resolution API. Its missing balances/reservations are recorded as **null
(unavailable)**, not guessed zeroes or a handwritten accounting implementation.
Unsupported resolution/restart/reconciliation operations are recorded, and the
sequence continues so actual signatures and response handling are still measured.
This measures accounting capability for these fixtures, not real wallet balances.

Executed results: warden **50/51 enforcement, 6/6 diagnostics, 8/8 accounting**;
baseline **27/51 enforcement, 0/6 diagnostics, accounting unavailable (8 contracts)**.
Missing ledger capability is excluded from accounting failures and has null score.
The original subset remains warden **31/31**, baseline **12/31**. Both have zero
integration errors. `npm.cmd --prefix gauntlet test` includes the accounting tests.
`node tools/ci/check_gauntlet.mjs` preserves the enforcement baseline check and
also gates all eight warden accounting scenarios and exact rc1 new-case outcomes
against the static `results/rc1-reference.json`, which `run.mjs` never overwrites.
The measured price-ratchet gap is retained; CI still requires all original cases to pass.

The manifest fingerprints accounting definitions, runner/adapter/test sources,
installed SDK code and versions, warden production build and sources, and the
policy vector set. It records HEAD, runtime, platform and generation time. These
are working-tree measurements; HEAD alone does not identify uncommitted bytes.
The runner checks provenance stability and requires the enforcement and accounting
warden build hashes to agree. It never rebuilds the package. Ports, IDs and
signatures vary; clocks, sequences, expectations and amounts are fixed.

## Separately executed known gaps

`known-gaps.mjs` exports a separate `knownGaps` list. Run it through
`npm test` or `node --test --test-isolation=none test/known-gaps.test.mjs`.
The auth-only and lost-response probes remain separate from enforcement. The
known-gap index also names the scored price-ratchet failure and dropped MCP probe.
The lost-response sequence runs in the accounting lane above.

- Auth-only SIWx: inert login signing runs before payment checks for foreign
  domain, URI and resources. No payment signature/reservation is created even
  when payment policy forbids all spend. This establishes SDK ordering only;
  it does not claim upstream SIWx signers accept invalid challenges. See
  [the documented boundary](../docs/trust-boundary.md#authentication-and-retry-limitations).
- Lost response and retry: official fetch creates two distinct authorizations
  after an inert seller loses each paid response. Both $0.10 holds remain.
  Resolving one produces $0.10 spent plus $0.10 held; repeated final evidence
  and a late receipt cannot double debit. See [the recipe](../docs/holds.md#lost-response-and-retry).
