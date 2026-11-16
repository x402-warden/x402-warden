# Threat model

Place the guard between trusted client construction and payment creation. Treat
seller quotes, facilitator outcomes and agent-supplied requests as inputs to
check. Keep signer access, configuration, store access and hold resolution under
application control. The library does no authentication of callers resolving holds.

| Actor and capability | Control and trigger | Evidence and boundary |
|---|---|---|
| Seller raises a quote or changes its recipient | Blocks when configured per-call, daily, expected-price or learned drift limits are exceeded; blocks payee changes when a pin applies. | [guard.test.ts](../packages/x402-warden/test/guard.test.ts), [round4.test.ts](../packages/x402-warden/test/round4.test.ts). Without configured caps there is no corresponding amount ceiling. |
| Seller advertises another resource | Blocks origin/path or bound-query mismatches when transport observations are available. URL capture must belong to the adapter's HTTP client. | [gaps.test.ts](../packages/x402-warden/test/gaps.test.ts), [test_gaps.py](../packages/x402-warden-py/tests/test_gaps.py). Method and body remain unbound. |
| Seller embeds instructions in metadata | Blocks when screened fields match the implementation's instruction or control-character patterns. | [guard.test.ts](../packages/x402-warden/test/guard.test.ts), [policy implementation](../packages/x402-warden/src/index.ts). This is pattern screening, not general resistance to prompt injection. |
| Facilitator stalls, fails cancellation, or returns uncertain evidence | Retains signed or possibly signed capacity; blocks replacement when cancellation outcome is unknown. Explicit final evidence resolves holds. | [cancel.test.ts](../packages/x402-warden/test/cancel.test.ts), [authorization.test.ts](../packages/x402-warden/test/authorization.test.ts), [lifecycle.test.ts](../packages/x402-warden/test/lifecycle.test.ts). Receipt syntax does not authenticate settlement. |
| Agent attempts concurrent purchases or retries after response loss | Atomic reservation checks count pending and unresolved funds against the cap. Retry may create another authorization. | [store-lock.test.ts](../packages/x402-warden/test/store-lock.test.ts), [known-gaps.mjs](../gauntlet/known-gaps.mjs), [holds](holds.md). Every payer client must share the ledger protocol. |
| Agent can change policy, call resolution, modify the ledger or reach another signer | No in-process control stops this capability. Restrict those interfaces in the embedding application. | [trust boundary](trust-boundary.md), [resolution implementation](../packages/x402-warden/src/index.ts), pending signer case in [known-gaps.test.mjs](../examples/quickstart/known-gaps.test.mjs). |
| Bad signer returns authorization fields that differ from approved terms | Blocks recognized returned-field mismatches and retains a possibly usable authorization's capacity. Does not inspect the signer's actual cryptographic request or verify its signature. | [authorization.test.ts](../packages/x402-warden/test/authorization.test.ts); [limitations](limitations.md). An alternate signing path bypasses the hook. |
| Audit provider returns stale, replayed or differently bound results | Blocks when freshness, nonce, URL, terms or verdict validation fails. Outage behavior defaults to block. | [guard.test.ts](../packages/x402-warden/test/guard.test.ts), [freeze.test.ts](../packages/x402-warden/test/freeze.test.ts), [provider checks](../packages/x402-warden/src/index.ts). Provider trust and evidence authentication belong to the caller. |

A settlement response does not prove useful content was delivered. Authentication
may precede payment policy. See [all limitations](limitations.md),
[options and defaults](options.md) and [reason codes](reason-codes.md).
