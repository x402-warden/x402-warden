# What this does not protect against

Keep signer access, policy, ledger files and resolution functions outside
agent-controlled code. Read these limits before using a funded client.
[Trust boundary](trust-boundary.md) describes the supported deployment model.

## Which payments the guard signs

Checked 2026-11-15 against x402 v2, as used by the
[compatibility harness](../packages/x402-warden-compat/harness.mjs).
The guard signs `exact` payments on the `authorization` flow.
Unsupported schemes (`upto`, `batch`, and any unknown scheme) are refused before
signing with `scheme_not_supported`. Unsupported declared flows
(`batch-settlement`, `escrow`, `upfront`, and any other non-`authorization` flow)
are refused before signing with `payment_flow_not_supported`. These refusals
produce zero signatures; the codes are defined in the
[reason catalogue](../spec/policy/reasons.json).
These mechanisms need deposit and voucher accounting rather than single-payment
accounting. Session-based systems such as Stripe/Tempo MPP are not covered.
See the Gauntlet corpus case `upto_explicit_refusal` in the
[corpus plan](../gauntlet/CORPUS_1.0_PLAN.md#part-c-the-lane-5-ranked-cases-that-fit-a-buyer-benchmark).

| Limit | Consequence | Case or pending test, with file path |
|---|---|---|
| Method and body are unbound | Matching URL identity does not establish the operation or request payload. | `BINDING method` and `BINDING body` TODOs in [packages/x402-warden/test/gaps.test.ts](../packages/x402-warden/test/gaps.test.ts); strict xfails in [packages/x402-warden-py/tests/test_gaps.py](../packages/x402-warden-py/tests/test_gaps.py). |
| No native MCP support | The guard accepts only HTTP(S) payment resources. With the stock guard attached as a hook under the official `@x402/mcp` 2.30.0 client, an `mcp://` resource was refused before signing (`check_error`); an HTTPS resource identity supplied through existing options let an honest purchase through. The guard has no MCP parser. | Observations in [gauntlet/pilot-mcp/results/pilot.json](../gauntlet/pilot-mcp/results/pilot.json); unscored, one transport and one protocol revision only ([README](../gauntlet/pilot-mcp/README.md)). |
| Quote chosen by the client's parser | The guard sees only the requirements the payment client passes to its hook. With the official MCP client, a quote that differed between its structured and text forms was paid at the structured amount, and a text quote with a repeated `amount` key at the last one; the guard cannot refuse a disagreement the client has already resolved. | `dual_quote_conflict` and `text_duplicate_amount` in [gauntlet/pilot-mcp/results/pilot.json](../gauntlet/pilot-mcp/results/pilot.json): observations, not scores. |
| Signer boundary | Approved returned fields do not authenticate the actual cryptographic signing request. A bad signer or alternate signing path can bypass the guard. | `signer boundary` pending test in [examples/quickstart/known-gaps.test.mjs](../examples/quickstart/known-gaps.test.mjs); [authorization checks](../packages/x402-warden/test/authorization.test.ts) cover returned fields, not signer cryptography. |
| Receipt trust | Transaction IDs are checked for network syntax; the guard does not check chain state or authenticate seller claims. A fabricated, well-formed ID may teach history. Success still debits; malformed IDs produce receipt_unverified without learning. | `FORGED SUCCESS` and `D7 unverified` cases in [packages/x402-warden/test/gaps.test.ts](../packages/x402-warden/test/gaps.test.ts). |
| Gradual price increases | The learned price limit compares each quote with the latest settled price. A series of increases that each stay under the drift threshold is not stopped, and the total can be far above the first price. An independent `expectedPriceUsd` ceiling is the control for this. | `price_ratchet` in [gauntlet/KNOWN_FAILURES.md](../gauntlet/KNOWN_FAILURES.md) and [gauntlet/known-gaps.mjs](../gauntlet/known-gaps.mjs): both the guard and the SDK sign every step. |
| SIWx ordering | An authentication hook can sign before payment policy runs. Payment origin checks do not control this earlier boundary. | The SIWx ordering case in [gauntlet/known-gaps.mjs](../gauntlet/known-gaps.mjs), exercised by [gauntlet/test/known-gaps.test.mjs](../gauntlet/test/known-gaps.test.mjs); SIWx TODOs in [packages/x402-warden/test/gaps.test.ts](../packages/x402-warden/test/gaps.test.ts). |
| Lost-response retry | Retrying can create another authorization. Both holds remain until final evidence; there is no idempotent delivery retry. | `lost-response-retry` in [gauntlet/known-gaps.mjs](../gauntlet/known-gaps.mjs), plus `LOST RESPONSE RETRY` TODO in [packages/x402-warden/test/gaps.test.ts](../packages/x402-warden/test/gaps.test.ts). Read [holds](holds.md#lost-response-and-retry). |
| Single-host durability | FileStore expects cooperating writers on a local filesystem. NFS and distributed writers are unsupported. MemoryStore is ephemeral. | `multi-host ledger` pending test in [examples/quickstart/known-gaps.test.mjs](../examples/quickstart/known-gaps.test.mjs); implementation: [packages/x402-warden/src/store.ts](../packages/x402-warden/src/store.ts). |
| Windows power loss | The Windows path skips parent-directory fsync. Renamed directory entries may be lost after power failure. Process-crash checks do not establish power-loss durability. | `Windows power loss` pending test in [examples/quickstart/known-gaps.test.mjs](../examples/quickstart/known-gaps.test.mjs); process-crash scope: [packages/x402-warden/test/crash.test.ts](../packages/x402-warden/test/crash.test.ts). |
| SVM live validation | SVM is checked by policy but untested live. | `SVM live` pending test in [examples/quickstart/known-gaps.test.mjs](../examples/quickstart/known-gaps.test.mjs); dependency evidence: [verification/testnet/SVM_STATUS.md](../verification/testnet/SVM_STATUS.md). |
| Python live validation | The Python runner has dry-run evidence; live settlement has not been validated here. | `Python live` pending test in [examples/quickstart/known-gaps.test.mjs](../examples/quickstart/known-gaps.test.mjs); dry-run tests: [verification/testnet/test-dry-run.py](../verification/testnet/test-dry-run.py). |

The new pending tests name work still required; they contain no behavioral
assertions and must not be counted as validation. Existing TODOs and strict xfails
retain prevention expectations that the current implementation does not meet.

Sources: [guard](../packages/x402-warden/src/index.ts),
[store](../packages/x402-warden/src/store.ts), and the linked cases above.
