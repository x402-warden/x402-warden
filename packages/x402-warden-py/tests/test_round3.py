"""Regressions for IDNA identity and clock sampling under file contention."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timezone
import json
from pathlib import Path
import shutil
import subprocess
import threading
import time

import pytest
from x402 import x402Client, x402ClientSync

from x402_warden import FileStore, MemoryStore, evaluate, guard, reconcile_reservations
from x402_warden.policy import origin
from x402_warden.store import reconcile
from test_sdk import MockSignerScheme, NETWORK, PAYEE, challenge, invoke, sdk


ORIGINS = [
    ("https://faß.de/item", "https://xn--fa-hia.de"),
    ("https://fass.de/item", "https://fass.de"),
    ("https://ß.de/", "https://xn--zca.de"),
    ("https://ς.de/", "https://xn--3xa.de"),
    ("https://σ.de/", "https://xn--4xa.de"),
    ("https://ΟΣ.gr/", "https://xn--0xai.gr"),
    ("https://ẞ.de/", "https://xn--zca.de"),
    ("HTTPS://FAẞ.DE/", "https://xn--fa-hia.de"),
    ("https://XN--FA-HIA.DE/", "https://xn--fa-hia.de"),
    ("https://faß.de./", "https://xn--fa-hia.de."),
    ("https://FAẞ.DE.:443/item", "https://xn--fa-hia.de."),
    ("https://faß.de:443/item", "https://xn--fa-hia.de"),
    ("http://faß.de:80/item", "http://xn--fa-hia.de"),
    ("https://faß.de:8443/item", "https://xn--fa-hia.de:8443"),
    ("http://faß.de:443/item", "http://xn--fa-hia.de:443"),
    ("https://نامه\u200cای.ir/", "https://xn--mgba3gch31f060k.ir"),
    ("https://क्\u200dष.in/", "https://xn--11b2ezcw70k.in"),
    ("https://a\u200db.de/", None),
    ("https://a\u200cb.de/", None),
    ("https://[0:0:0:0:0:0:0:1]:443/", "https://[::1]"),
]


def normalized_origin(url):
    try:
        return origin(url)
    except ValueError:
        return None


@pytest.mark.parametrize("url,expected", ORIGINS)
def test_uts46_nontransitional_origins(url, expected):
    assert normalized_origin(url) == expected


def test_unicode_origin_mismatch_blocks_before_signing(sdk):
    client, signer, store = sdk
    guard(client, {}, store=store, request_url="https://fass.de/item", require_observed_url=False)
    with pytest.raises(Exception, match="resource_origin_mismatch"):
        invoke(client, "create_payment_payload", challenge(url="https://faß.de/item"))
    assert signer.signed == 0
    assert store.get().get("pendingAtomic", "0") == "0"


@pytest.mark.parametrize("pin_source", ["policy", "ledger"])
def test_unicode_payee_pin_blocks_before_signing(sdk, pin_source):
    client, signer, store = sdk
    pins = {"payToPins": {"https://xn--fa-hia.de": "0x" + "22" * 20}}
    if pin_source == "ledger":
        store.set(pins)
    guard(client, pins if pin_source == "policy" else {}, store=store, require_observed_url=False)
    with pytest.raises(Exception, match="payto_drift"):
        invoke(client, "create_payment_payload", challenge(url="https://faß.de/item"))
    assert signer.signed == 0
    assert store.get().get("pendingAtomic", "0") == "0"


@pytest.mark.parametrize("joiner", ["\u200d", "\u200c"])
def test_invalid_idna_joiners_fail_closed_with_reason(joiner):
    pr = challenge(url=f"https://a{joiner}b.de/item")
    assert evaluate({}, {}, pr.accepts[0], pr) == {
        "decision": "block", "reasons": ["check_error"]}


def test_unsupported_unicode_host_fails_closed_with_reason():
    pr = challenge(url="https://☃.example/item")
    assert evaluate({}, {}, pr.accepts[0], pr) == {
        "decision": "block", "reasons": ["check_error"]}


def test_idna_origins_match_typescript_source(tmp_path):
    repo = Path(__file__).resolve().parents[3]
    ts_package = repo / "packages" / "x402-warden"
    compiler = ts_package / "node_modules" / "typescript" / "lib" / "typescript.js"
    node = shutil.which("node")
    if not node or not compiler.is_file():
        pytest.skip("TypeScript parity requires Node and the sibling package's TypeScript compiler")
    # Transpile the current sources in memory. The only script written is in
    # pytest's temp directory; the concurrent TypeScript lane remains read-only.
    script = tmp_path / "origin-parity.cjs"
    script.write_text(r'''
const { readFileSync } = require('node:fs');
const { dirname, resolve } = require('node:path');
const { createRequire } = require('node:module');
const ts = require(process.argv[2]);
function loadTs(filename, exposeResource = false) {
  let source = readFileSync(filename, 'utf8');
  if (exposeResource) source += '\nexport { resource as normalizeResourceForTest };\n';
  const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022
  }}).outputText;
  const localRequire = createRequire(filename);
  const requireSource = name => name.startsWith('.') && name.endsWith('.js')
    ? loadTs(resolve(dirname(filename), name.slice(0, -3) + '.ts')) : localRequire(name);
  const module = { exports: {} };
  new Function('require', 'module', 'exports', compiled)(requireSource, module, module.exports);
  return module.exports;
}
const { normalizeResourceForTest } = loadTs(process.argv[3], true);
const urls = JSON.parse(readFileSync(0, 'utf8'));
const origins = urls.map(url => {
  try { return new URL(normalizeResourceForTest({ resource: url })).origin; }
  catch { return null; }
});
process.stdout.write(JSON.stringify(origins));
''', encoding="utf-8")
    result = subprocess.run(
        [node, str(script), str(compiler), str(ts_package / "src" / "index.ts")],
        input=json.dumps([url for url, _ in ORIGINS]), text=True, encoding="utf-8",
        capture_output=True, check=True, timeout=30)
    ts_origins = json.loads(result.stdout)
    assert ts_origins == [expected for _, expected in ORIGINS]
    assert [normalized_origin(url) for url, _ in ORIGINS] == ts_origins


MIDNIGHT = int(datetime(2026, 11, 12, tzinfo=timezone.utc).timestamp() * 1000)


@pytest.mark.parametrize("client_type", [x402ClientSync, x402Client], ids=["sync", "async"])
def test_file_lock_wait_crossing_midnight_preserves_new_day_spend(tmp_path, monkeypatch, client_type):
    path = tmp_path / "ledger.json"
    clock = [MIDNIGHT - 1]
    reserve_entered, writer_locked, waiter_blocked = (threading.Event() for _ in range(3))
    clock_samples = []
    sleep = time.sleep

    def lock_wait(seconds):
        # FileStore sleeps only after mkdir finds an already-held file lock.
        waiter_blocked.set()
        sleep(seconds)

    monkeypatch.setattr("x402_warden.store.time.sleep", lock_wait)

    class WaitingStore(FileStore):
        reserving = False
        locked = False

        def reserve(self, *args, **kwargs):
            reserve_entered.set()
            assert writer_locked.wait(timeout=5)
            self.reserving = True
            try:
                return super().reserve(*args, **kwargs)
            finally:
                self.reserving = False

        @contextmanager
        def _file_lock(self):
            with super()._file_lock():
                self.locked = True
                try:
                    yield
                finally:
                    self.locked = False

    class WriterStore(FileStore):
        @contextmanager
        def _file_lock(self):
            with super()._file_lock():
                writer_locked.set()
                assert waiter_blocked.wait(timeout=5)
                clock[0] = MIDNIGHT + 1
                yield

    # Another store instance records new-day spend while the guard waits for
    # its reserve transaction, spanning UTC midnight.
    waiting = WaitingStore(path)

    def now():
        if waiting.reserving:
            clock_samples.append((waiting.locked, clock[0]))
        return clock[0]

    signer = MockSignerScheme()
    client = guard(client_type().register(NETWORK, signer), {"maxDailyUsd": "0.1"},
                   store=waiting, now=now, require_observed_url=False)
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(invoke, client, "create_payment_payload", challenge())
        assert reserve_entered.wait(timeout=5)
        with WriterStore(path).transaction() as state:
            reconcile(state, clock[0])
            state["spentAtomic"] = "100000"
        with pytest.raises(Exception, match="max_daily"):
            pending.result(timeout=5)
    assert clock_samples and all(locked and sampled >= MIDNIGHT for locked, sampled in clock_samples)
    assert signer.signed == 0
    state = waiting.get()
    assert state["day"] == "2026-11-12"
    assert state["spentAtomic"] == "100000"
    assert state["pendingAtomic"] == "0"
    assert state.get("reservations", {}) == {}


@pytest.mark.parametrize("store_type", [MemoryStore, FileStore])
def test_stale_clock_cannot_roll_ledger_day_or_spend_backward(tmp_path, store_type):
    store = FileStore(tmp_path / "ledger.json") if store_type is FileStore else MemoryStore()
    store.set({"day": "2026-11-12", "spentAtomic": "100000", "pendingAtomic": "0"})
    before = store.get()
    with pytest.raises(ValueError, match="backward ledger day"):
        reconcile_reservations(store, MIDNIGHT - 1)
    assert store.get() == before
    assert store.get()["day"] == "2026-11-12"
    assert store.get()["spentAtomic"] == "100000"
    reconcile_reservations(store, MIDNIGHT + 1)
    assert store.get()["spentAtomic"] == "100000"
    reconcile_reservations(store, MIDNIGHT + 86_400_000)
    assert store.get()["day"] == "2026-11-13"
    assert store.get()["spentAtomic"] == "0"


@pytest.mark.parametrize("store_type", [MemoryStore, FileStore])
def test_reserve_samples_injected_clock_inside_transaction(tmp_path, store_type):
    class Store(store_type):
        locked = False

        @contextmanager
        def transaction(self):
            with super().transaction() as state:
                self.locked = True
                try:
                    yield state
                finally:
                    self.locked = False

    store = Store(tmp_path / "ledger.json") if store_type is FileStore else Store()
    samples = []

    def now():
        samples.append(store.locked)
        return MIDNIGHT + 1

    assert store.reserve("key", "100000", 60000,
                         reservation={"quoteId": "quote:test", "url": "https://merchant.example/item", "payTo": PAYEE},
                         check=lambda state: {"decision": "allow", "reasons": []}, now=now)["decision"] == "allow"
    assert samples == [True]
    assert store.get()["reservations"]["key"]["expiresAt"] == MIDNIGHT + 60_001
