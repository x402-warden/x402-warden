"""Child-only fault target; the parent kills this process at a flushed handshake."""
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'src'))
from x402 import x402ClientSync
from x402_warden import FileStore,guard,resolve_reservation
from test_sdk import MockSignerScheme,NETWORK,challenge

path,target=sys.argv[1:]
def stop():
    print('FAULT:'+target,flush=True)
    sys.stdin.read(1)  # Parent kills us; no sleeps, no finally cleanup.
    raise RuntimeError('parent did not kill child')
def boundary(event,state):
    r=next(iter(state.get('reservations',{}).values()),None)
    if not r:
        return
    phase='resolve' if r['status']=='spent' else 'bind' if r.get('authorizationId') else 'sign' if r.get('signatureState')=='possible' else 'reserve'
    if target==phase+'.'+event:
        stop()
class Signer(MockSignerScheme):
    def create_payment_payload(self,requirements):
        result=super().create_payment_payload(requirements)
        if target=='sign.produced':
            stop()
        return result
store=FileStore(path,lock_timeout_ms=0,on_persistence_boundary=boundary)
client=guard(x402ClientSync().register(NETWORK,Signer()),{'maxDailyUsd':'0.1'},store=store,now=lambda:1794484800000,require_observed_url=False)
client.create_payment_payload(challenge())
key=next(iter(store.get()['reservations']))
resolve_reservation(store,key,'debited',dict(source='operator',note='final evidence'),1794484800000)
raise RuntimeError('fault target was not reached')
