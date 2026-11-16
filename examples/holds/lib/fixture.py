"""Offline fixtures use an official SDK client with an inert signer scheme."""
from contextlib import contextmanager
import os
from pathlib import Path
from shutil import rmtree
import sys
from tempfile import gettempdir
from uuid import uuid4
from x402 import x402ClientSync
from x402.schemas import PaymentRequired, PaymentRequirements, ResourceInfo
from x402_warden import FileStore, guard, authorization_id

AT = 1794657600000  # 2026-11-14T12:00:00Z
EVIDENCE = dict(source='chain', note='Fixture final debit verified',
                transaction='0x' + 'ab' * 32, resolvedBy='operator:example',
                evidenceSource='offline-fixture', observedAt=AT)
URL = 'https://merchant.example/item'


class InertScheme:
    scheme = 'exact'

    def create_payment_payload(self, requirements):
        return {'authorization': {
            'from': '0x' + '33' * 20, 'to': requirements.pay_to,
            'value': requirements.amount, 'validBefore': str(AT // 1000 + 60),
            'nonce': str(uuid4()),
        }}  # No signature is generated.

    def find_default_asset(self, asset, network):
        return {'symbol': 'USDC', 'decimals': 6, 'address': asset}


def client(store, **policy):
    return guard(x402ClientSync().register('eip155:8453', InertScheme()),
                 {'maxDailyUsd': '0.3', **policy}, store=store,
                 now=lambda: AT, request_url=URL)


def create(payer, timeout=60):
    challenge = PaymentRequired(accepts=[PaymentRequirements(
        scheme='exact', network='eip155:8453',
        asset='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
        amount='100000', pay_to='0x' + '11' * 20,
        max_timeout_seconds=timeout)], resource=ResourceInfo(url=URL))
    return authorization_id(payer.create_payment_payload(challenge))


@contextmanager
def temporary_store():
    directory = Path(gettempdir()) / ('warden-holds-' + uuid4().hex)
    # Python 3.15's Windows 0700 ACL excludes this managed sandbox; inherit ACLs.
    mode = 0o777 if os.name == 'nt' and sys.version_info >= (3, 15) else 0o700
    directory.mkdir(mode=mode)
    try:
        path = directory / 'ledger.json'
        yield FileStore(path), path
    finally:
        rmtree(directory)


def balances(store, spent, pending, unresolved):
    state = store.get()
    assert [state['spentAtomic'], state['pendingAtomic'], state['unresolvedAtomic']] == [spent, pending, unresolved]
