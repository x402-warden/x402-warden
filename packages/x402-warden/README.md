# x402-warden for TypeScript

Attach local payment policy and reservation accounting to the official x402 buyer
client. Blocks quotes when configured limits, recipient pins or observed URL
checks reject the proposed payment; retains capacity for unresolved authorizations.

Install `x402-warden` with `@x402/core` and your HTTP adapter. The npm peer
range is `@x402/core >=2.23.0 <3`.

Start with the runnable [fetch](../../docs/quickstart-fetch.md) or
[Axios](../../docs/quickstart-axios.md) guide. Supported SDK versions checked
2026-11-14: npm 2.23, 2.28, 2.30.

Use one shared payer ledger and explicit per-call and daily caps. `MemoryStore`
is the default ephemeral store; `FileStore` uses a cooperating local filesystem
protocol. Capture the request URL on the HTTP client supplied to the adapter.
The observed URL is required by default. Transport settings belong in guard
options, separate from the payment policy.

Read [options and defaults](../../docs/options.md), [reason codes](../../docs/reason-codes.md),
[hold resolution](../../docs/holds.md), [trust boundary](../../docs/trust-boundary.md),
[limitations](../../docs/limitations.md) and [threat model](../../docs/threat-model.md).
The [SDK integration notes](../../docs/compared-with-sdk.md) describe responsibilities.

Source: [shared policy specification](../../spec/policy/README.md),
[TypeScript implementation](../x402-warden/src/index.ts),
[Python implementation](../x402-warden-py/src/x402_warden/guard.py).

The `Provider` interface accepts any signed audit provider. A reference signed
provider lives in the tests.
