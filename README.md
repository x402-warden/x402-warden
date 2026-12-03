# x402-warden

Attach local payment policy and reservation accounting to an official x402 buyer
client. The guard checks quotes before payment creation and retains budget for
authorizations whose settlement outcome is unresolved.

Install the npm package with `npm install x402-warden@1.0.1 @x402/core@2.30.0 @x402/fetch@2.30.0`,
or the Python package with `python -m pip install "x402-warden[sdk]==1.0.1" "x402[httpx]==2.27.0"`.
The offline posture checker is a 0.9.1 preview. Run it with
`npx x402-warden-doctor@0.9.1 .`. See the [changelog](CHANGELOG.md) for release notes.

To exercise client attachment without a wallet, run from a source checkout:

```sh
npm ci --prefix packages/x402-warden-compat
npm ci --prefix packages/x402-warden
npm run build --prefix packages/x402-warden && node examples/quickstart/fetch.mjs
```

```sh
python -m venv packages/x402-warden-py/.venv
```

Activate the environment on POSIX shells:

```sh
source packages/x402-warden-py/.venv/bin/activate
```

Or in Windows PowerShell:

```powershell
packages/x402-warden-py/.venv\Scripts\Activate.ps1
```

Then run:

```sh
python -m pip install -e "packages/x402-warden-py[sdk]" "x402[httpx]==2.27.0"
node examples/quickstart/run-python.mjs
```

- Blocks quote inflation when a configured expected-price ceiling is exceeded, or when one quote exceeds the
  drift allowed from the latest settled price. Many small increases are not stopped by drift alone; set an
  expected-price ceiling.
- Blocks resource origin/path mismatches when the observed transport URL differs under the selected binding mode.
- Blocks recipient changes when explicit or learned payee pins apply.
- Blocks budget overspend when settled, pending and unresolved amounts exceed the configured daily cap.

Start with [fetch](docs/quickstart-fetch.md), [Axios](docs/quickstart-axios.md)
or [Python httpx](docs/quickstart-python.md). Read [options](docs/options.md),
[holds](docs/holds.md), [the threat model](docs/threat-model.md) and
[what this does not protect against](docs/limitations.md).

Checked SDK coverage, dated 2026-11-14: npm 2.23, 2.28, 2.30, 2.31;
Python 2.20, 2.27, 2.28. Verified against the committed CI matrix and compatibility results. Sources: [compatibility results](packages/x402-warden-compat/RESULTS.md),
[guard implementation](packages/x402-warden/src/index.ts),
[policy specification](spec/policy/README.md).

MIT: [license text](packages/x402-warden/LICENSE).
