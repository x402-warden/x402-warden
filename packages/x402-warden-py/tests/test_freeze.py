import inspect
import pytest
import x402_warden as api

def test_freeze_keyword_only_and_strict_default():
    signature = inspect.signature(api.guard)
    assert signature.parameters['provider'].kind == inspect.Parameter.KEYWORD_ONLY
    assert signature.parameters['require_observed_url'].default is True

def test_freeze_public_surface():
    for name in ('Pre' + 'flight' + 'Provider', 'DurableStore', 'canonical'):
        assert not hasattr(api, name)
    from x402_warden.spec import canonical, personal_hash
    assert canonical({}) == '{}'

def test_freeze_schema():
    assert api.MemoryStore().get()['schemaVersion'] == 1
    with pytest.raises(ValueError):
        api.MemoryStore({'schemaVersion': 2}).get()

def test_freeze_resolution():
    store = api.MemoryStore({'pendingAtomic':'10','reservations':{'h':dict(key='h',quoteId='q',amount='10',expiresAt=9999999999999,status='reserved',url='https://example.com/',payTo='p')}})
    with pytest.raises(TypeError):
        api.resolve_reservation(store, 'h', 'debited')
    with pytest.raises(ValueError):
        api.resolve_reservation(store, 'h', 'debited', {'source':'operator','note':' '})
    evidence = dict(source='operator',note='confirmed')
    api.resolve_reservation(store,'h','not_debited',evidence)
    api.resolve_reservation(store,'h','debited',evidence)
    restarted = api.MemoryStore(store.get())
    api.resolve_reservation(restarted,'h','debited',evidence)
    assert restarted.get()['spentAtomic'] == '10'
    assert len(restarted.get()['reservations']['h']['resolutions']) == 2
    with pytest.raises(ValueError):
        api.resolve_reservation(restarted,'h','not_debited',evidence)

@pytest.mark.parametrize('v', __import__('json').loads((__import__('pathlib').Path(__file__).resolve().parents[3] / 'spec/policy/vectors/ledger.json').read_text()))
def test_freeze_ledger_vectors(v):
    from x402_warden.vectors import ledger_vector
    assert ledger_vector(v) == v['expected']

def test_freeze_late_settlement_history():
    store = api.MemoryStore({'pendingAtomic':'10','reservations':{'h':dict(key='h',quoteId='q',amount='10',expiresAt=9999999999999,status='reserved',url='https://example.com/',payTo='p')}})
    api.resolve_reservation(store,'h','not_debited',dict(source='operator',note='checked'))
    for _ in range(2):
        api.record_settlement(store,'h',dict(final=True,success=True,transaction='tx'))
    assert store.get()['spentAtomic'] == '10'
    assert len(store.get()['reservations']['h']['resolutions']) == 2

def test_freeze_public_types():
    for name in ('Policy','State','Reservation','Decision','Diagnostic','Provider','AuditResult','AuditChallenge','Options','Store','CreationContext','ResponseContext'):
        assert hasattr(api,name)

def test_freeze_file_migration_and_future_guard_block(tmp_path):
    import json
    from x402 import x402ClientSync
    from test_sdk import challenge, MockSignerScheme, NETWORK
    path = tmp_path / 'ledger.json'
    path.write_text('{}')
    store = api.FileStore(path)
    assert store.get()['schemaVersion'] == 1
    assert path.read_text() == '{}'
    with store.transaction():
        pass
    assert json.loads(path.read_text())['schemaVersion'] == 1
    path.write_text('{"schemaVersion":2}')
    with pytest.raises(ValueError):
        store.get()
    client = api.guard(x402ClientSync().register(NETWORK,MockSignerScheme()),{},store=store,require_observed_url=False)
    with pytest.raises(Exception,match='check_error'):
        client.create_payment_payload(challenge())
    assert path.read_text() == '{"schemaVersion":2}'

def test_freeze_default_url_block_includes_fix():
    from x402 import x402ClientSync
    from test_sdk import challenge, MockSignerScheme, NETWORK
    client = api.guard(x402ClientSync().register(NETWORK,MockSignerScheme()),{})
    with pytest.raises(Exception,match='resource_url_missing: Capture'):
        client.create_payment_payload(challenge())
