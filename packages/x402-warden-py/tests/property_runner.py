"""Independent Python adapter for the differential JSON protocol (test code only)."""
import base64
from copy import deepcopy
from types import SimpleNamespace
from x402_warden import (evaluate, MemoryStore, guard, authorization_id,
    reconcile_reservations, record_settlement, record_payment_failure, resolve_reservation)

NOW = 1794441570000
REQ = dict(scheme='exact', network='eip155:8453', asset='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
           payTo='0x'+'11'*20, amount='100000', maxTimeoutSeconds=60, resource='https://merchant.example/item')

def total(state):
    return sum(int(state.get(k, '0')) for k in ('spentAtomic','pendingAtomic','unresolvedAtomic'))

class Hooks:
    def __init__(self):
        self._schemes = {}
        self._schemes_v1 = {}
    def register(self, network, scheme): self._schemes[network] = {scheme.scheme: scheme}
    def register_v1(self, network, scheme): self._schemes_v1[network] = {scheme.scheme: scheme}
    def create_payment_payload(self, *args):
        raise AssertionError('response-only fixture must never sign')
    def handle_payment_response(self, ctx):
        self.response(ctx)
    def on_before_payment_creation(self, h): self.before = h
    def on_after_payment_creation(self, h): self.after = h
    def on_payment_creation_failure(self, h): self.failure = h
    def on_payment_response(self, h): self.response = h

def wire_case(wire):
    import json
    decoded = None
    try:
        decoded = json.loads(base64.b64decode(wire, validate=True).decode('utf-8'))
        decision = evaluate({}, {}, decoded, {})
    except (ValueError, UnicodeError):
        decision = dict(decision='block', reasons=['check_error'])
    payload = {'payload': {'inert':'wire'}}
    store = MemoryStore(dict(schemaVersion=1,day='2026-11-11',spentAtomic='0',pendingAtomic=REQ['amount'],unresolvedAtomic='0',providerNonces={},reservations={'wire':dict(key='wire',quoteId='wire',amount=REQ['amount'],url=REQ['resource'],payTo=REQ['payTo'],signatureState='signed',authorizationId=authorization_id(payload),reservedAt=NOW,expiresAt=NOW+60000,status='uncertain',tofu='settlement')}))
    client, diagnostics = Hooks(), []
    guard(client, {}, store=store, require_observed_url=False, now=lambda: NOW, on_diagnostic=diagnostics.append)
    client.response(SimpleNamespace(payment_payload=payload,requirements=REQ,payment_required=None,
                    settle_response=decoded if isinstance(decoded,dict) else None,error=None))
    return dict(decision=decision, diagnostics=diagnostics, state=store.get())

def sequence_case(value, store=None, restart=None):
    store = MemoryStore() if store is None else store
    clock, trace = NOW, []
    cap = int(value.get('dailyCapAtomic', '4000000'))
    cap_usd = f'{cap//1000000}.{cap%1000000:06}'
    with store.transaction() as state:
        state.setdefault('reservations', {})
    for event in value['events']:
        op, key = event['op'], str(event['slot'])
        decision = dict(decision='allow',reasons=[])
        try:
            if op == 'reserve':
                reconcile_reservations(store, clock)
                before = store.get()
                fresh = key not in before.get('reservations', {})
                cost = event.get('amount', value['amount'])
                exceeds = total(before) + int(cost) > cap
                decision = store.reserve(key,cost,60000,now=clock,
                    reservation=dict(quoteId=key,url=REQ['resource'],payTo=REQ['payTo'],tofu='settlement',signatureState='unsigned',releaseUnresolvedAfterExpiry=False if event.get('safe') else value['unsafeExpiry']),
                    check=lambda s:evaluate({'maxDailyUsd':cap_usd},s,{**REQ,'amount':cost},{}))
                if fresh:
                    assert decision['decision'] == ('block' if exceeds else 'allow'), 'G6 daily cap oracle (equality must pass)'
                    if exceeds:
                        assert 'max_daily' in decision['reasons'], 'G6 overflow must report max_daily'
                        assert store.get() == before, 'G6 rejected reservation must leave balances and holds unchanged'
            elif op == 'sign':
                with store.transaction() as state:
                    r=state.get('reservations',{}).get(key)
                    if r and r['status'] in ('reserved','uncertain','unresolved'):
                        r.update(signatureState='signed',authorizationId='auth:'+key)
            elif op == 'success': record_settlement(store,key,dict(final=True,success=True),clock)
            elif op == 'cancel_ok': record_settlement(store,key,dict(final=True,success=False),clock)
            elif op in ('failure','missing','cancel_fail'):
                record_payment_failure(store,key,dict(phase='cancel' if op=='cancel_fail' else 'settle',code=op),clock)
            elif op in ('debited','not_debited','repeat'):
                outcome=store.get().get('reservations',{}).get(key,{}).get('resolution',{}).get('outcome','debited') if op=='repeat' else op
                resolve_reservation(store,key,outcome,dict(source='operator',note='generated final evidence'),clock)
                if op == 'repeat':
                    first = store.get()
                    resolve_reservation(store,key,outcome,dict(source='operator',note='generated final evidence'),clock)
                    assert store.get() == first, 'I5: applying the same resolution twice changes nothing'
            elif op == 'restart': store=restart(store) if restart else MemoryStore(store.get())
            elif op in ('midnight','expire'):
                clock += 86400000 if op=='midnight' else 120000
                reconcile_reservations(store,clock)
        except ValueError as error:
            if str(error) not in ('unknown reservation','conflicting resolution','cancel requires authorization identity'):
                raise
            decision=dict(decision='block',reasons=[str(error)])
        state=store.get()
        state.setdefault('providerNonces',{})
        trace.append(dict(decision=decision,diagnostics=[],state=state))
    return trace

def run_case(group, value):
    if group=='G6': return sequence_case(value)
    if group=='G4': return wire_case(value)
    policy, req, pr, binding, observed = {}, deepcopy(REQ), {}, 'path', None
    if group=='G1': req['amount']=value
    if group=='G2': req, pr=value['requirements'], {'accepts':value['accepts']}
    if group=='G3': req['resource'],observed=value,REQ['resource']
    if group=='G5': policy,binding=value['policy'],value['binding']
    return dict(decision=evaluate(policy,{},req,pr,observed,NOW//1000,url_binding=binding),diagnostics=[],state={})
