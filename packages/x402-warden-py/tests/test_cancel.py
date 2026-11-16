import pytest
from x402 import x402ClientSync
from x402_warden import (guard, FileStore, MemoryStore, authorization_id,
    record_payment_failure, record_settlement, resolve_reservation, reconcile_reservations)
from test_sdk import MockSignerScheme, NETWORK, challenge

@pytest.mark.parametrize('durable',[False,True])
@pytest.mark.parametrize('receipt',[False,True])
def test_cancel_unknown_restart_and_same_intent(tmp_path,durable,receipt):
    path=tmp_path/'ledger.json'
    store=FileStore(path) if durable else MemoryStore()
    at=1794484800000
    client=guard(x402ClientSync().register(NETWORK,MockSignerScheme()),
        {'releaseUnresolvedAfterExpiry':True},store=store,now=lambda:at,require_observed_url=False)
    payload=client.create_payment_payload(challenge())
    aid=authorization_id(payload)
    if receipt:
        record_settlement(store,aid,dict(final=True,success=True,transaction='tx'),at)
    for _ in range(2):
        record_payment_failure(store,aid,dict(phase='cancel',code='facilitator_unavailable'),at)
    if durable:
        store=FileStore(path)
    reconcile_reservations(store,at+3600000)
    state=store.get()
    r=next(iter(state['reservations'].values()))
    assert r['authorizationId']==aid and r['cancelUnknown'] is True
    assert state['spentAtomic']==('100000' if receipt else '0')
    assert state['unresolvedAtomic']==('0' if receipt else '100000')
    signer=MockSignerScheme()
    signer.signed=100
    restarted=guard(x402ClientSync().register(NETWORK,signer),{},store=store,now=lambda:at,require_observed_url=False)
    pr=challenge()
    pr.accepts[0].max_timeout_seconds=120
    with pytest.raises(Exception,match='cancel_outcome_unknown'):
        restarted.create_payment_payload(pr)
    evidence=dict(source='operator',note='final outcome checked',resolvedBy='operator:alice',evidenceSource='chain:local-node',observedAt=at-1000)
    resolve_reservation(store,aid,'debited' if receipt else 'not_debited',evidence,at)
    r=next(iter(store.get()['reservations'].values()))
    assert r['resolution']['resolvedBy']=='operator:alice'
    assert r['resolution']['observedAt']==at-1000
    assert 'cancelUnknown' not in r
    restarted.create_payment_payload(challenge())

def test_cancel_failure_after_reserve_blocks_signer():
    signer=MockSignerScheme()
    store=MemoryStore()
    at=1794484800000
    client=guard(x402ClientSync().register(NETWORK,signer),{},store=store,now=lambda:at,require_observed_url=False)
    p=client.create_payment_payload(challenge())
    client.on_before_payment_creation(lambda ctx:record_payment_failure(store,authorization_id(p),dict(phase='cancel',code='timeout'),at))
    with pytest.raises(Exception,match='cancel_outcome_unknown'):
        client.create_payment_payload(challenge())
    assert signer.signed==1
    assert store.get()['unresolvedAtomic']=='100000'
    assert store.get()['pendingAtomic']=='0'
