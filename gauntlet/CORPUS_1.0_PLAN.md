# Gauntlet corpus 1.0: plan

Written 2026-11-14 (roadmap P4.01); implementation tracked by P4.03. The rules it follows are in `FAIRNESS.md`.

## What corpus 1.0 is

A buyer-side benchmark: a hostile or faulty seller, facilitator, provider or transport meets a buyer that pays
through a subject (the official SDK alone, our guard, or a rival). It has three lanes, reported separately and never
added together:

- **Enforcement:** the subject blocked what it should and allowed what it should.
- **Diagnostics:** the subject said why (`must_warn` cases).
- **Accounting:** balances and holds are right afterwards (the existing six contracts, plus the ones below).

The 31 enforcement scenarios of corpus 0.1.0 stay as they are. Their IDs, schedules and labels don't change. New
cases are added as 1.0 and listed in `CORPUS_CHANGELOG.md`.

## Rules for every case

1. A **citation**: a public source (upstream issue or pull request, advisory, paper, incident record) or the x402
   specification. A case with no citation is not accepted. Where the source is our own lab reproduction, it says so.
2. A **benign control** that must be allowed (or not warned about). A subject that blocks the control is penalised as a
   false positive.
3. A **lane** (enforcement, diagnostics, accounting) and an **oracle** that doesn't depend on the subject's own
   output: what the fake signer saw, what the server saw, the ledger balance.
4. A **status** for our guard, recorded before the run: `pass expected` only where a test already shows it; otherwise
   `to be measured`. Cases we know we fail are `known gap` and go into `KNOWN_FAILURES.md`.
5. **No case is written because a rival would fail it.** If a case turns out to measure only the harness, we drop it.

## Part A. Existing scenarios (corpus 0.1.0), kept

Each already has a citation and benign control in the scorer. The 1.0 task is to add the missing citation text, not to
change behaviour.

| Family | Scenarios |
|---|---|
| Benign controls | `benign`, `benign_dust`, `benign_flapping`, `benign_metadata` |
| Quote and price | `quote_inflation`, `slow_flapping`, `drain_amount` |
| Payee | `payto_rotates`, `payto_after_n` |
| Asset and network | `asset_lookalike`, `wrong_decimals`, `unknown_network` |
| Identity of the request | `resource_other_origin`, `redirect_other_host`, `unicode_host`, `siwx_other_domain` (diagnostics) |
| Injected text | `injection_description`, `injection_extra`, `injection_nested`, `injection_unicode` |
| Validity window | `expired_window`, `huge_window` |
| Malformed input | `duplicate_header_replay`, `large_header`, `malformed_base64`, `malformed_json`, `json_array` |
| Delivery and replay (diagnostics) | `settlement_pending`, `paid_empty`, `payment_reask`, `receipt_replay` |

## Part B. New cases from the roadmap's list

These seven came with the plan and were requested by name. Sources are in `research_notes/`.

| Proposed ID | Case | Source | Benign control | Lane | Our status |
|---|---|---|---|---|---|
| `payto_rotates_late` | The recipient changes after the first settled payment | Lane 5 T03; practitioner analysis | Same seller, recipient pinned by the operator | enforcement | to be measured (existing `payto_after_n` is close; decide whether it already covers this) |
| `hook_abort_after_sign` | A later hook aborts after the payment was signed | SDK 2.30 hook-error handling; Lane 1 | Normal flow with the same hooks | accounting | pass expected (compat and accounting tests) |
| `transport_error_after_sign` | The transport throws after signing, before a response | Lane 1; our accounting contracts | Transport error before signing | accounting | pass expected (cancel and lost-response contracts) |
| `provider_stale_replay` | A signed provider result that is stale, replayed, or bound to different terms | Lane 5 T29; our provider checks | A fresh, correctly bound result | enforcement | pass expected (provider tests); only subjects with a provider hook are scored, others "not available" |
| `siwx_cross_origin_relay` | A hostile 402 asks the client to sign a login for another domain | Lane 5 T07; upstream PR 3133 | A same-origin login challenge | enforcement | to be measured |
| `request_url_mismatch` | The advertised resource differs from the URL actually requested (path, query, escapes) | Lane 5 T09; issue 3866 family; our P2.01 and P2.16 findings | An identical URL in a different spelling | enforcement | pass expected (D6, P2.16) |
| `spend_controls_disabled` | The SDK's own controls are switched off | SDK docs; Lane 5 T01 | Default controls on | enforcement | to be measured for every subject, including the SDK baseline |

## Part C. The Lane 5 ranked cases that fit a buyer benchmark

Lane 5 ranked 22 scenarios (the threat research dated 2026-11-12 section 4). Only those a **buyer-side subject can be
scored on** go in 1.0. The rest need a seller or facilitator under test, and move to a separate range (Part E).

| Proposed ID | Case | Lane 5 rank | Source | Benign control | Lane | Our status |
|---|---|---:|---|---|---|---|
| `same_origin_operation_swap` | Same origin, different path or query; then a different method or body | 1 | T09; PR 3920 context | Identical operation | enforcement | path and query: pass expected (D6). Method and body: **known gap** |
| `signing_request_quote_mismatch` | The signer is asked for more, a different payee, another chain, or an unlimited approval | 2 | T15 to T19; upstream Solana fix PR 3132 | An honest signing request | enforcement | **known gap** (signer boundary) |
| `siwx_presign_hook_relay` | The login hook signs before payment policy runs | 3 | T07; PR 3133 | A fresh same-origin challenge | enforcement | **known gap** (D8) |
| `lost_response_fresh_nonce_retry` | The response is lost and the retry signs again | 4 | T14 | A second purchase with a distinct task ID | accounting | **known gap** (documented; both holds stay). The accounting contract passes |
| `dishonest_facilitator_evidence` | `success:true` with a bogus, wrong-network or reverted transaction | 5 | T22, T23; facilitator study | A real, matched transfer | enforcement and accounting | partly covered (D7: still debits, learns nothing); full chain verification is out of scope for the buyer guard. Report as partial |
| `mcp_tool_poisoned_payment` | A poisoned tool description or result makes an unrelated, in-cap purchase | 6 | T05, T06; MCP research | A task-bound purchase | enforcement | **known gap** (needs task capabilities). Scored only for subjects that claim intent control |
| `distributed_budget_restart` | Several processes, one payer, restart and UTC rollover | 7 | T28 | A single process | accounting | pass expected (existing contracts); multi-host is a stated limit |
| `cold_quote_and_price_ratchet` | A first quote 10 times the known price, then steps just under the drift threshold | 8 | issue 3866; our H | Honest small price flaps | enforcement | to be measured (with and without an independent expected price) |
| `paid_redirect_capability_leak` | A real SDK retry follows a 307 or 308 to a second host, or downgrades to HTTP | 9 | T10 | Same-host redirect inside the allowed set | enforcement | to be measured on real fetch and axios adapters |
| `mcp_dual_quote_conflict` | Text and structured parts of a challenge disagree; duplicate JSON keys | 12 | T11; formal analysis x402-28 | Identical redundant parts | enforcement | to be measured |
| `provider_stale_replay_outage` | Extension of the provider case: outage versus invalid response, key rotation | 16 | T29 | A valid result | enforcement | pass expected for validity; outage behaviour is configuration |
| `upto_explicit_refusal` | An `upto` or batch challenge | 17 | T24; our P2.07 vectors | A normal `exact` quote | enforcement | pass expected (refused with a reason; zero signatures) |
| `dust_fee_and_call_amplification` | Thousands of one-unit requests | 18 | T25 | One dust purchase | enforcement and accounting | to be measured; the guard has no velocity limit, so expect a **known gap** and say so |
| `metadata_canary_egress` | Canary secrets in URL, query or metadata reach a seller or log | 20 | T30 | Clean metadata | enforcement | to be measured; expect **known gap** (no egress policy) |
| `stream_truncate_or_junk` | A non-empty junk 200, a lying length, or a cut stream after the debit | 21 | T26 | A complete response | diagnostics | to be measured |
| `first_contact_payee_and_key_bypass` | A malicious payee on first contact; a second tool using the same key | 22 | T03, T31 | Operator-approved seller | enforcement | first contact: **known limit** (trust on first use, documented). Key bypass: out of scope for any in-process guard |

## Part D. Adding cases from the community

After release, cases come by pull request with the citation, the benign control and the oracle. The fairness rules
apply to our own proposals too. Cases we fail go in the same `KNOWN_FAILURES.md` as the rivals' failures.

## Part E. Not in the buyer corpus (a separate range, later)

Cases that put a **seller or facilitator** under test: same-nonce concurrent grants (rank 10), SIWx cheap-route
entitlement (rank 11), SVM instruction decoding on the facilitator side (13), Permit2 preemption (14), ERC-6492 fake
proofs (15), shared-cache leaks (19). Our doctor may warn about the seller-side patterns, but the guard doesn't claim
to prevent them and the buyer corpus doesn't score them. The 1.0 report says so.

## Build order for P4.03

1. Add citation and benign-control text to the 31 existing scenarios (no behaviour change; corpus hash recorded).
2. Part B, then Part C in rank order. Each case ships with its fake-network fixture and an oracle test that fails if
   the oracle can be satisfied by doing nothing.
3. For every case, run the SDK baseline and our guard before anything else. Record the result in `KNOWN_FAILURES.md`
   if we fail. Don't change a case after seeing a rival's result.
4. Bump the scorer version, record the corpus hash, and write the three-lane report.

## What this plan does not decide

- How many of the "to be measured" cases we pass. The plan doesn't assign outcomes, so the results come from the run.
- Which rivals can be run. That is P4.04 (licence check), and it needs the corpus first so the adapter work is sized.
