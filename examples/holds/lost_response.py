from x402_warden import FileStore, list_unresolved_reservations, resolve_reservation, record_settlement
from lib.fixture import AT, EVIDENCE, client, create, temporary_store, balances

with temporary_store() as (store, path):
    payer = client(store)
    first_id = create(payer)
    # Both paid responses were lost; neither transport failure releases a hold.
    second_id = create(payer)
    assert first_id != second_id
    balances(store, '0', '200000', '0')
    resolve_reservation(store, first_id, 'debited', EVIDENCE, AT)
    resolve_reservation(FileStore(path), first_id, 'debited', EVIDENCE, AT)
    record_settlement(store, first_id, dict(final=True, success=True, transaction=EVIDENCE['transaction']), AT)
    balances(store, '100000', '100000', '0')
    expired = AT + 61_000
    holds = list_unresolved_reservations(store, expired)
    assert [r['authorizationId'] for r in holds] == [second_id]
    balances(store, '100000', '0', '100000')
    # Only this second ID's independent final evidence permits releasing it.
    resolve_reservation(store, second_id, 'not_debited', dict(
        source='operator', note='Retry ID independently verified: no historical debit'), expired)
    balances(store, '100000', '0', '0')
    assert len(FileStore(path).get()['reservations']) == 2
