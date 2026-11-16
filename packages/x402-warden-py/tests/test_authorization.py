from copy import deepcopy
import pytest
from x402 import x402ClientSync
from x402_warden import guard,MemoryStore,FileStore,authorization_id,reconcile_reservations,record_settlement,record_payment_failure,resolve_reservation
from test_sdk import MockSignerScheme,NETWORK,ASSET,PAYEE,challenge,invoke,respond,sdk

AT=1794484800000

@pytest.mark.parametrize('approved',[False,True])
@pytest.mark.parametrize('boundary',['reservation','signing'])
@pytest.mark.parametrize('change',['timeout','metadata'])
def test_legacy_migrated_cancel_unknown_blocks_replacement(sdk,approved,boundary,change):
    from x402_warden.policy import legacy_authorization_id
    client,signer,store=sdk
    def sign(requirements):
        signer.signed+=1
        body=signed()
        body['authorization']['nonce']=str(signer.signed)
        return body
    signer.create_payment_payload=sign
    guard(client,{},store=store,now=lambda:AT,require_observed_url=False)
    p=invoke(client,'create_payment_payload',challenge())
    state=store.get()
    r=next(iter(state['reservations'].values()))
    original_intent=r['intentId']
    r['authorizationId']=legacy_authorization_id(p)
    del r['intentId']
    if not approved:del r['approvedTerms']
    store.set(state)
    respond(client,p)
    assert next(iter(store.get()['reservations'].values())).get('intentId')==(original_intent if approved else None)
    def cancel(ctx=None):
        record_payment_failure(store,authorization_id(p),dict(phase='cancel',code='timeout'),AT)
    if boundary=='reservation':cancel()
    else:client.on_before_payment_creation(cancel)
    replacement=challenge()
    if change=='timeout':replacement.accepts[0].max_timeout_seconds=120
    else:replacement.accepts[0].extra={'name':'USDC'}
    with pytest.raises(Exception,match='cancel_outcome_unknown'):
        invoke(client,'create_payment_payload',replacement)
    assert signer.signed==1
    assert store.get()['unresolvedAtomic']=='100000'
    assert store.get()['pendingAtomic']=='0'
    resolve_reservation(store,authorization_id(p),'not_debited',dict(source='operator',note='final outcome checked',resolvedBy='operator:alice',evidenceSource='chain:local-node',observedAt=AT-1000),AT)
    restarted=guard(x402ClientSync().register(NETWORK,signer),{},store=store,now=lambda:AT,require_observed_url=False)
    restarted.create_payment_payload(replacement)
    assert signer.signed==2
def signed(permit=False):
    a=dict(nonce='0x01',**{'from':'0x'+'33'*20})
    if permit:
        return dict(signature='0x01',permit2Authorization=dict(a,permitted=dict(token=ASSET,amount='100000'),spender='0x'+'44'*20,deadline=str(AT//1000+300),witness=dict(to=PAYEE,validAfter='0')))
    return dict(signature='0x01',authorization=dict(a,to=PAYEE,value='100000',validBefore=str(AT//1000+300)))

@pytest.mark.parametrize('permit',[False,True])
@pytest.mark.parametrize('field',['payee','amount','asset','network','expiry'])
def test_signed_fields_reject_and_retain(sdk,permit,field):
    client,signer,store=sdk
    clock=[AT]
    body=signed(permit)
    a=body.get('authorization',body.get('permit2Authorization'))
    if field=='payee':
        if permit:a['witness']['to']='0x'+'55'*20
        else:a['to']='0x'+'55'*20
    if field=='amount':
        if permit:a['permitted']['amount']='999999'
        else:a['value']='999999'
    if field=='expiry':a['deadline' if permit else 'validBefore']=str(AT//1000+301)
    signer.create_payment_payload=lambda requirements:body
    guard(client,{'maxDailyUsd':'0.1','releaseUnresolvedAfterExpiry':True},store=store,now=lambda:clock[0],require_observed_url=False)
    if field in ('asset','network'):
        def alter_wire_envelope(ctx):
            changed=ctx.payment_payload.accepted.model_copy(update={field:'eip155:1' if field=='network' else '0x'+'55'*20})
            object.__setattr__(ctx.payment_payload,'accepted',changed)
        client.on_after_payment_creation(alter_wire_envelope)
    with pytest.raises(Exception,match='authorization_terms_mismatch|authorization_window_too_long'):
        invoke(client,'create_payment_payload',challenge())
    r=next(iter(store.get()['reservations'].values()))
    assert r.get('authorizationId') and r.get('authorizationError')
    clock[0]+=3600000
    reconcile_reservations(store,clock[0])
    state=store.get()
    assert int(state.get('unresolvedAtomic','0'))+int(state.get('pendingAtomic','0'))==100000

@pytest.mark.parametrize('permit',[False,True])
def test_identity_restart_envelopes_and_debit_once(tmp_path,permit):
    path=tmp_path/'ledger.json'
    signer=MockSignerScheme()
    signer.create_payment_payload=lambda requirements:signed(permit)
    store=FileStore(path)
    client=guard(x402ClientSync().register(NETWORK,signer),{'maxDailyUsd':'1'},store=store,now=lambda:AT,require_observed_url=False)
    p=client.create_payment_payload(challenge())
    body=signed(permit)
    body['signature']='0xdeadbeef'
    a=body.get('authorization',body.get('permit2Authorization'))
    a['nonce']='0001'
    if permit:a['witness']['validAfter']=0
    second=MockSignerScheme()
    second.create_payment_payload=lambda requirements:body
    restarted_store=FileStore(path)
    restarted=guard(x402ClientSync().register(NETWORK,second),{'maxDailyUsd':'1'},store=restarted_store,now=lambda:AT,require_observed_url=False)
    with pytest.raises(ValueError,match='authorization replay'):
        restarted.create_payment_payload(challenge())
    assert restarted_store.get()['pendingAtomic']=='100000'
    other=p.model_copy(deep=True)
    # A differently serialized wire envelope represents the same authorization.
    object.__setattr__(other,'payload',deepcopy(body))
    assert authorization_id(p)==authorization_id(other)
    for payload in [p,other,p]:respond(restarted,payload,success=True)
    record_settlement(restarted_store,authorization_id(other),dict(final=True,success=True,transaction='tx'),AT)
    assert restarted_store.get()['spentAtomic']=='100000'
    assert restarted_store.get()['pendingAtomic']=='0'

def test_ceiling_is_anchored_to_reservation(sdk):
    client,signer,store=sdk
    clock=[AT]
    def sign(requirements):
        clock[0]+=120000
        body=signed()
        body['authorization']['validBefore']=str(AT//1000+301)
        return body
    signer.create_payment_payload=sign
    guard(client,{},store=store,now=lambda:clock[0],require_observed_url=False)
    with pytest.raises(ValueError,match='authorization_window_too_long'):
        invoke(client,'create_payment_payload',challenge())
    assert next(iter(store.get()['reservations'].values()))['reservedAt']==AT

@pytest.mark.parametrize('receipt',[False,True])
def test_legacy_identity_alias_migration(sdk,receipt):
    from x402_warden.policy import legacy_authorization_id
    client,signer,store=sdk
    signer.create_payment_payload=lambda requirements:signed()
    guard(client,{},store=store,now=lambda:AT,require_observed_url=False)
    p=invoke(client,'create_payment_payload',challenge())
    if receipt:record_settlement(store,authorization_id(p),dict(final=True,success=True),AT)
    state=store.get()
    r=next(iter(state['reservations'].values()))
    legacy=legacy_authorization_id(p)
    r['authorizationId']=legacy
    del r['approvedTerms']
    store.set(state)
    if not receipt:
        with pytest.raises(Exception,match='authorization_identity_unavailable'):
            invoke(client,'create_payment_payload',challenge())
    respond(client,p)
    assert next(iter(store.get()['reservations'].values()))['legacyAuthorizationId']==legacy
    body=signed()
    body['signature']='different'
    signer.create_payment_payload=lambda requirements:body
    with pytest.raises(ValueError,match='authorization replay'):
        invoke(client,'create_payment_payload',challenge())
    for _ in range(2):respond(client,p,success=True)
    record_settlement(store,legacy,dict(final=True,success=True),AT)
    assert store.get()['spentAtomic']=='100000'
    assert store.get()['pendingAtomic']=='0'

@pytest.mark.parametrize('permit',[False,True])
@pytest.mark.parametrize('seconds',[60,61])
def test_custom_policy_ceiling(sdk,permit,seconds):
    client,signer,store=sdk
    body=signed(permit)
    a=body.get('authorization',body.get('permit2Authorization'))
    a['deadline' if permit else 'validBefore']=str(AT//1000+seconds)
    signer.create_payment_payload=lambda requirements:body
    guard(client,{'maxAuthorizationSeconds':60},store=store,now=lambda:AT,require_observed_url=False)
    if seconds==60:invoke(client,'create_payment_payload',challenge())
    else:
        with pytest.raises(ValueError,match='authorization_window_too_long'):
            invoke(client,'create_payment_payload',challenge())
    assert next(iter(store.get()['reservations'].values()))['authorizationLimitSeconds']==60

@pytest.mark.parametrize('field',['payee','expiry'])
def test_invalid_signature_cannot_refund_through_duplicate_nonce(sdk,field):
    client,signer,store=sdk
    signer.create_payment_payload=lambda requirements:signed()
    guard(client,{},store=store,now=lambda:AT,require_observed_url=False)
    invoke(client,'create_payment_payload',challenge())
    body=signed()
    if field=='payee':body['authorization']['to']='0x'+'55'*20
    else:body['authorization']['validBefore']=str(AT//1000+301)
    signer.create_payment_payload=lambda requirements:body
    with pytest.raises(ValueError,match='authorization_terms_mismatch|authorization_window_too_long'):
        invoke(client,'create_payment_payload',challenge())
    assert store.get()['pendingAtomic']=='200000'
    assert sum(bool(r.get('authorizationError')) for r in store.get()['reservations'].values())==1

@pytest.mark.parametrize('field',['valid','payee','amount','network','scheme'])
def test_v1_reserved_terms_and_accounting(sdk,field):
    from x402.schemas.v1 import PaymentRequiredV1, PaymentRequirementsV1
    client,signer,store=sdk
    clock=[AT]
    body=signed()
    if field=='payee':body['authorization']['to']='0x'+'55'*20
    if field=='amount':body['authorization']['value']='999999'
    signer.create_payment_payload=lambda requirements:body
    client.register_v1(NETWORK,signer)
    guard(client,{'releaseUnresolvedAfterExpiry':True},store=store,now=lambda:clock[0],require_observed_url=False)
    def change_envelope(ctx):
        if field=='network':object.__setattr__(ctx.payment_payload,'network','eip155:1')
        if field=='scheme':object.__setattr__(ctx.payment_payload,'scheme','other')
    client.on_after_payment_creation(change_envelope)
    pr=PaymentRequiredV1(accepts=[PaymentRequirementsV1(scheme='exact',network=NETWORK,asset=ASSET,max_amount_required='100000',pay_to=PAYEE,max_timeout_seconds=60,resource='https://merchant.example/item')])
    if field=='valid':
        payload=invoke(client,'create_payment_payload',pr)
        assert not hasattr(payload,'accepted')
        assert store.get()['pendingAtomic']=='100000'
        assert not next(iter(store.get()['reservations'].values())).get('authorizationError')
        record_settlement(store,authorization_id(payload),dict(final=True,success=True),clock[0])
        assert store.get()['pendingAtomic']=='0'
        assert store.get()['spentAtomic']=='100000'
    else:
        with pytest.raises(ValueError,match='authorization_terms_mismatch'):
            invoke(client,'create_payment_payload',pr)
        clock[0]+=3600000
        reconcile_reservations(store,clock[0])
        state=store.get()
        assert int(state.get('pendingAtomic','0'))+int(state.get('unresolvedAtomic','0'))==100000
        assert next(iter(state['reservations'].values()))['authorizationError']=='authorization_terms_mismatch'

@pytest.mark.parametrize('kind',['opaque-evm','solana','spent','released','uncertain','unresolved'])
def test_legacy_migration_barrier_scope(sdk,kind):
    from x402_warden.store import MAX_TIMESTAMP
    client,signer,store=sdk
    pr=challenge()
    if kind=='solana':
        pr.accepts[0].network='solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
        pr.accepts[0].asset='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
        pr.accepts[0].pay_to='11111111111111111111111111111111'
        signer.find_default_asset=lambda asset,network:dict(symbol='USDC',decimals=6,address=pr.accepts[0].asset)
        client.register(pr.accepts[0].network,signer)
    status=kind if kind in ('spent','released','unresolved') else 'uncertain'
    store.set(dict(day='2026-11-12',pendingAtomic='100000' if status=='uncertain' else '0',unresolvedAtomic='100000' if status=='unresolved' else '0',spentAtomic='100000' if status=='spent' else '0',reservations={'old':dict(key='old',quoteId='old',amount='100000',status=status,signatureState='signed',authorizationId='auth:v2:old',expiresAt=MAX_TIMESTAMP if kind in ('opaque-evm','solana') else AT+300000,url=pr.resource.url,payTo=pr.accepts[0].pay_to)}))
    guard(client,{},store=store,now=lambda:AT,require_observed_url=False)
    if kind in ('uncertain','unresolved'):
        with pytest.raises(Exception,match='authorization_identity_unavailable'):
            invoke(client,'create_payment_payload',pr)
        assert signer.signed==0
    else:
        invoke(client,'create_payment_payload',pr)
        assert signer.signed==1
        assert store.get()['pendingAtomic']==('200000' if status=='uncertain' else '100000')

# P2.07: real SDK creation rejects a payload method different from its approval.
@pytest.mark.parametrize('permit',[False,True])
def test_transfer_method_mismatch_refuses_and_retains(sdk,permit):
    client,signer,store=sdk
    signer.create_payment_payload=lambda requirements:signed(permit)
    guard(client,{},store=store,now=lambda:AT,require_observed_url=False)
    pr=challenge()
    pr.accepts[0].extra={'assetTransferMethod':'eip3009' if permit else 'permit2'}
    with pytest.raises(Exception,match='authorization_terms_mismatch'):
        invoke(client,'create_payment_payload',pr)
    assert store.get()['pendingAtomic']=='100000'
    r=next(iter(store.get()['reservations'].values()))
    assert r['status']=='uncertain'
    assert r['authorizationError']=='authorization_terms_mismatch'

@pytest.mark.parametrize('version',[0,1])
def test_solana_message_version_guard_boundary_and_hold(sdk,version):
    import base64
    from x402.schemas import PaymentRequirements
    client,signer,store=sdk
    network='solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
    signer.find_default_asset=lambda asset,network:{'symbol':'USDC','decimals':6,'address':asset}
    client.register(network,signer)
    tx=base64.b64encode(bytes([1])+bytes(64)+bytes([128+version,1,0,0])+bytes(64)).decode()
    signer.create_payment_payload=lambda requirements:{'transaction':tx}
    guard(client,{},store=store,now=lambda:AT,require_observed_url=False)
    pr=challenge()
    pr.accepts=[PaymentRequirements(scheme='exact',network=network,asset='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',pay_to='11111111111111111111111111111111',amount='100000',max_timeout_seconds=60)]
    if version==1:
        with pytest.raises(Exception,match='solana_transaction_version_not_supported'):
            invoke(client,'create_payment_payload',pr)
    else:invoke(client,'create_payment_payload',pr)
    assert store.get()['pendingAtomic']=='100000'
    assert next(iter(store.get()['reservations'].values()))['status']=='uncertain'
