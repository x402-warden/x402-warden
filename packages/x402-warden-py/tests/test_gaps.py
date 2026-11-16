import inspect
import asyncio
import json
from types import SimpleNamespace
import pytest
from x402 import x402Client, x402ClientSync
from x402.http.x402_http_client import x402HTTPClient, x402HTTPClientSync
from x402.http.utils import encode_payment_required_header
from x402.schemas.hooks import PaymentRequiredHeadersResult, PaymentResponseContext
from x402_warden import guard, MemoryStore, capture_request_url, evaluate
from test_sdk import MockSignerScheme, challenge, invoke, NETWORK, PAYEE

ORIGIN = 'https://merchant.example'
ITEM = ORIGIN + '/item'

@pytest.fixture(params=[x402ClientSync, x402Client], ids=['sync', 'async'])
def f(request):
    client = request.param().register(NETWORK, signer := MockSignerScheme())
    http = (x402HTTPClientSync if request.param is x402ClientSync else x402HTTPClient)(client)
    return SimpleNamespace(client=client, http=http, signer=signer, store=MemoryStore(),
                           observed=capture_request_url(http), diagnostics=[])

def install(f, policy=None, state=None, **options):
    if state is not None:
        f.store.set(state)
    guard(f.client, policy or {}, store=f.store, observed_urls=f.observed,
          require_observed_url=True, on_diagnostic=f.diagnostics.append, **options)

def run(value):
    return asyncio.run(value) if inspect.isawaitable(value) else value

def create(f, q=None, actual=ITEM):
    q = q if q is not None else challenge(url=ITEM)
    async def both():
        await f.http.handle_payment_required(q, actual)
        return await f.client.create_payment_payload(q)
    if isinstance(f.client, x402ClientSync):
        f.http.handle_payment_required(q, actual)
        return f.client.create_payment_payload(q)
    return asyncio.run(both())

def attempt(call):
    try:
        call()
    except Exception as error:
        return error

def receipt(f, payload, evidence):
    # Official response dispatch, with a plain context as accepted by warden;
    # SettleResponse schemas omit payee and require transaction. Preserve hostile fields.
    ctx = SimpleNamespace(payment_payload=payload, requirements=payload.accepted,
                          settle_response=evidence, payment_required=None, error=None)
    invoke(f.client, 'handle_payment_response', ctx)

def occupied(f):
    s = f.store.get()
    return sum(int(s.get(k, 0)) for k in ['spentAtomic', 'pendingAtomic', 'unresolvedAtomic'])

@pytest.mark.parametrize('actual,advertised', [
    (ORIGIN+'/premium?customer=A', ORIGIN+'/basic'),
    (ORIGIN+'/item?customer=A', ORIGIN+'/item?customer=B')], ids=['path','query'])
def test_binding_url(f, actual, advertised):
    install(f)
    error = attempt(lambda: create(f, challenge(url=advertised), actual))
    assert f.signer.signed == 0, f'unsafe: URL mismatch produced {f.signer.signed} signature(s); error={error}'

@pytest.mark.parametrize('kind', ['method', 'body'])
@pytest.mark.xfail(strict=True, reason='D6 method/body not bound: docs/trust-boundary.md')
def test_binding_operation(f, kind):
    install(f)
    # A real transport request and explicit asserted operation. Official HTTP
    # handle_402_response accepts request_url only; method/body have no channel.
    import httpx
    request = httpx.Request('POST', ITEM, content=b'{"customer":"A"}')
    wire = challenge(url=ITEM).model_dump(by_alias=True)
    wire['resource'].update(method='GET' if kind == 'method' else 'POST', body='{"customer":"B"}')
    encoded = __import__('base64').b64encode(json.dumps(wire).encode()).decode()
    attempt(lambda: run(f.http.handle_402_response({'PAYMENT-REQUIRED':encoded}, None, str(request.url))))
    assert request.method == 'POST' and request.content == b'{"customer":"A"}'
    assert f.signer.signed == 0, f'unsafe: {kind} mismatch produced {f.signer.signed} signature(s)'

def test_binding_price_pin(f):
    actual = ORIGIN+'/premium?customer=A'
    install(f, {'expectedPriceUsd':{actual:'0.01'}})
    attempt(lambda: create(f, challenge(url=ORIGIN+'/basic'), actual))
    assert f.signer.signed == 0, 'unsafe: observed URL price pin bypassed'

def test_binding_price_history(f):
    actual = ORIGIN+'/premium?customer=A'
    install(f, {'maxPriceDriftPercent':0}, {'prices':{actual:'10000'}})
    attempt(lambda: create(f, challenge(url=ORIGIN+'/basic'), actual))
    assert f.signer.signed == 0, 'unsafe: observed URL price history bypassed'

def test_binding_history_write(f):
    actual = ORIGIN+'/premium?customer=A'
    install(f)
    p = create(f, challenge(url=actual), actual)
    receipt(f, p, {'success':True, 'transaction':'fabricated'})
    assert ORIGIN+'/basic' not in f.store.get().get('prices', {}), 'unsafe: advertised URL receives trusted price history'

def test_control_binding_equal_and_cross_origin(f):
    install(f)
    create(f)
    assert f.signer.signed == 1
    error = attempt(lambda: create(f, challenge(url='https://foreign.example/item')))
    assert 'resource_origin_mismatch' in str(error)
    assert f.signer.signed == 1

def test_control_origin_payee_pin(f):
    install(f, {'payToPins':{ORIGIN:'0x'+'22'*20}}, url_binding='origin')
    error = attempt(lambda: create(f, challenge(url=ORIGIN+'/basic'), ORIGIN+'/premium'))
    assert 'payto_drift' in str(error) and f.signer.signed == 0

def test_control_advertised_price_pin(f):
    install(f, {'expectedPriceUsd':{ITEM:'0.01'}})
    error = attempt(lambda: create(f))
    assert 'expected_price_exceeded' in str(error) and f.signer.signed == 0

def test_control_forged_success_does_not_prove_delivery(f):
    install(f)
    p = create(f)
    ctx = SimpleNamespace(payment_payload=p, requirements=p.accepted, settle_response={'success':True},
                          payment_required=None, error=None, status=200, body_bytes=0)
    invoke(f.client, 'handle_payment_response', ctx)
    assert any(d['code'] == 'paid_empty' for d in f.diagnostics)
    assert not any('deliver' in k.lower() for k in f.store.get())

def test_forged_success_official_wire_empty_transaction(f):
    install(f)
    p = create(f)
    from x402.http.utils import encode_payment_response_header
    from x402.schemas import SettleResponse
    header = encode_payment_response_header(SettleResponse(success=True, transaction='', network=NETWORK))
    run(f.http.process_payment_result(p, lambda name: header if name.lower() == 'payment-response' else None, 200))
    assert f.store.get()['spentAtomic'] == '100000', 'D7: success always debits'

def evidence(variant):
    result = {'success':True, 'network':NETWORK, 'transaction':'0x'+'00'*32, 'payTo':PAYEE}
    if variant == 'wrong-network': result['network'] = 'eip155:1'
    if variant == 'wrong-payee': result['payTo'] = '0x'+'22'*20
    if variant == 'no-hash': del result['transaction']
    return result

@pytest.mark.parametrize('variant', ['nonexistent','wrong-network','wrong-payee','no-hash'])
def test_forged_success(f, variant):
    install(f, {'maxDailyUsd':'0.1'})
    p = create(f)
    receipt(f, p, evidence(variant))
    s = f.store.get()
    actual = {'statuses':[r['status'] for r in s['reservations'].values()],
              'pins':s.get('payToPins', {}), 'prices':s.get('prices', {})}
    assert actual == {'statuses':['spent'], 'pins':{}, 'prices':{}}, f'unsafe: unauthenticated success commits settlement and observations: {actual}'

@pytest.mark.parametrize('variant', ['nonexistent','wrong-network','wrong-payee','no-hash'])
def test_control_forged_success_never_restores_budget(f, variant):
    install(f, {'maxDailyUsd':'0.1'})
    p = create(f)
    receipt(f, p, evidence(variant))
    receipt(f, p, evidence(variant))
    assert occupied(f) == 100000
    error = attempt(lambda: create(f))
    assert 'max_daily' in str(error)
    assert f.signer.signed == 1
    assert not any(d['code'].startswith('verified') or 'delivered' in d['code'] for d in f.diagnostics)

@pytest.mark.parametrize('field', ['domain','uri','resources'])
@pytest.mark.xfail(strict=True, reason='D8: sign-in hooks precede payment: docs/trust-boundary.md')
def test_siwx_order(f, field):
    install(f, {'maxPerCallUsd':'0'})
    q = challenge(url=ITEM)
    login = {'domain':'merchant.example', 'uri':ITEM, 'resources':[ITEM]}
    login[field] = 'foreign.example' if field == 'domain' else 'https://foreign.example/login' if field == 'uri' else ['https://foreign.example/premium']
    q.extensions = {'sign-in-with-x':login}
    signatures = []
    def hook(ctx):
        signatures.append(ctx.payment_required.extensions['sign-in-with-x'])
        return PaymentRequiredHeadersResult(headers={'SIGN-IN-WITH-X':'inert-login-signature'})
    f.http.on_payment_required(hook)
    # Real official HTTP helper runs the header hook and returns before creating payment.
    headers, payload = run(f.http.handle_402_response({'PAYMENT-REQUIRED':encode_payment_required_header(q)}, None, ITEM))
    assert headers['SIGN-IN-WITH-X'] == 'inert-login-signature' and payload is None
    assert f.signer.signed == 0 and not f.store.get().get('reservations')
    assert len(signatures) == 0, f'unsafe: foreign {field} signed before any payment guard check'

@pytest.mark.xfail(strict=True, reason='Retry creates fresh authorization: docs/holds.md')
def test_lost_response_retry(f):
    # Same helper signer as SDK suite, adding fresh authorization nonces.
    original = f.signer.create_payment_payload
    def sign(req):
        data = original(req)
        data['authorization'] = {'from':'0x'+'33'*20,'to':req.pay_to,'value':req.amount,'nonce':str(f.signer.signed),'validBefore':str(__import__('time').time_ns()//1000000000+60)}
        return data
    f.signer.create_payment_payload = sign
    install(f, {'maxDailyUsd':'0.3'})
    first = create(f)  # seller accepts this, but its response is lost: no response callback
    assert occupied(f) == 100000
    key = next(iter(f.store.get()['reservations']))
    second = None
    try:
        second = create(f, challenge(url=ITEM))  # fresh 402 for identical request
    except Exception:
        pass
    assert f.store.get()['reservations'][key]['status'] != 'spent'
    if second is not None:
        assert first.payload['authorization']['nonce'] != second.payload['authorization']['nonce']
    assert f.signer.signed == 1, f'unsafe: {f.signer.signed} authorizations, occupied={occupied(f)}'

@pytest.mark.parametrize('mode,actual,advertised,blocked', [
 ('path',ORIGIN+'/premium',ORIGIN+'/basic',True),
 ('origin',ORIGIN+'/premium',ORIGIN+'/basic',False),
 ('path',ITEM+'?a=1',ITEM,False),
 ('exact',ITEM+'?a=1',ITEM,True),
 ('path',ITEM+'?a=1',ITEM+'?a=2',True),
 ('exact',ITEM+'?a=1',ITEM+'?a=1',False),
 ('path',ORIGIN+'/a/../%ab',ORIGIN+'/%AB',False),
])
def test_d6_modes(f,mode,actual,advertised,blocked):
    install(f,url_binding=mode)
    error=attempt(lambda:create(f,challenge(url=advertised),actual))
    assert f.signer.signed == (0 if blocked else 1)
    if blocked: assert 'resource_path_mismatch' in str(error)

@pytest.mark.parametrize('value',['unknown',None,0,'PATH'])
def test_d6_invalid_option(f,value):
    with pytest.raises(ValueError,match='url_binding'): install(f,url_binding=value)

@pytest.mark.parametrize('transaction',['',None,'0x'+'00'*32,'1'*88,'fabricated',123,{},[],'0x'+'ab'*32+'\n'])
def test_d7_unverified(f,transaction):
    install(f)
    p=create(f)
    receipt(f,p,dict(success=True,transaction=transaction))
    state=f.store.get()
    assert state['spentAtomic']=='100000'
    assert state.get('prices',{})=={} and state.get('payToPins',{})=={}
    assert any(d['code']=='receipt_unverified' for d in f.diagnostics)

def test_d6_trusted_learning_path(f):
    install(f,{'maxPriceDriftPercent':0})
    p=create(f,actual=ITEM+'?unbound=1')
    receipt(f,p,dict(success=True,transaction='0x'+'ab'*32))
    state=f.store.get()
    assert state['prices'][ITEM]=='100000' and state['payToPins'][ITEM]==PAYEE
    other=challenge(cost='200000',url=ORIGIN+'/other');other.accepts[0].pay_to='0x'+'22'*20
    assert attempt(lambda:create(f,other,ORIGIN+'/other')) is None
    assert 'price_drift' in str(attempt(lambda:create(f,challenge(cost='200000'))))
    changed=challenge();changed.accepts[0].pay_to='0x'+'22'*20
    assert 'payto_drift' in str(attempt(lambda:create(f,changed)))

def test_d6_legacy_full_url_history(f):
    resource=ITEM+'#fragment'
    install(f,{'maxPriceDriftPercent':0},{'prices':{resource:'10000'}})
    assert 'price_drift' in str(attempt(lambda:create(f,challenge(url=resource),ITEM)))
    assert f.signer.signed==0
