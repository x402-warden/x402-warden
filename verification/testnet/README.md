# Testnet verification (P2.12 / P2.13)

Runs before 2026-11-16 name the product x402-checkpoint, the former name of x402-warden.

Run from the repository root. Nothing here loads dotenv, reads wallet files,
installs dependencies, or starts a public seller. Servers bind to `127.0.0.1`.
Each runner has a 240-second hard process deadline, bounded HTTP timeouts and
at most twelve receipt queries. Settlement is attempted once, without retries.

## Offline checks

Use the installed Node SDK aliases in `packages/x402-warden-compat` and the
existing Python environment. No build or install is needed for these checks:

```powershell
node verification/testnet/run.mjs --dry-run
packages/x402-warden-py/.venv/Scripts/python.exe -B verification/testnet/run.py --dry-run
node --test --test-isolation=none verification/testnet/test-dry-run.mjs
packages/x402-warden-py/.venv/Scripts/python.exe -B verification/testnet/test-dry-run.py
```

The JS run uses official core/fetch/EVM **2.30.0**, real EIP-3009 signatures and
local mock verification/settlement. Python uses official x402 **2.27.0** core and
HTTP adapter with an **inert mock scheme** in dry mode. Both use local mock RPC
receipts. All four PASS results here are offline evidence; their explorer links
contain synthetic hashes which do not exist on Base Sepolia.

Tests cover all four results, secret leakage in captured output and saved JSON,
missing-key refusal, mainnet/unsafe-URL refusal, and negative receipt checks.
They generate their secret sentinel in memory and never save or print it.
JS tests call the same runner entrypoint in-process because this sandbox blocks
Node subprocesses; Python tests launch the script with a 60-second timeout.

## Owner: real Base Sepolia run

1. On a machine with network access, create a **throwaway buyer wallet** and a
   separate **throwaway recipient wallet** in your wallet application. Select
   Base Sepolia, chain ID **84532**. Copy only their public addresses for funding.
2. Fund the buyer with **Base Sepolia ETH** from a Base Sepolia faucet (see
   [Base's faucet directory](https://docs.base.org/base-chain/tools/network-faucets))
   and **testnet USDC** from [Circle's faucet](https://faucet.circle.com/), choosing
   Base Sepolia. Confirm the USDC contract is
   `0x036CbD53842c5426634e7929541eC2318f3dCF7e` (six decimals). Each live run
   transfers **0.01 testnet USDC** to your recipient. These links were not checked
   over the network in this offline task.
3. JS requires the existing 2.30.0 aliases, their viem dependency, and the built
   guard. Python live mode additionally requires the official x402 EVM optional
   dependencies. **The checked Python environment lacks `eth_abi`, `eth_account`
   and `web3`; owner provisioning is required before Python can sign live.** The
   scripts never install them or substitute a homemade live signing scheme.
4. In PowerShell, enter the buyer's key through a masked prompt. No key value is
   included in these commands or written to shell history:

   ```powershell
   $walletSecret = Read-Host 'Throwaway buyer private key' -AsSecureString
   $env:X402_TESTNET_PRIVATE_KEY = [System.Net.NetworkCredential]::new('', $walletSecret).Password
   Remove-Variable walletSecret
   $env:X402_TESTNET_PAY_TO = Read-Host 'Recipient public EVM address'
   $env:X402_TESTNET_NETWORK = 'eip155:84532'
   $env:X402_TESTNET_FACILITATOR_URL = 'https://x402.org/facilitator'
   $env:X402_TESTNET_RPC_URL = 'https://sepolia.base.org'
   ```

5. Run either single command (each run makes its own payment):

   ```powershell
   node verification/testnet/run.mjs
   packages/x402-warden-py/.venv/Scripts/python.exe -B verification/testnet/run.py
   ```

6. Read the four PASS/FAIL lines and the printed Base Sepolia explorer link.
   Open the link yourself; the script checks `eth_getTransactionReceipt`, not
   the explorer website. Keep the JSON file identified by `Provenance:` for
   review. Remove the secret from this shell when finished:

   ```powershell
   Remove-Item Env:X402_TESTNET_PRIVATE_KEY
   ```

The network is hard-coded to `eip155:84532`. Other configured networks fail
locally. The facilitator is restricted to the SDK's public testnet endpoint
above; custom/mainnet URLs and redirects are refused. A configurable RPC must
use HTTPS, contain `sepolia` in its host or path, contain no `mainnet`, credentials,
query or fragment, and report chain ID 84532 **before any signing**. The
facilitator must advertise v2 `exact` support for that same network. These guards
apply in dry mode too, before the URLs are replaced with local mocks.

## Cases and output

| Case | Evidence required for PASS |
|---|---|
| Allowed | 0.01 USDC quote, 0.01 cap, one signing call, one paid retry, facilitator verify then settle, valid transaction hash, guard spent=10000 and pending=0. |
| Policy block | 0.02 quote versus 0.01 cap; `max_per_call`, zero signing calls and zero paid retries. |
| Quote inflation | 0.05 quote versus expected 0.01, below a 0.10 cap; `expected_price_exceeded`, zero signing calls and zero paid retries. |
| Receipt round trip | Case 1 hash exists, status=success, mined block fields, and one USDC `Transfer` from buyer to recipient for exactly 10000 atomic units. `receipt.to` alone cannot prove the recipient. |

`out/<UTC timestamp>-ts.json` / `-py.json` records mode, commit, package/SDK and
runtime versions, network, facilitator/RPC URLs, source/build hashes, vector
hashes, four results and public transaction hashes. The vector-set hash is
SHA-256 of sorted `filename + NUL + file_SHA256 + LF` records, UTF-8. No wallet
secrets, signatures, authorization payloads or raw remote errors are saved.
Exit status is 0 only for four PASS results; setup/safety failures exit 1 without
a report. A missing key produces `missing_X402_TESTNET_PRIVATE_KEY`.

FAIL after signing can mean an uncertain settlement. A received public hash is
retained even if buyer accounting fails. Inspect that hash and unresolved
payment state before another live run; running again creates a new payment.
Public endpoint availability, facilitator compatibility, live EVM signing in
Python, and real chain transfers have **not** been verified here.

For Solana, see [SVM_STATUS.md](SVM_STATUS.md): **SVM is checked by policy but
untested live**.

Before handling a wallet, add these exact lines to the root `.gitignore`
(this task deliberately did not edit it):

```gitignore
verification/testnet/.env*
verification/testnet/out/
```

## Troubleshooting: "invalid_X402_TESTNET_PRIVATE_KEY"

The runner needs the key as `0x` plus exactly 64 hex characters (66 characters in
total). MetaMask's "Show private key" usually gives the 64 characters **without**
`0x`. After entering the key, run this to add the prefix and strip stray spaces
(it never prints the key), then check that the length is 66:

```powershell
$k = $env:X402_TESTNET_PRIVATE_KEY.Trim(); if (-not $k.StartsWith('0x')) { $k = '0x' + $k }; $env:X402_TESTNET_PRIVATE_KEY = $k; Remove-Variable k
$env:X402_TESTNET_PRIVATE_KEY.Length   # must print 66
```

A recovery phrase (words) or a wallet address (42 characters) is not a private key.
