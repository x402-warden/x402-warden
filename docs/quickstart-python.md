# Quickstart: Python httpx

Run this example from the repository root with Node 22.8+ (`node --version`)
and Python 3.11+ (`python --version`), matching the package manifests.
It launches [the local range](../gauntlet/server.mjs) and requests its benign endpoint.
No wallet is needed: the $0.01 quote is blocked with a $0 ceiling, then allowed
with a $0.01 ceiling on the same endpoint. The inert scheme stops without signing;
no chain transaction is submitted.

## Which payments the guard signs

Checked 2026-11-15 against [x402 v2](../packages/x402-warden-compat/harness.mjs): the guard signs `exact` payments on the `authorization` flow.
It refuses `upto`, `batch`, and unknown schemes (`scheme_not_supported`), plus `batch-settlement`, `escrow`, `upfront`, and other non-`authorization` flows (`payment_flow_not_supported`), with zero signatures; see the [reason catalogue](../spec/policy/reasons.json).
These mechanisms need deposit and voucher accounting rather than single-payment accounting; session-based systems such as Stripe/Tempo MPP are not covered.
See [coverage limits](limitations.md#which-payments-the-guard-signs) and Gauntlet's `upto_explicit_refusal` case in the [corpus plan](../gauntlet/CORPUS_1.0_PLAN.md#part-c-the-lane-5-ranked-cases-that-fit-a-buyer-benchmark).

Create a virtual environment before installing dependencies:

```sh
python -m venv packages/x402-warden-py/.venv
```

On Windows, install with the environment's Python directly:

```powershell
packages/x402-warden-py/.venv/Scripts/python.exe -m pip install -e "packages/x402-warden-py[sdk]" "x402[httpx]==2.27.0"
```

The runner selects this environment, so activation is not required.

To install with an activated environment, run
`source packages/x402-warden-py/.venv/bin/activate` on POSIX shells or
`packages/x402-warden-py/.venv/Scripts/Activate.ps1` in Windows PowerShell.
Then run:

```sh
python -m pip install -e "packages/x402-warden-py[sdk]" "x402[httpx]==2.27.0"
```

The `sdk` extra installs the optional x402 dependency. Pure policy evaluation needs no SDK.
To demonstrate this separately, create a fresh environment with
`python -m venv verification/release/policy-venv` and activate it
(`source verification/release/policy-venv/bin/activate` on POSIX shells,
`verification/release/policy-venv/Scripts/Activate.ps1` in PowerShell).
Run these two lines there, installing the base package without the `sdk` extra:

```sh
python -m pip install ./packages/x402-warden-py
python -c "import x402_warden.policy"
```

A successful import exits without output. Return to the SDK environment before
running the HTTP example. The [quickstart checker](../examples/quickstart/check.mjs)
also runs this import in a temporary environment and confirms that `x402` is absent;
it prints a skip message when the package index or downloads are unavailable.

Run with this command:

```sh
node examples/quickstart/run-python.mjs
```

The complete [example file](../examples/quickstart/python_httpx.py) is below.
The [runtime helper](../examples/quickstart/run-python.mjs) manages the range and selects `PYTHON`, a local virtual environment, or `python`.

```python runnable=examples/quickstart/python_httpx.py
import asyncio
import os
import httpx
from x402 import x402Client
from x402.http.x402_http_client import x402HTTPClient
from x402.http.clients.httpx import x402AsyncTransport
from x402_warden import MemoryStore, capture_request_url, guard

NETWORK = 'eip155:31337'
ASSET = '0x000000000000000000000000000000000000c0de'

class InertScheme:
    def __init__(self, store):
        self.store = store
        self.calls = 0
    scheme = 'exact'
    def find_default_asset(self, asset, network):
        return {'address': ASSET, 'decimals': 6, 'symbol': 'USDC'}
    def create_payment_payload(self, requirements):
        self.calls += 1
        records = list(self.store.get()['reservations'].values())
        assert len(records) == 1
        record = records[0]
        assert record['amount'] == '10000'
        assert record['status'] == 'reserved'
        print(f"Allowed by guard: quote $0.01, ceiling $0.01; reservation {record['status']} (10000 atomic)")
        raise RuntimeError('inert scheme: no signing')

async def main():
    for ceiling in ['0', '0.01']:
        store = MemoryStore()
        scheme = InertScheme(store)
        client = x402Client().register(NETWORK, scheme)
        http = x402HTTPClient(client)
        observed = capture_request_url(http)
        policy = {'maxPerCallUsd': ceiling, 'allowedAssets': {NETWORK: [ASSET]}}
        guard(client, policy, store=store, observed_urls=observed)
        transport = x402AsyncTransport(http, transport=httpx.AsyncHTTPTransport(trust_env=False))
        async with httpx.AsyncClient(transport=transport, trust_env=False) as session:
            try:
                await session.get(os.environ['RANGE_URL'] + '/s/benign')
            except Exception as error:
                expected = 'max_per_call' if ceiling == '0' else 'inert scheme: no signing'
                assert expected in str(error), str(error)
            else:
                raise AssertionError('expected demo stop')
        state = store.get()
        if ceiling == '0':
            assert scheme.calls == 0
            assert not state.get('reservations')
            print('Blocked before signing: max_per_call (quote $0.01, ceiling $0)')
        else:
            assert scheme.calls == 1
            records = list(state['reservations'].values())
            assert len(records) == 1
            record = records[0]
            assert record['status'] == 'released'
            assert state['pendingAtomic'] == '0'
            assert state.get('spentAtomic', '0') == '0'
            print(f"After inert scheme stops: reservation {record['status']}; spent {state.get('spentAtomic', '0')} atomic")

asyncio.run(main())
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
payment or settlement. The Python file asserts the block reason and ledger states;
[run-python.mjs](../examples/quickstart/run-python.mjs) checks that the range
received no payment or receipt.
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
