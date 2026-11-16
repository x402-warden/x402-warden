import subprocess
import sys
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import pytest
from x402_warden import FileStore,reconcile_reservations,resolve_reservation,evaluate
from test_sdk import NETWORK,ASSET

TARGETS=['reserve.temp_synced','reserve.renamed','sign.temp_synced','sign.renamed',
    'sign.produced','bind.temp_synced','bind.renamed','resolve.temp_synced',
    'resolve.renamed','resolve.directory_synced']

@pytest.mark.parametrize('target',TARGETS)
def test_process_kill_at_boundary(tmp_path,target):
    path=tmp_path/'ledger.json'
    worker=Path(__file__).with_name('crash_worker.py')
    child=subprocess.Popen([sys.executable,str(worker),str(path),target],
        stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
    try:
        # Thread only bounds the handshake read; ledger writer is a separate OS process.
        with ThreadPoolExecutor(1) as pool:
            ready=pool.submit(child.stdout.readline)
            try:
                assert ready.result(timeout=15).strip()=='FAULT:'+target
            finally:
                child.kill()  # TerminateProcess on Windows, SIGKILL on POSIX.
                child.wait(timeout=10)
        assert child.returncode != 0
    finally:
        if child.poll() is None:
            child.kill()
            child.wait(timeout=10)
        for handle in (child.stdin,child.stdout,child.stderr):
            handle.close()
    store=FileStore(path,lock_timeout_ms=0)
    if target!='sign.produced':
        with pytest.raises(TimeoutError,match='lock timeout'):
            store.get()
        # Explicit operator recovery after reaping the child; never steal locks by age.
        lock=Path(str(path)+'.lock').resolve()
        assert lock.parent==tmp_path.resolve()
        lock.rmdir()
    before=store.get()
    r=next(iter(before.get('reservations',{}).values()),None)
    if target=='reserve.temp_synced':
        assert r is None  # No committed reservation and signer never invoked.
        return
    assert r and r['amount']=='100000'
    reconcile_reservations(store,1794492000000)
    state=store.get()
    unsigned=target in ('reserve.renamed','sign.temp_synced')
    occupied=sum(int(state.get(k,'0')) for k in ('pendingAtomic','unresolvedAtomic','spentAtomic'))
    assert occupied==(0 if unsigned else 100000)
    decision=store.reserve('replacement','1',60000,now=1794492000000,
        reservation=dict(quoteId='q',url=r['url'],payTo=r['payTo']),
        check=lambda s:evaluate({'maxDailyUsd':'0.1'},s,dict(scheme='exact',network=NETWORK,asset=ASSET,payTo=r['payTo'],amount='1',maxTimeoutSeconds=60,resource=r['url']),{}))
    assert decision['decision']==('allow' if unsigned else 'block')
    if not unsigned:
        for _ in range(2):
            resolve_reservation(store,r['key'],'debited',dict(source='operator',note='recovered final evidence'),1794492000000)
        assert store.get()['spentAtomic']=='100000'
