"""Real official HTTP adapters against a loopback-only mock server."""
import asyncio
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import threading
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
import requests
from x402 import x402Client, x402ClientSync
from x402.http.clients.httpx import x402AsyncTransport
from x402.http.clients.requests import x402HTTPAdapter
from x402.http.x402_http_client import x402HTTPClient, x402HTTPClientSync
from x402.http.utils import encode_payment_required_header, encode_payment_response_header
from x402.schemas import SettleResponse
from eth_hash.auto import keccak
from eth_keys import keys

from x402_warden import MemoryStore, capture_request_url, guard
from private_provider import SignedAuditProvider
from x402_warden.spec import result_payload
from test_sdk import MockSignerScheme, NETWORK, challenge, statuses


@contextmanager
def server(callback):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            status, headers, body = callback(self)
            body = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Content-Type", "application/json")
            for key, value in headers.items():
                self.send_header(key, value)
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    instance = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=instance.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{instance.server_port}"
    finally:
        instance.shutdown()
        instance.server_close()
        thread.join(timeout=3)


def send(client, url, observed):
    if isinstance(client, x402ClientSync):
        http = x402HTTPClientSync(client)
        capture_request_url(http, observed)
        with requests.Session() as session:
            session.trust_env = False
            session.mount("http://", x402HTTPAdapter(http))
            return session.get(url, timeout=3)

    async def request():
        http = x402HTTPClient(client)
        capture_request_url(http, observed)
        transport = x402AsyncTransport(http, transport=httpx.AsyncHTTPTransport(trust_env=False))
        async with httpx.AsyncClient(transport=transport, trust_env=False, timeout=3) as session:
            return await session.get(url)

    return asyncio.run(request())


@pytest.mark.parametrize("cls", [x402ClientSync, x402Client], ids=["requests", "httpx"])
@pytest.mark.parametrize("scenario", ["allow", "block", "failure", "missing-receipt", "inflation", "origin-mismatch"])
def test_official_http_adapters(cls, scenario):
    from x402_warden import ObservedUrls
    seen = {"paid": 0, "requests": 0}

    def merchant(request):
        seen["requests"] += 1
        if request.headers.get("PAYMENT-SIGNATURE"):
            seen["paid"] += 1
            if scenario == "missing-receipt":
                return 200, {}, {"mock": True}
            success = scenario != "failure"
            receipt = SettleResponse(success=success, transaction="mock" if success else "", network=NETWORK)
            return 200 if success else 502, {"PAYMENT-RESPONSE": encode_payment_response_header(receipt)}, {"mock": True}
        url = "http://127.0.0.1:" + str(request.server.server_port) + "/paid"
        resource = "https://unrelated.example/paid" if scenario == "origin-mismatch" else url
        cost = "100000" if scenario == "inflation" else "10000"
        return 402, {"PAYMENT-REQUIRED": encode_payment_required_header(challenge(cost, resource))}, {}

    with server(merchant) as base:
        signer, store, observed = MockSignerScheme(), MemoryStore(), ObservedUrls()
        client = cls().register(NETWORK, signer)
        policy = {"maxPerCallUsd": "0"} if scenario == "block" else {"expectedPriceUsd": {base: "0.01"}}
        guard(client, policy, store=store, observed_urls=observed, require_observed_url=True)
        if scenario in ("block", "inflation", "origin-mismatch"):
            reason = {"block": "max_per_call", "inflation": "expected_price_exceeded", "origin-mismatch": "resource_origin_mismatch"}[scenario]
            with pytest.raises(Exception, match=reason):
                send(client, base + "/paid", observed)
            assert signer.signed == seen["paid"] == 0
        else:
            result = send(client, base + "/paid", observed)
            assert result.status_code == (502 if scenario == "failure" else 200)
            assert signer.signed == seen["paid"] == 1
            assert statuses(store) == (["spent"] if scenario == "allow" else ["uncertain"])
            assert store.get()["pendingAtomic"] == ("0" if scenario == "allow" else "10000")


@pytest.mark.parametrize("tamper", [None, "signature", "url", "nonce", "expiry"])
def test_signed_preflight_provider_loopback(tamper):
    # The private provider validates against the pre-request challenge time.
    # Share a fixed clock so HTTP work cannot cross an epoch-second boundary.
    clock_ms = 1_800_000_000_999
    private_key = keys.PrivateKey(bytes.fromhex("01" * 32))
    signer = private_key.public_key.to_address()
    seen = {}

    def audit(request):
        query = parse_qs(urlsplit(request.path).query)
        seen.update(query)
        now = clock_ms // 1000
        result = {"verdict": "allow", "url": query["url"][0], "terms_digests": query["terms_digest"], "issuedAt": now, "expiresAt": now + 60, "nonce": query["nonce"][0]}
        if tamper == "url":
            result["url"] = "https://other.example/"
        if tamper == "nonce":
            result["nonce"] = "replayed"
        if tamper == "expiry":
            result["issuedAt"], result["expiresAt"] = now - 120, now - 60
        message = result_payload(result).encode()
        digest = keccak(b"\x19Ethereum Signed Message:\n" + str(len(message)).encode() + message)
        result["signature"] = "0x" + private_key.sign_msg_hash(digest).to_bytes().hex()
        if tamper == "signature":
            result["signature"] = "0x" + "00" * 65
        return 200, {}, result

    with server(audit) as base:
        mock, store = MockSignerScheme(), MemoryStore()
        client = guard(x402ClientSync().register(NETWORK, mock), {}, provider=SignedAuditProvider(base, [signer]), store=store, on_provider_error="allow", require_observed_url=False, now=lambda: clock_ms)
        if tamper:
            with pytest.raises(Exception, match="provider_"):
                client.create_payment_payload(challenge())
            assert mock.signed == 0
        else:
            client.create_payment_payload(challenge())
            assert mock.signed == 1
            assert len(store.get()["providerNonces"]) == 1
        assert seen["terms_digest"][0].startswith("v2:")
