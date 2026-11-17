# Quickstart: fetch

Run this example from the repository root with Node >=22.8.0 (check with `node --version`).
The Gauntlet range is a local fake seller that the example starts by calling
`startRange()` from [gauntlet/server.mjs](../gauntlet/server.mjs), listening on
`127.0.0.1` at an automatically assigned port; the example requests `/s/benign`.
No wallet is needed: the $0.01 quote is blocked with a $0 ceiling, then allowed
with a $0.01 ceiling on the same endpoint. The inert scheme stops without signing;
no chain transaction is submitted.

## Which payments the guard signs

Checked 2026-11-15 against [x402 v2](../packages/x402-warden-compat/harness.mjs): the guard signs `exact` payments on the `authorization` flow.
It refuses `upto`, `batch`, and unknown schemes (`scheme_not_supported`), plus `batch-settlement`, `escrow`, `upfront`, and other non-`authorization` flows (`payment_flow_not_supported`), with zero signatures; see the [reason catalogue](../spec/policy/reasons.json).
These mechanisms need deposit and voucher accounting rather than single-payment accounting; session-based systems such as Stripe/Tempo MPP are not covered.
See [coverage limits](limitations.md#which-payments-the-guard-signs) and Gauntlet's `upto_explicit_refusal` case in the [corpus plan](../gauntlet/CORPUS_1.0_PLAN.md#part-c-the-lane-5-ranked-cases-that-fit-a-buyer-benchmark).

Install the dependencies:

```sh
npm ci --prefix packages/x402-warden-compat
npm ci --prefix packages/x402-warden
npm run build --prefix packages/x402-warden
```

`npm ci` in `packages/x402-warden-compat` prints high-severity audit
warnings. That private harness installs several released SDK versions on purpose,
and the advisory comes from a `zod` version those SDK packages pull in. It is not
part of `x402-warden`. On 2026-11-14, `npm audit --omit=dev` in
`packages/x402-warden` reported no vulnerabilities; the full audit reported 4
moderate advisories in the coverage tool `c8`, a development dependency that is
not published.
The `packages/x402-warden` install also prints a short audit notice; both notices
are safe to ignore for this quickstart.

The repository compatibility package supplies the installed `@x402/fetch` adapter at SDK 2.30 through its version alias.
For an application, install `x402-warden`, `@x402/core@2.30.0`, `@x402/fetch@2.30.0`.

Run with this command:

```sh
node examples/quickstart/fetch.mjs
```

The complete [example file](../examples/quickstart/fetch.mjs) is below.
The [runtime helper](../examples/quickstart/runtime.mjs) manages the range and resolves repository SDK dependencies.

```js runnable=examples/quickstart/fetch.mjs
import { demo, load, guard, captureRequestUrl } from './runtime.mjs';
const { x402Client, x402HTTPClient, wrapFetchWithPayment } = await load('@x402/fetch');

await demo(async ({ scheme, network, policy, store }) => {
  const client = new x402Client().register(network, scheme);
  const http = new x402HTTPClient(client);
  const observedUrls = captureRequestUrl(http);
  guard(client, policy, { store, observedUrls });
  const paidFetch = wrapFetchWithPayment(fetch, http);
  return url => paidFetch(url);
});
```

Expected output:

```text
Blocked before signing: max_per_call (quote $0.01, ceiling $0)
Allowed by guard: quote $0.01, ceiling $0.01; reservation reserved (10000 atomic)
After inert scheme stops: reservation released; spent 0 atomic
No wallet used; no chain transaction; range payments: 0
```

The guard records a `reserved` reservation for 10000 atomic units ($0.01).
The inert scheme then raises `inert scheme: no signing`; the guard records
`released` with zero spend. This demonstrates policy approval, without a signed
payment or settlement. The runtime asserts the block reason, ledger states, and absence of
payment headers or receipts at the range.
Block messages carry a [reason code and suggested action](reason-codes.md).
Review the quote before changing `maxPerCallUsd`.

For a funded application, register an official payment scheme on this same client,
use a shared `FileStore` per payer, and set explicit per-call and daily caps.
Register URL capture before header-producing hooks, then attach the guard before
other payment hooks. Give the adapter that HTTP client. Review
[options](options.md), [holds](holds.md) and [limitations](limitations.md).

Sources: [guard and capture](../packages/x402-warden/src/index.ts),
[policy schema](../spec/policy/policy.schema.json),
[adapter compatibility harness](../packages/x402-warden-compat/harness.mjs),
[Python HTTP adapter tests](../packages/x402-warden-py/tests/test_loopback.py).
