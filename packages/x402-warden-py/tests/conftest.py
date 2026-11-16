"""Tests use trusted repository source; fixtures are parsed as data only."""
import os
from pathlib import Path
import sys

# Python 3.15 gives mode=0700 directories ACLs inaccessible to the managed
# Windows sandbox. Use inherited ACLs for pytest temporary directories here.
if os.name == "nt" and sys.version_info >= (3, 15):
    original_mkdir = os.mkdir

    def inherited_mkdir(path, mode=0o777, **kwargs):
        return original_mkdir(path, 0o777 if mode == 0o700 else mode, **kwargs)

    os.mkdir = inherited_mkdir

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

import ipaddress
import socket
import pytest


def pytest_configure(config):
    # pytest creates basetemp itself, but requires its parent to exist. This
    # applies to every invocation, including coverage and properties on CI.
    if config.option.basetemp is not None:
        Path(config.option.basetemp).resolve().parent.mkdir(parents=True, exist_ok=True)


@pytest.fixture(autouse=True)
def loopback_only(monkeypatch):
    connect = socket.socket.connect

    def local_connect(sock, endpoint):
        assert ipaddress.ip_address(endpoint[0]).is_loopback, f"non-loopback network forbidden: {endpoint}"
        return connect(sock, endpoint)

    monkeypatch.setattr(socket.socket, "connect", local_connect)
