# Official x402 SDK compatibility harness

Runs the sibling guard's **build output** through real published `x402Client`,
`ExactEvmScheme`, fetch and Axios wrappers. There is no handwritten SDK client,
custom Axios adapter, RPC, facilitator, or blockchain. Each case gets a fresh
IPv4 loopback HTTP server and random throwaway local signing key. The server
verifies the actual EIP-712 authorization before returning synthetic receipts.
Signing is restricted to fake chain `eip155:31337` and fake asset
`0x1111111111111111111111111111111111111111`. Keys and signatures are not saved.

Versions `2.23.0`, `2.28.0`, and `2.30.0` install side by side under npm aliases
for core, fetch, Axios and EVM. `results/registry.json` records `npm view` evidence
that `2.30.0` is the latest published `2.30.x` on the verification date. The
harness also verifies the **transitive** core versions actually resolved by
every wrapper and EVM package. The lockfile pins SDK runtime dependencies,
including the Axios peer and viem signer/verifier used by the official SDK.
Installation uses `--ignore-scripts`.

Run from PowerShell on Windows with Node 22.8 or newer (verified on Node 26.13.0):

```powershell
Set-Location packages/x402-warden-compat
$env:HTTP_PROXY=''; $env:HTTPS_PROXY=''; $env:ALL_PROXY=''
npm.cmd install --ignore-scripts --offline=false --fetch-retries=0 --fetch-timeout=20000 --cache ./.npm-cache --no-audit --no-fund
npm.cmd run registry
npm.cmd test
```

`npm.cmd` avoids this workspace's PowerShell script execution restriction.
The network flags override the workspace's offline default and dead proxy only
for these commands. Cached data stays inside this directory. For an unchanged
lockfile, `npm.cmd ci --ignore-scripts --offline=false --cache ./.npm-cache
--no-audit --no-fund` is also suitable.

The sibling package must already be built; this harness never builds it or edits
its files. Re-run after lane A rebuilds the guard. `WARDEN_MODULE` can point
to an alternate absolute guard build entry. The report records hashes of the
entry, implementation, and store and rejects a build that changes during a run.

`npm test` writes `results/matrix.json` and `RESULTS.md`, and exits:

- `0`: all strict expectations pass.
- `1`: compatibility/guard failures, each written under **Guard bugs found**.
- `2`: harness or environment failure, including a concurrently changing build.

Each machine-readable cell contains inputs, policy, outcome, signing counts,
verified paid retries, observed hook order, public store state, and ledger
snapshots. FAIL cells distinguish `guard-bug` from `harness-error`. The matrix
includes 32 cases per version/transport, covering all requested scenarios and
additional creation failure, quote mutation, and recovery-hook ordering cases.

The normal challenges declare valid `extensions:{}` so the full lifecycle can
run. A separate `allowed-no-extensions` regression checks the common omitted
optional-field shape without changing SDK output. The quote inflation test pays
0.10 and then receives a 0.90 quote at **the same URL**, under a $1 call cap and
a 20% drift limit. Changing the URL would invalidate that price-history test.

Uncertainty uses lane A's current public API:
`(await store.get()).reservations[key].status === 'uncertain'`, with
`pendingAtomic` retaining the authorization amount. For old guard builds only,
`$env:COMPAT_UNCERTAIN_API='legacy-observe'` enables a clearly marked fallback:
retained budget is still asserted, but uncertain API observations are N-A.
Strict mode is the default. Pending is an aggregate that already includes
uncertain reservations; the harness does not add reservation amounts twice.

## Attach the guard to the client the transport actually uses

The `FromConfig` wrappers construct a private client and expose no argument for
attaching guard lifecycle hooks. Guarding another client has no effect. This is
demonstrated as a PASS observation in `from-config-isolation`, followed by an
enforced policy block in `from-config-attached` using this pattern:

```js
import { x402Client, x402HTTPClient, wrapFetchWithPayment } from 'fetch230';
import { guard, MemoryStore, captureRequestUrl } from '../x402-warden/dist/index.js';

const client = x402Client.fromConfig(config);
const httpClient = new x402HTTPClient(client);
// Capture the transport-observed URL before other HTTP payment-required hooks.
const observedUrls = captureRequestUrl(httpClient);
const store = new MemoryStore();
guard(client, policy, { store, observedUrls, requireObservedUrl: true });
const payingFetch = wrapFetchWithPayment(globalThis.fetch, httpClient);
```

For Axios, use the corresponding exports from `axios230` and pass the same
`httpClient` to `wrapAxiosWithPayment(axios.create(), httpClient)`. Use the
version-matched module's exported `x402HTTPClient` so its `instanceof` check
recognizes the HTTP client. The harness verifies both allowed same-origin and
blocked different-origin quotes through this actual HTTP hook path.

Register the guard before recovery response hooks. The SDK stops dispatching
response hooks at the first `recovered:true`; an earlier recovery hook prevents
the guard from recording settlement. Before-hooks run outside the SDK's
creation-failure handler; a later abort/throw does not notify the guard. These
composition issues and unsigned budget retention are reported precisely in
RESULTS.md; this lane does not patch them.

The core-only matrix cases explicitly pass `requireObservedUrl: false` to isolate
SDK lifecycle accounting without capture. URL-binding cases capture the real HTTP
request and enforce true. Production HTTP integrations should retain the true default.

P2.06 adds three cases across all six SDK/transport combinations (210 cells):
after-settle abort with a transaction, settlement preflight failure, and empty
accepts. The first two retain signed budget; empty accepts refuses before signing
with the SDK's stable `No network/scheme registered` reason. Five 2.30 server-hook
tests include the real `AfterSettleAbortError` result and
`onVerifiedPaymentCanceled` with `settlement_preflight_failed`. Earlier SDKs replay
the resulting wire receipts; this does not claim they expose the newer server API.
`npm test` regenerates `results/matrix.json` and `RESULTS.md` through the harness.
