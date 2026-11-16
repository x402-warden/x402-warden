from unittest import TestCase
from x402_warden import FileStore, list_unresolved_reservations, resolve_reservation
from lib.fixture import AT, EVIDENCE, client, create, temporary_store, balances

with temporary_store() as (store, path):
    aid = create(client(store))
    ledger = path.read_bytes()
    lock = path.with_name(path.name + '.lock')
    # Simulate a stale lock. This example owns the fixture and has no live writer.
    lock.mkdir()
    with TestCase().assertRaisesRegex(TimeoutError, 'lock timeout'):
        FileStore(path, lock_timeout_ms=0).get()
    assert path.read_bytes() == ledger
    # In production, independently verify the old writer has stopped first.
    lock.rmdir()
    store = FileStore(path)
    expired = AT + 61_000
    holds = list_unresolved_reservations(store, expired)
    assert holds[0]['authorizationId'] == aid
    resolve_reservation(store, aid, 'debited', EVIDENCE, expired)
    balances(store, '100000', '0', '0')
    assert len(FileStore(path).get()['reservations']) == 1
