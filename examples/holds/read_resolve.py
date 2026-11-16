from x402_warden import FileStore, list_unresolved_reservations, resolve_reservation
from lib.fixture import AT, EVIDENCE, client, create, temporary_store, balances

with temporary_store() as (store, path):
    aid = create(client(store))
    expired = AT + 61_000
    holds = list_unresolved_reservations(FileStore(path), expired)
    assert len(holds) == 1
    assert holds[0]['authorizationId'] == aid
    balances(store, '0', '0', '100000')
    resolve_reservation(store, aid, 'debited', EVIDENCE, expired)
    resolve_reservation(FileStore(path), aid, 'debited', EVIDENCE, expired)
    assert list_unresolved_reservations(store, expired) == []
    balances(store, '100000', '0', '0')
    resolved = store.get()['reservations'][holds[0]['key']]
    assert len(resolved['resolutions']) == 1
    assert resolved['resolution']['transaction'] == EVIDENCE['transaction']
