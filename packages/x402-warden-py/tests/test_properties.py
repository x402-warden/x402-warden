"""P2.10: fixed-seed properties. Hypothesis prints and shrinks every failure."""
import json
import base64
import tempfile
from pathlib import Path
import pytest
from hypothesis import given, settings, seed, strategies as st, HealthCheck
from x402_warden import evaluate, FileStore, MemoryStore, guard, quote_id, resolve_reservation
from x402_warden.policy import normalize_url, origin, atomic
from property_runner import REQ, NOW, Hooks, run_case, sequence_case, total

COUNTS = dict(G1=2000,G2=2000,G3=2000,G4=1000,G5=1000,G6=1000)

def test_g6_exact_cap_and_sixth_key_with_unresolved_restart():
    value = dict(amount='1', dailyCapAtomic='5', unsafeExpiry=False, events=[
        dict(op='reserve',slot=0),dict(op='sign',slot=0),dict(op='midnight',slot=0),dict(op='restart',slot=0),
        *[dict(op='reserve',slot=i) for i in range(1,6)], dict(op='restart',slot=0),dict(op='reserve',slot=6)])
    trace = sequence_case(value)
    assert trace[3]['state']['unresolvedAtomic'] == '1'
    assert trace[7]['decision']['decision'] == 'allow'
    assert total(trace[7]['state']) == 5
    for index in (8,10):
        assert trace[index]['decision'] == dict(decision='block',reasons=['max_daily'])
        assert trace[index]['state'] == trace[index-1]['state']
amounts = st.one_of(st.integers(0,2**256).map(str),st.tuples(st.integers(0,18),st.integers(0,2**256)).map(lambda x:'0'*x[0]+str(x[1])),st.sampled_from(['','-1','1e6',' 1','1 ','1.0','NaN','0x10','9'*1000]))
text = st.text(alphabet=st.characters(blacklist_categories=('Cs',)),max_size=40)
values = st.recursive(st.one_of(st.none(),st.booleans(),st.integers(-1000,1000),text),lambda children:st.one_of(st.lists(children,max_size=5),st.dictionaries(text,children,max_size=5)),max_leaves=20)
extras = st.one_of(values,st.fixed_dictionaries({'decimals':st.integers(0,18)}),st.fixed_dictionaries({'paymentFlow':st.sampled_from(['authorization','permit2','transfer',None])}),st.fixed_dictionaries({'validAfter':amounts,'validBefore':amounts}))
requirements = st.fixed_dictionaries(dict(scheme=st.one_of(st.sampled_from(['exact','upto','',None]),text),network=st.sampled_from([REQ['network'],'eip155:1','eip155:84532','solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp','unknown:1','eip155:',None]),asset=st.sampled_from([REQ['asset'],REQ['asset'].upper().replace('0X','0x'),'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v','',None]),payTo=st.sampled_from([REQ['payTo'],'0x'+'AB'*20,'1'*32,'bad','',None]),amount=amounts,maxTimeoutSeconds=st.one_of(st.integers(-1,1000),values),extra=extras)).map(lambda r:{**REQ,**r})
urls=st.tuples(st.sampled_from(['https://','http://','']),st.sampled_from(['merchant.example','MERCHANT.example:443','bücher.example','xn--bcher-kva.example','例え.テスト','user:pass@merchant.example','127.0.0.1:80','[::1]:8080','bad host','']),st.sampled_from(['/item','/a/../item','/%2e/item','/%2E/item','/a%2fb/','/a%2Fb','/','/item/','/é']),st.one_of(st.sampled_from(['','?a=1','?a=2#x','#fragment','?x=%2f']),st.integers(0,2**32-1).map(lambda n:f'?case={n}'))).map(''.join)
encode=lambda v:base64.b64encode(json.dumps(v).encode()).decode()
wires=st.one_of(text,values.map(encode),st.fixed_dictionaries(dict(success=st.booleans(),transaction=st.one_of(text,st.none()),errorReason=st.sampled_from(['settlement_pending','before_verify_hook_error','before_settle_hook_error','']))).map(encode),st.sampled_from(['!!!!','eyJ','e30=',base64.b64encode(b'{"success":true,"success":false}').decode(),base64.b64encode(('['*200+']'*200).encode()).decode()]))
fields=['maxPerCallUsd','maxDailyUsd','allowedNetworks','allowedAssets','payToPins','maxPriceDriftPercent','expectedPriceUsd','maxPriceDriftMultiple','maxAuthorizationSeconds','authorizationClockSkewSeconds','releaseUnresolvedAfterExpiry','tofu','sanctionedAddresses','unknown']
policies=st.tuples(st.sampled_from(fields),st.one_of(values,amounts,st.sampled_from(['settlement','allowed','off','0.1',[REQ['network']],{REQ['network']:[REQ['asset']]},{'https://merchant.example':REQ['payTo']}]))).map(lambda kv:dict([kv]))
from property_generators import SEQUENCES as sequences
generators=dict(G1=amounts,G2=st.fixed_dictionaries(dict(requirements=requirements,accepts=st.lists(requirements,max_size=5))),G3=urls,G4=wires,G5=st.fixed_dictionaries(dict(policy=policies,binding=st.sampled_from(['origin','path','exact','bad',None]))),G6=sequences)

def fixed(count):
    return settings(max_examples=count,derandomize=True,database=None,deadline=None,suppress_health_check=[HealthCheck.too_slow])

def check_decision(d):
    assert d['decision'] in ('allow','block')
    assert isinstance(d['reasons'],list)
    assert (d['decision']=='allow') == (len(d['reasons'])==0)

def test_G6_first_resolution_and_repeated_resolution_regression():
    value=dict(amount='1',unsafeExpiry=False,events=[dict(op=op,slot=slot) for op,slot in
        [('reserve',1),('repeat',1),('reserve',0),('restart',0),('repeat',1)]])
    trace=sequence_case(value)
    assert trace[1]['state']['spentAtomic']=='1'
    assert trace[4]['state']['spentAtomic']=='1'
    assert trace[4]['state']['pendingAtomic']=='1'

@pytest.mark.parametrize('value',[None,object(),{},''])
def test_G4_invalid_client_registration_is_typed(value):
    with pytest.raises(TypeError,match='unsupported client'):
        guard(value,{})

@pytest.mark.parametrize('registry',[None,[],{'network':[]},{'network':{'exact':object()}}])
def test_G4_invalid_sdk_registry_is_typed(registry):
    client=Hooks()
    client._schemes=registry
    with pytest.raises(TypeError,match='invalid SDK scheme registry'):
        guard(client,{})
    assert not hasattr(client,'before')  # Registration failed before mutation.

def test_G4_empty_wire_regression():
    result=run_case('G4','')
    assert result['decision']['decision']=='block'
    assert result['state']['pendingAtomic']==REQ['amount']

def test_I6_authority_aliases_and_pending_diagnostics_regression():
    for resource in ['http:///item','https:item','http:///%2e/item#fragment','https://%6derchant.example/item']:
        expected=dict(decision='block',reasons=['check_error'])
        assert evaluate({},{},{**REQ,'resource':resource},{},REQ['resource'],NOW//1000)==expected
    result=run_case('G4',encode(dict(success=True,transaction='bad',errorReason='settlement_pending')))
    assert [d['message'] for d in result['diagnostics']]==[
        'Settlement is pending; payment and delivery remain uncertain.',
        'Successful receipt debited; transaction format is unverified, so no observations are learned.']
    assert result['state']['spentAtomic']==REQ['amount']

def property_case(group, value):
    result=run_case(group,value)
    if group!='G6': check_decision(result['decision'])
    if group=='G1':
        d=evaluate({'maxPerCallUsd':'0.1'},{},{**REQ,'amount':value},{})
        if not value.isascii() or not value.isdigit(): assert d['decision']=='block'
        else:
            assert d['decision']==('block' if int(value)>100000 else 'allow')
            assert atomic(str(atomic(value)))==atomic(value)  # I9
            assert d==evaluate({'maxPerCallUsd':'0.1'},{},{**REQ,'amount':str(int(value))},{})
    if group=='G3':
        decisions=[evaluate({},{},{**REQ,'resource':value},{},REQ['resource'],NOW//1000,url_binding=m) for m in ('origin','path','exact')]
        for a,b in zip(decisions,decisions[1:]):
            if a['decision']=='block': assert b['decision']=='block'  # I7
        try: normalized=normalize_url(value)
        except ValueError: pass
        else:
            assert normalize_url(normalized)==normalized
            assert origin(origin(value))==origin(value)
            assert quote_id({**REQ,'resource':value})==quote_id({**REQ,'resource':normalized})
    if group=='G4' and result['state']['reservations']['wire']['status']=='spent':
        assert result['state']['spentAtomic']==REQ['amount']
        if any(d['code']=='receipt_unverified' for d in result['diagnostics']):
            assert 'payToPins' not in result['state'] and 'prices' not in result['state']  # I8
    if group=='G5': assert evaluate({'unknown':True},{},REQ,{})['decision']=='block'
    if group=='G6':
        with tempfile.TemporaryDirectory(prefix='warden-property-') as directory:
            path=Path(directory)/'ledger.json'
            assert sequence_case(value,FileStore(path),lambda _:FileStore(path))==result
        previous=None
        for event,row in zip(value['events'],result):
            state=row['state']; check_decision(row['decision'])
            assert all(int(state.get(k,0))>=0 for k in ('spentAtomic','pendingAtomic','unresolvedAtomic'))
            assert total(state)<=4000000  # I3
            for key,r in (previous or {}).get('reservations',{}).items():
                after=state['reservations'][key]
                if r['status'] in ('reserved','uncertain','unresolved') and after['status']=='released':
                    assert event['op'] in ('cancel_ok','not_debited','repeat') or r['signatureState']=='unsigned' or (value['unsafeExpiry'] and r.get('authorizationId'))  # I4
            # The runner checks both applications even without prior evidence.
            if previous and previous.get('reservations',{}).get(str(event['slot']),{}).get('resolution') and event['op']=='repeat' and row['decision']['decision']=='allow':
                assert state['spentAtomic']==previous['spentAtomic']  # I5
            previous=state

# Separate functions preserve independent shrinking and exact generator budgets.
def make_property(group):
    @seed(402)
    @fixed(COUNTS[group])
    @given(generators[group])
    def check(value): property_case(group,value)
    return check
for group in generators: globals()['test_property_'+group]=make_property(group)

@seed(402)
@fixed(1000)
@given(text,st.booleans())
def test_provider_and_store_errors_abort(message,provider):
    class BrokenStore(MemoryStore):
        def transaction(self): raise ValueError(message)
    class BrokenProvider:
        def audit(self,*args): raise RuntimeError(message)
    client=Hooks()
    guard(client,{},store=MemoryStore() if provider else BrokenStore(),provider=BrokenProvider() if provider else None,require_observed_url=False,on_diagnostic=lambda _:None)
    result=client.before(type('Context',(),dict(selected_requirements=dict(REQ),payment_required={},request_url=None))())
    from x402.schemas.hooks import AbortResult
    assert isinstance(result,AbortResult)
    assert 'check_error' in result.reason or 'provider_error' in result.reason

@seed(402)
@fixed(100)
@given(st.integers(1,1000000))
def test_faults_at_every_write_boundary(n):
    for stage in ('reserve','sign','resolve'):
        for boundary in ('temp_synced','renamed','directory_synced'):
            with tempfile.TemporaryDirectory(prefix='warden-fault-property-') as directory:
                armed=False
                def fail(b,state):
                    if armed and b==boundary: raise OSError('injected persistence failure')
                path=Path(directory)/'state.json'
                store=FileStore(path,0,fail)
                def reserve(): store.reserve('key',str(n),60000,now=NOW,reservation=dict(quoteId='q',url=REQ['resource'],payTo=REQ['payTo'],signatureState='possible'),check=lambda s:dict(decision='allow',reasons=[]))
                def sign():
                    with store.transaction() as state: state['reservations']['key'].update(signatureState='signed',authorizationId='auth:key')
                if stage!='reserve': reserve()
                if stage=='resolve': sign()
                armed=True
                with pytest.raises(OSError,match='injected persistence failure'):
                    if stage=='reserve': reserve()
                    elif stage=='sign': sign()
                    else: resolve_reservation(store,'key','debited',dict(source='operator',note='final'),NOW)
                assert total(FileStore(path).get())==(0 if stage=='reserve' and boundary=='temp_synced' else n)
                if stage=='resolve':
                    for _ in range(2): resolve_reservation(FileStore(path),'key','debited',dict(source='operator',note='final'),NOW)
                    assert FileStore(path).get()['spentAtomic']==str(n)
