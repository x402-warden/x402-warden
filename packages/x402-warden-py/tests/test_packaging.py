"""Distribution tests: the SDK is optional until guard registration."""
import importlib.util
import subprocess
import sys
from pathlib import Path


def test_pure_policy_import_without_sdk():
    source = str(Path(__file__).resolve().parents[1] / "src")
    script = """
import importlib.abc
import sys

class BlockSdk(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, path=None, target=None):
        if fullname == "x402" or fullname.startswith("x402."):
            raise ModuleNotFoundError("SDK deliberately unavailable", name=fullname)

sys.meta_path.insert(0, BlockSdk())
sys.path.insert(0, SOURCE)
from x402_warden import evaluate
from x402_warden.policy import normalize_url
assert callable(evaluate)
assert normalize_url("https://merchant.example/item") == "https://merchant.example/item"
assert not any(name == "x402" or name.startswith("x402.") for name in sys.modules)
"""
    subprocess.run(
        [sys.executable, "-I", "-c", script.replace("SOURCE", repr(source))],
        check=True, capture_output=True, text=True, timeout=30,
    )


def test_sdk_guard_registers():
    assert importlib.util.find_spec("x402") is not None, "Install .[test] for the SDK integration test"
    from x402 import x402ClientSync
    from x402_warden import guard

    client = x402ClientSync()
    assert guard(client, {}) is client
    assert client._x402_warden_guarded
    assert client._before_payment_creation_hooks
