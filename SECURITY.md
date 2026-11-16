# Reporting vulnerabilities

Report guard policy bypasses, authorization accounting errors, ledger corruption,
and provider-result validation issues to x402checkpoint.security@proton.me. Include affected
package and SDK versions, a minimal reproduction, expected behavior and observed
behavior. Remove private keys, credentials and personal data.

Reports are acknowledged within 3 days. Further response timing depends on the
reproduction and proposed correction. There is no bounty program.

The supported release line is 1.0.x once published. Earlier beta versions should
be upgraded to that line. This is a support policy, not a statement that a release
has been published. Scope covers the npm and PyPI guard packages; seller,
facilitator and signer implementations have their own reporting channels.

Read the [threat model](docs/threat-model.md) and
[limitations](docs/limitations.md) when preparing a report.
