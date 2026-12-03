# Changelog

## 1.0.1 — 2026-12-03

- Release pipeline only. Bump the npm and Python guards to 1.0.1 and doctor
  to 0.9.1 to validate npm trusted publishing. No library behavior changes.

## 1.0.0 — 2026-12-02

- The TypeScript and Python guards ship at 1.0.0. [Policy spec 1.0](spec/policy/README.md)
  defines the schema and shared conformance vectors.
- The guards check quotes before payment creation. Policy can set per-call and
  daily caps, network and asset allowlists, payee pins, expected-price ceilings,
  price-drift limits, and authorization validity limits. See [options](docs/options.md).
- The default URL binding requires an independently observed URL and checks the
  origin and path. Exact mode always checks the query. Optional signed provider
  audits bind the selected terms and URL to a fresh nonce.
- Settled, pending and unresolved payments count toward the daily cap. The
  guards retain capacity for signed or possibly signed authorizations while
  the outcome is uncertain. See [holds and reconciliation](docs/holds.md).
- The [doctor](packages/x402-warden-doctor/README.md) is a 0.9.0 preview that
  scans buyer projects offline for integration and configuration issues.
- [Gauntlet corpus 1.0.0](gauntlet/README.md) carries forward the rc3 cases and
  outcomes. Warden scored 59/63 in enforcement, 6/9 in diagnostics, and 8/8 in accounting.

### Known limitations

- URL binding leaves the HTTP method and body unbound. Authorization checks
  inspect fields returned by the signer and rely on the signer being trusted.
- The guards accept HTTP(S) payment resources and have no native MCP parser.
  They evaluate the quote the payment client selects after parsing.
- A Sign-In-With-x (SIWx) authentication hook can sign before payment policy runs.
- Retrying after a lost response can create a second authorization. Both holds
  remain until final evidence arrives.
- Receipt checks validate transaction ID format. A well-formed fabricated receipt
  can affect learned history.
- Gradual price increases can accumulate within the learned drift threshold.
  An independent expected-price ceiling bounds the quote.
- FileStore expects cooperating writers on a single host. MemoryStore is
  ephemeral. Power loss can discard a renamed directory entry on Windows.
- Signing support covers the `exact` scheme with the `authorization` flow.
  SVM live validation and Python live settlement remain unverified.

See the [documented limitations](docs/limitations.md) and
[trust boundary](docs/trust-boundary.md) for the supporting cases and deployment assumptions.

## 0.9.0 - prerelease / beta

- Package guard, doctor and Python distributions as version 0.9.0.
- Attach distributions and SHA256SUMS to a private draft GitHub prerelease
  (v0.9.0-beta.1); no registry publication.
- Policy spec remains 1.0.
