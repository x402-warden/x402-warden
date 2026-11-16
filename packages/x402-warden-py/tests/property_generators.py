import base64
import json
from hypothesis import strategies as st
from property_support import REQ, EVENTS

AMOUNTS = st.one_of(st.integers(0,2**256).map(str),st.tuples(st.integers(0,18),st.integers(0,2**256)).map(lambda x:'0'*x[0]+str(x[1])),st.sampled_from(['','-1','1e6',' 1','1 ','1.0','NaN','0x10','9'*1000]))
JSON = st.recursive(st.none()|st.booleans()|st.integers(-(2**53-1),2**53-1)|st.text(max_size=40),lambda x:st.lists(x,max_size=5)|st.dictionaries(st.text(max_size=15),x,max_size=5),max_leaves=20)
EXTRAS = st.one_of(JSON,st.fixed_dictionaries({'decimals':st.integers(0,18)}),st.fixed_dictionaries({'paymentFlow':st.sampled_from(['authorization','permit2','transfer',None])}),st.fixed_dictionaries({'validAfter':AMOUNTS,'validBefore':AMOUNTS}))
REQUIREMENTS = st.fixed_dictionaries(dict(scheme=st.one_of(st.sampled_from(['exact','upto','',None]),st.text(max_size=20)),network=st.sampled_from([REQ['network'],'eip155:1','eip155:84532','solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp','unknown:1','eip155:',None]),asset=st.sampled_from([REQ['asset'],REQ['asset'].upper().replace('0X','0x'),'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v','',None]),payTo=st.sampled_from([REQ['payTo'],'0x'+'AB'*20,'1'*32,'bad','',None]),amount=AMOUNTS,maxTimeoutSeconds=st.one_of(st.integers(-1,1000),JSON),extra=EXTRAS)).map(lambda x:{**REQ,**x})
URLS = st.tuples(st.sampled_from(['https://','http://','']),st.sampled_from(['merchant.example','MERCHANT.example:443','bücher.example','xn--bcher-kva.example','例え.テスト','user:pass@merchant.example','127.0.0.1:80','[::1]:8080','bad host','']),st.sampled_from(['/item','/a/../item','/%2e/item','/%2E/item','/a%2fb/','/a%2Fb','/','/item/','/é']),st.one_of(st.sampled_from(['','?a=1','?a=2#x','#fragment','?x=%2f']),st.integers(0,2**32-1).map(lambda n:f'?case={n}'))).map(''.join)
WIRES = st.one_of(st.text(max_size=1000),JSON.map(lambda x:base64.b64encode(json.dumps(x).encode()).decode()),st.sampled_from(['!!!!','eyJ','e30=',base64.b64encode(b'{"success":true,"success":false}').decode(),base64.b64encode(b'['*200+b']'*200).decode()]))
POLICY_FIELDS = ['maxPerCallUsd','maxDailyUsd','allowedNetworks','allowedAssets','payToPins','maxPriceDriftPercent','expectedPriceUsd','maxPriceDriftMultiple','maxAuthorizationSeconds','authorizationClockSkewSeconds','releaseUnresolvedAfterExpiry','tofu','sanctionedAddresses','unknown']
POLICIES = st.tuples(st.sampled_from(POLICY_FIELDS),st.one_of(JSON,AMOUNTS,st.sampled_from(['settlement','allowed','off','0.1']),st.just([REQ['network']]),st.just({REQ['network']:[REQ['asset']]}),st.just({'https://merchant.example':REQ['payTo']}))).map(lambda x:{x[0]:x[1]})
def boundary_sequence(value):
    value = dict(value)
    boundary = value.pop('boundary')
    if boundary:
        unit = int(value['dailyCapAtomic']) // 5
        value['events'] = [dict(op='reserve', slot=0, amount=str(unit), safe=True),
            dict(op='sign', slot=0), dict(op='midnight', slot=0), dict(op='restart', slot=0),
            *[dict(op='reserve', slot=slot, amount=str(unit)) for slot in (1,2,3)],
            dict(op='reserve', slot=4, amount=str(int(value['dailyCapAtomic'])-4*unit)),
            dict(op='reserve', slot=5, amount='1'), dict(op='restart', slot=0), dict(op='reserve', slot=6, amount='1')]
    return value

SEQUENCES = st.fixed_dictionaries(dict(amount=st.integers(1,1000000).map(str),dailyCapAtomic=st.integers(5,500000).map(str),unsafeExpiry=st.booleans(),boundary=st.booleans(),events=st.lists(st.fixed_dictionaries(dict(op=st.sampled_from(EVENTS),slot=st.integers(0,15))),min_size=1,max_size=12))).map(boundary_sequence)
