# Using the guard with the official SDK

Keep SDK spend controls enabled and attach the guard to the client used by your
HTTP adapter. This page describes separate responsibilities, checked 2026-11-14
against npm SDK 2.23.0, 2.28.0, 2.30.0 and 2.31.0.

As of 2026-11-14, SDK 2.31.0 behaves like 2.30.0 across matching cases in the
compatibility matrix: outcomes, hook order, signing calls and payload shapes match.

On 2026-11-14, upstream [PR 3920](https://github.com/coinbase/x402/pull/3920),
which adds expected-amount control to client spend controls, and
[PR 4094](https://github.com/coinbase/x402/pull/4094), which holds the signed
payment per purchase and reconciles before signing again in `@x402/fetch`,
were both open and unmerged.

The official SDK supplies scheme selection, payment creation, transport retries
and per-payment spend controls. Its `spendControls` configuration supports a USD
cap for recognized default assets and explicit asset entries with atomic caps.
These controls run before payment policies; an upstream cap can reject a quote
before the guard hook runs. The guard does not replace scheme registration or
transport handling.

| Concern | Attachment and behavior |
|---|---|
| Per-payment amount and accepted assets | SDK spend controls apply to its configured assets. The guard separately applies maxPerCallUsd, allowedNetworks and allowedAssets. |
| Endpoint price | The guard's expectedPriceUsd uses matching normalized observed and advertised URLs, with origin fallback per URL and the strictest ceiling. Learned history can also bound increases. |
| Request identity and recipient | Transport URL capture enables origin/path/query checks. Explicit origin pins and learned payee pins can block recipient drift. |
| Uncertain settlement | Guard reservations retain budget for signed or possibly signed authorizations. Operator evidence can resolve them. A missing response does not restore capacity. |

The [compatibility harness](../packages/x402-warden-compat/harness.mjs)
contains the spend-control rejection and client-attachment cases for those SDK
versions. Its pinned inputs are in [the dependency manifest](../packages/x402-warden-compat/package.json).
The guard behavior is defined by [the implementation](../packages/x402-warden/src/index.ts)
and [the policy specification](../spec/policy/README.md).

Use [the quickstarts](quickstart-fetch.md), [options](options.md) and
[hold recovery](holds.md). Review [limitations](limitations.md), including signer
trust and receipt evidence, before a funded deployment.
