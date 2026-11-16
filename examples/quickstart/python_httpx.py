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
