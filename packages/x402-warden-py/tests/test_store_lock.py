"""Deterministic Windows delete-pending lock contention regressions."""
import errno
from pathlib import Path
import sys

import pytest
import x402_warden.store as store_module
from x402_warden import FileStore


@pytest.mark.parametrize("code", [errno.EACCES, errno.EPERM])
@pytest.mark.parametrize("persistent", [False, True])
def test_windows_lock_access_denied(tmp_path, monkeypatch, code, persistent):
    path = tmp_path / "ledger.json"
    path.write_text('{"spentAtomic":"7"}', encoding="utf-8")
    lock = Path(str(path) + ".lock")
    store = FileStore(path, lock_timeout_ms=25)
    original_mkdir = Path.mkdir
    attempts = 0
    clock = 0
    sleeps = []

    def mkdir(target, *args, **kwargs):
        nonlocal attempts, clock
        if target == lock:
            attempts += 1
            clock += 0.01
            if persistent or attempts <= 2:
                raise PermissionError(code, "injected delete-pending handle", str(target))
        return original_mkdir(target, *args, **kwargs)

    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(Path, "mkdir", mkdir)
    monkeypatch.setattr(store_module.time, "monotonic", lambda: clock)
    monkeypatch.setattr(store_module.time, "sleep", sleeps.append)
    entered = False
    if persistent:
        # An inaccessible existing lock must never be removed or stolen.
        original_mkdir(lock)
        marker = lock / "owner"
        marker.write_text("original owner", encoding="utf-8")
        with pytest.raises(TimeoutError, match="store lock timeout"):
            with store.transaction():
                entered = True
        assert not entered
        assert marker.read_text(encoding="utf-8") == "original owner"
        assert path.read_text(encoding="utf-8") == '{"spentAtomic":"7"}'
    else:
        with store.transaction() as state:
            entered = True
            state["spentAtomic"] = "8"
        assert entered
        assert '"spentAtomic":"8"' in path.read_text(encoding="utf-8")
        assert not lock.exists()
    assert attempts == 3
    assert sleeps == [0.01, 0.01]


@pytest.mark.parametrize("platform,code", [("linux", errno.EACCES), ("linux", errno.EPERM), ("win32", errno.EIO)])
def test_lock_other_errors_propagate(tmp_path, monkeypatch, platform, code):
    store = FileStore(tmp_path / "ledger.json")
    failure = OSError(code, "injected permanent failure")
    attempts = 0

    def mkdir(*args, **kwargs):
        nonlocal attempts
        attempts += 1
        raise failure

    monkeypatch.setattr(sys, "platform", platform)
    monkeypatch.setattr(Path, "mkdir", mkdir)
    with pytest.raises(OSError) as caught:
        store.get()
    assert caught.value is failure
    assert attempts == 1
