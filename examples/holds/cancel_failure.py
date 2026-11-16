from unittest import TestCase
from x402_warden import (FileStore, list_unresolved_reservations,
                             record_payment_failure, resolve_reservation, record_settlement)
from lib.fixture import AT, EVIDENCE, client, create, temporary_store, balances

for prior_debit in (False, True):
    with temporary_store() as (store, path):
        aid = create(client(store, releaseUnresolvedAfterExpiry=True))
        if prior_debit:
            record_settlement(store, aid, dict(final=True, success=True), AT)
        record_payment_failure(store, aid, dict(phase='cancel', code='facilitator_unavailable'), AT)
        store = FileStore(path)
        expired = AT + 61_000
        holds = list_unresolved_reservations(store, expired)
        assert len(holds) == 1
        assert holds[0]['cancelUnknown'] is True
        balances(store, '100000' if prior_debit else '0', '0', '0' if prior_debit else '100000')
        restarted = client(store, releaseUnresolvedAfterExpiry=True)
        with TestCase().assertRaisesRegex(Exception, 'cancel_outcome_unknown'):
            create(restarted, timeout=120)
        if prior_debit:
            with TestCase().assertRaisesRegex(ValueError, 'conflicting resolution'):
                resolve_reservation(store, aid, 'not_debited', EVIDENCE, expired)
        proof = {**EVIDENCE, 'note': 'Final debit confirmed' if prior_debit else 'Definitive no historical debit confirmed'}
        resolve_reservation(store, aid, 'debited' if prior_debit else 'not_debited', proof, expired)
        assert list_unresolved_reservations(store, expired) == []
        create(restarted)
        balances(store, '100000' if prior_debit else '0', '100000', '0')
