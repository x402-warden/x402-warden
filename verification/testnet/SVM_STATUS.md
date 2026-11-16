# P2.13: Solana devnet dependency check

Docs line to use: **SVM is checked by policy but untested live**.

Checked offline on 2026-11-14, repository base commit
`b959188f3022cc94711e9c784f06e82e248becb8`. No dependencies were installed and
no RPC or facilitator was contacted.

- JS: resolving `@x402/svm/exact/client` from both
  `packages/x402-warden-compat/harness.mjs` and
  `packages/x402-warden/package.json` fails (package not installed).
  Their `node_modules` contain official core/fetch and the compatibility
  harness's EVM aliases, but no SVM package or Solana client dependencies.
- Python: the installed x402 distribution is **2.27.0**. It ships
  `x402/mechanisms/svm/exact/client.py` (`ExactSvmScheme`) and
  `x402/mechanisms/svm/signers.py` (`KeypairSigner`). Both require `solders`;
  `importlib.util.find_spec('solders')` and `find_spec('solana')` return `None`
  in `packages/x402-warden-py/.venv`. Importing this SVM client would fail
  before transaction construction. Source files alone are not a usable client.

Consequently no `run-solana.mjs` is supplied and no Solana settlement is claimed.
The documented fallback in P2.13 applies. A later owner-provisioned environment
needs the official JS `@x402/svm` exact client with its compatible Solana
dependencies (or Python's SVM optional dependencies), followed by offline
transaction-construction tests before a devnet run.

A future runner must accept secrets only through `X402_TESTNET_SOLANA_SECRET`,
pin Solana devnet (`solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1`), verify the RPC's
genesis hash and facilitator support before signing, reject mainnet, and check
the settled SPL token transfer's mint, recipient and amount. None of those live
checks has been performed here. Base Sepolia dry runs are not Solana evidence.
