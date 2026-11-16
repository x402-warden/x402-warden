"""Independent Python adapters; no TS code or expected results are imported."""
from copy import deepcopy
from x402_warden.policy import evaluate
from x402_warden.store import (MemoryStore, reconcile_reservations,
    resolve_reservation, record_settlement, record_payment_failure)

REQ = dict(scheme='exact', network='eip155:8453', asset='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
           payTo='0x'+'11'*20, amount='100000', maxTimeoutSeconds=60, resource='https://merchant.example/item')
START = 1794527990000
EVIDENCE = dict(source='operator', note='generated final evidence')
EVENTS = ['reserve','sign','success','failure','missing','cancel_ok','cancel_fail','debited','not_debited','repeat','restart','midnight','expire']

def occupied(state):
    return sum(int(state.get(k, '0')) for k in ('spentAtomic','pendingAtomic','unresolvedAtomic'))

def ledger(sequence, store=None, reopen=None):
    store = store if store is not None else MemoryStore()
    now, trace, model, spent = START, [], {}, 0
    day = now // 86400000
    cost = int(sequence['amount'])
    cap = cost * 4
    def tick():
        nonlocal day, spent
        if now // 86400000 != day:
            spent = 0
        day = now // 86400000
        for r in model.values():
            if r['status']=='held' and r['expires']<=now and not r['cancel'] and (not r['signed'] or sequence['unsafeExpiry']):
                r['status']='released'
    for event in sequence['events']:
        op, key = event['op'], 'h'+str(event['slot'])
        expected = None
        r = model.get(key)
        before = store.get()
        if op in ('midnight','expire'):
            now += 86400000 if op=='midnight' else 120000
            tick()
            reconcile_reservations(store, now)
        elif op == 'restart':
            store = reopen() if reopen else MemoryStore(before)
        elif op == 'reserve':
            tick()
            result = store.reserve(key, str(cost), 60000, now=now,
                reservation=dict(quoteId=key,url=REQ['resource'],payTo=REQ['payTo'],signatureState='unsigned',tofu='off',releaseUnresolvedAfterExpiry=sequence['unsafeExpiry']),
                check=lambda s:evaluate(dict(maxDailyUsd=f'{cap//1000000}.{cap%1000000:06}'),s,{**REQ,'amount':str(cost)},{}))
            held = sum(r['status']=='held' for r in model.values())
            expected = 'block' if key in model or spent+(held+1)*cost>cap else 'allow'
            assert result['decision']==expected
            if expected=='allow':
                model[key]=dict(status='held',signed=False,expires=now+60000,cancel=False)
        elif r:
            if op=='sign' and r['status']=='held':
                with store.transaction() as state:
                    state['reservations'][key].update(signatureState='signed',authorizationId='generated:'+key)
                r['signed']=True
            elif op in ('success','debited','not_debited','repeat','cancel_ok'):
                outcome = 'not_debited' if op in ('not_debited','cancel_ok') else 'debited'
                if outcome=='not_debited' and r['status']=='spent':
                    try:
                        resolve_reservation(store,key,outcome,EVIDENCE,now)
                    except ValueError as error:
                        assert 'conflicting resolution' in str(error)
                    else:
                        raise AssertionError('conflicting evidence accepted')
                else:
                    if op=='success':
                        record_settlement(store,key,dict(final=True,success=True),now)
                    else:
                        resolve_reservation(store,key,outcome,EVIDENCE,now)
                    if outcome=='debited' and r['status']!='spent':
                        spent+=cost
                    r.update(status='spent' if outcome=='debited' else 'released',cancel=False)
            elif op=='cancel_fail' and r['signed']:
                record_payment_failure(store,key,dict(phase='cancel',code='generated'),now)
                if r['status']!='spent':
                    r['status']='held'
                r['cancel']=True
            elif op=='failure':
                record_payment_failure(store,key,dict(phase='settle',code='generated'),now)
            elif op=='missing':
                reconcile_reservations(store,now)
            tick()
        state=store.get()
        assert all(int(state.get(k,'0'))>=0 for k in ('spentAtomic','pendingAtomic','unresolvedAtomic'))
        held=sum(r['status']=='held' for r in model.values())*cost
        assert occupied(state)==spent+held, 'I3/I4 model balance'
        if op=='reserve' and expected=='allow':
            assert occupied(state)<=cap
        normalized=deepcopy(state)
        normalized.setdefault('providerNonces',{})
        for entry in normalized.get('reservations',{}).values():
            entry.setdefault('tofu','settlement')
        trace.append(dict(op=op,decision=expected,state=normalized))
    return trace
