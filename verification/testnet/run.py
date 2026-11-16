#!/usr/bin/env python3
"""Official x402 buyer -> local seller -> testnet (or strictly local mocks).

No dotenv or wallet files. Do not retry an ambiguous settlement.
"""
import sys

sys.dont_write_bytecode = True

import asyncio
import base64
from contextlib import ExitStack, contextmanager
from datetime import datetime, timezone
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.metadata
import json
import logging
import os
from pathlib import Path
import platform
import re
import secrets
import subprocess
import threading
import time
import tomllib
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
# Avoid importing the unrelated root x402.py, including with PYTHONPATH=.
sys.path[:] = [p for p in sys.path if p and Path(p).resolve() != ROOT]
sys.path.insert(0, str(ROOT / "packages/x402-warden-py/src"))
logging.disable(logging.CRITICAL)  # Never let dependency logs expose request/signing data.

NETWORK = "eip155:84532"
ASSET = "0x036CbD53842c5426634e7929541eC2318f3dCF7e"
COST = "10000"
TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
FACILITATOR = "https://x402.org/facilitator"
HASH = re.compile(r"0x[0-9a-fA-F]{64}\Z")
ADDRESS = re.compile(r"0x[0-9a-fA-F]{40}\Z")


def check(condition, code):
    if not condition:
        raise RuntimeError(code)


def settings(env, dry):
    check(env.get("X402_TESTNET_NETWORK", NETWORK) == NETWORK, "network_must_be_Base_Sepolia")
    facilitator = env.get("X402_TESTNET_FACILITATOR_URL") or FACILITATOR
    # Only the official SDK's public testnet endpoint is approved. No redirects.
    check(facilitator == FACILITATOR, "facilitator_must_be_public_testnet_endpoint")
    rpc = env.get("X402_TESTNET_RPC_URL") or "https://sepolia.base.org"
    try:
        url = urlsplit(rpc)
        valid = (url.scheme == "https" and url.hostname and not url.username and not url.password
                 and not url.query and not url.fragment and "sepolia" in (url.hostname + url.path).lower()
                 and "mainnet" not in rpc.lower())
    except Exception:
        valid = False
    check(valid, "rpc_must_be_Sepolia_https")
    if not dry:
        check(env.get("X402_TESTNET_PRIVATE_KEY"), "missing_X402_TESTNET_PRIVATE_KEY")
    pay_to = "0x2222222222222222222222222222222222222222" if dry else env.get("X402_TESTNET_PAY_TO", "")
    check(ADDRESS.fullmatch(pay_to) and pay_to.lower() != "0x" + "0" * 40, "missing_or_invalid_X402_TESTNET_PAY_TO")
    return {"facilitator": facilitator, "rpc": rpc, "payTo": pay_to}


def topic(address):
    return "0x" + address[2:].lower().rjust(64, "0")


def validate_receipt(receipt, tx, pay_to, payer):
    check(receipt and receipt.get("transactionHash", "").lower() == tx.lower(), "receipt_transaction_mismatch")
    check(receipt.get("status") == "0x1" and receipt.get("blockNumber") and receipt.get("blockHash"), "receipt_not_successful")
    transfers = []
    for log in receipt.get("logs", []):
        topics = [t.lower() for t in log.get("topics", [])]
        if (not log.get("removed") and log.get("address", "").lower() == ASSET.lower()
                and topics == [TRANSFER, topic(payer), topic(pay_to)]):
            transfers.append(log)
    check(len(transfers) == 1 and HASH.fullmatch(transfers[0].get("data", ""))
          and int(transfers[0]["data"], 16) == int(COST), "receipt_missing_expected_USDC_transfer")
    return {"transaction": tx, "payTo": pay_to, "asset": ASSET, "amountAtomic": COST, "transferVerified": True}


def encode(value):
    return base64.b64encode(json.dumps(value).encode()).decode()


def decode(value):
    return json.loads(base64.b64decode(value))


@contextmanager
def local_server(callback):
    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            super().setup()
            self.connection.settimeout(25)

        def handle_request(self):
            try:
                size = int(self.headers.get("Content-Length", "0"))
                check(0 <= size <= 65536, "body_too_large")
                body = json.loads(self.rfile.read(size)) if size else None
                status, headers, data = callback(self, body)
            except Exception:
                status, headers, data = 500, {}, {"error": "local_handler_failed"}
            payload = json.dumps(data).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            for key, value in headers.items():
                self.send_header(key, value)
            self.end_headers()
            try:
                self.wfile.write(payload)
            except OSError:
                pass

        do_GET = handle_request
        do_POST = handle_request

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.daemon_threads = True
    # Base class handle_error prints tracebacks; keep all server diagnostics static.
    server.handle_error = lambda *args: None
    thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=3)


class MockExactScheme:
    """Dry-run only: inert signer in official x402 core and HTTP transport.

    Optional Python EVM dependencies are absent locally. No substitute crypto is
    passed off as the official exact-EVM implementation.
    """
    scheme = "exact"

    def __init__(self, counters, signed, payer):
        self.counters, self.signed, self.payer = counters, signed, payer

    def find_default_asset(self, asset, network):
        if network == NETWORK and asset.lower() == ASSET.lower():
            return {"symbol": "USDC", "decimals": 6, "address": ASSET}

    def create_payment_payload(self, requirements):
        check(str(requirements.network) == NETWORK and requirements.asset.lower() == ASSET.lower(), "mock_signing_domain_refused")
        self.counters["signatures"] += 1
        authorization = {"from": self.payer, "to": requirements.pay_to, "value": requirements.amount,
                         "validAfter": "0", "validBefore": str(int(time.time()) + 120), "nonce": "0x" + secrets.token_hex(32)}
        payload = {"authorization": authorization, "signature": "0x" + secrets.token_hex(65)}
        self.signed[payload["signature"]] = payload
        return payload


def main(args=None):
    args = sys.argv[1:] if args is None else args
    check(all(a == "--dry-run" for a in args), "usage_python_run.py_[--dry-run]")
    dry = "--dry-run" in args
    secret = os.environ.get("X402_TESTNET_PRIVATE_KEY", "")

    def leaks(text):
        return secret and any(s and s.lower() in text.lower() for s in [secret, secret.removeprefix("0x")])

    def emit(text):
        check(not leaks(text), "secret_output_refused")
        print(text, flush=True)

    cfg = settings(os.environ, dry)

    def expire():
        os.write(2, b"FAIL run_deadline_exceeded\n")
        os._exit(1)

    deadline = threading.Timer(240, expire)
    deadline.daemon = True
    deadline.start()
    try:
        # All optional imports follow local safety checks. No dependency makes RPC
        # requests simply by constructing this EIP-3009 client.
        import httpx
        from x402 import x402Client
        from x402.http.clients.httpx import x402AsyncTransport
        from x402.http.x402_http_client import x402HTTPClient
        from x402_warden import guard, MemoryStore, ObservedUrls, capture_request_url

        sdk_version = importlib.metadata.version("x402")
        check(sdk_version == "2.27.0", "SDK_version_mismatch_expected_2.27.0")
        counts = {"signatures": 0, "paidRequests": 0, "verifies": 0, "settles": 0}
        settlement_tx = None
        signed, chain = {}, {}
        mock_tx = "0x" + secrets.token_hex(32)
        if dry:
            payer = "0x3333333333333333333333333333333333333333"
            scheme = MockExactScheme(counts, signed, payer)
        else:
            try:
                from eth_account import Account
                from x402.mechanisms.evm.exact.client import ExactEvmScheme
                from x402.mechanisms.evm.signers import EthAccountSigner
            except ImportError:
                raise RuntimeError("missing_Python_EVM_dependencies_x402_evm") from None
            try:
                account = Account.from_key(secret)
            except Exception:
                raise RuntimeError("invalid_X402_TESTNET_PRIVATE_KEY") from None
            payer = account.address
            delegate = EthAccountSigner(account)

            class CountingSigner:
                address = payer

                def sign_typed_data(self, domain, types, primary_type, message):
                    check(domain.chain_id == 84532 and domain.verifying_contract.lower() == ASSET.lower(), "signing_domain_refused")
                    counts["signatures"] += 1
                    return delegate.sign_typed_data(domain, types, primary_type, message)

            scheme = ExactEvmScheme(CountingSigner())
            check(payer.lower() != cfg["payTo"].lower(), "seller_payTo_must_differ_from_buyer")

        with ExitStack() as stack:
            external = stack.enter_context(httpx.Client(trust_env=False, follow_redirects=False, timeout=20))
            allowed_origins = set()

            def request(url, value=None):
                parts = urlsplit(url)
                check(not dry or f"{parts.scheme}://{parts.netloc}" in allowed_origins, "dry_run_nonlocal_request_refused")
                method = "GET" if value is None else "POST"
                # Never follow redirects or use environment proxies, including mocks.
                with external.stream(method, url, json=value) as response:
                    check(response.status_code == 200, "endpoint_HTTP_failure")
                    data = bytearray()
                    for part in response.iter_bytes():
                        data.extend(part)
                        check(len(data) <= 1048576, "endpoint_body_too_large")
                    return json.loads(data)

            facilitator, rpc = cfg["facilitator"], cfg["rpc"]
            if dry:
                def mock(req, b):
                    if req.path == "/supported":
                        return 200, {}, {"kinds": [{"x402Version": 2, "scheme": "exact", "network": NETWORK}], "extensions": [], "signers": {}}
                    if req.path == "/rpc":
                        check(b["method"] in ("eth_chainId", "eth_getTransactionReceipt"), "mock_RPC_method_refused")
                        result = "0x14a34" if b["method"] == "eth_chainId" else chain.get(b["params"][0])
                        return 200, {}, {"jsonrpc": "2.0", "id": b["id"], "result": result}
                    check(req.path in ("/verify", "/settle"), "mock_route_refused")
                    p, r = b["paymentPayload"], b["paymentRequirements"]
                    check(b["x402Version"] == 2 and r["network"] == NETWORK and r["asset"].lower() == ASSET.lower()
                          and r["amount"] == COST and r["payTo"].lower() == cfg["payTo"].lower()
                          and signed.get(p["payload"]["signature"]) == p["payload"]
                          and p["payload"]["authorization"]["to"].lower() == cfg["payTo"].lower()
                          and p["payload"]["authorization"]["value"] == COST, "mock_payload_invalid")
                    if req.path == "/verify":
                        counts["verifies"] += 1
                        return 200, {}, {"isValid": True, "payer": payer}
                    counts["settles"] += 1
                    check(counts["settles"] == 1, "duplicate_settlement_refused")
                    chain[mock_tx] = {"transactionHash": mock_tx, "status": "0x1", "blockNumber": "0x1", "blockHash": "0x" + "ab" * 32,
                                      "logs": [{"address": ASSET, "topics": [TRANSFER, topic(payer), topic(cfg["payTo"])],
                                                "data": "0x" + format(int(COST), "064x")}]}
                    return 200, {}, {"success": True, "transaction": mock_tx, "network": NETWORK, "payer": payer}

                facilitator = stack.enter_context(local_server(mock))
                allowed_origins.add(facilitator)
                rpc = facilitator + "/rpc"

            def rpc_call(method, params):
                reply = request(rpc, {"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
                check(not reply.get("error") and reply.get("jsonrpc") == "2.0" and reply.get("id") == 1, "RPC_failed")
                return reply.get("result")

            check(int(rpc_call("eth_chainId", []), 16) == 84532, "RPC_chain_is_not_Base_Sepolia")
            supported = request(facilitator + "/supported")
            check(any(k.get("x402Version") == 2 and k.get("scheme") == "exact" and k.get("network") == NETWORK
                      for k in supported.get("kinds", [])), "facilitator_missing_exact_Base_Sepolia")

            def merchant(req, unused):
                nonlocal settlement_tx
                path = urlsplit(req.path).path
                check(path in ("/allowed", "/policy-block", "/quote-inflation"), "seller_route_refused")
                amount = COST if path == "/allowed" else "20000" if path == "/policy-block" else "50000"
                requirements = {"scheme": "exact", "network": NETWORK, "asset": ASSET, "amount": amount, "payTo": cfg["payTo"],
                                "maxTimeoutSeconds": 120, "extra": {"name": "USDC", "version": "2", "assetTransferMethod": "eip3009"}}
                required = {"x402Version": 2, "resource": {"url": seller + path, "description": "Local testnet purchase", "mimeType": "application/json"},
                            "accepts": [requirements], "extensions": {}}
                header = req.headers.get("PAYMENT-SIGNATURE")
                if not header:
                    return 402, {"PAYMENT-REQUIRED": encode(required)}, required
                counts["paidRequests"] += 1
                check(path == "/allowed" and counts["paidRequests"] == 1, "unexpected_paid_retry")
                payload = decode(header)
                check(payload["accepted"]["network"] == NETWORK and payload["accepted"]["amount"] == amount, "paid_requirements_mismatch")
                wire = {"x402Version": 2, "paymentPayload": payload, "paymentRequirements": requirements}
                verified = request(facilitator + "/verify", wire)
                check(verified.get("isValid") is True, "facilitator_verify_rejected")
                receipt = request(facilitator + "/settle", wire)
                tx_hash = receipt.get("transaction", "")
                check(receipt.get("success") is True and receipt.get("network") == NETWORK and HASH.fullmatch(tx_hash)
                      and int(tx_hash, 16) != 0, "facilitator_settlement_failed")
                settlement_tx = tx_hash
                receipt = {"success": True, "transaction": tx_hash, "network": NETWORK, "payer": payer}
                return 200, {"PAYMENT-RESPONSE": encode(receipt)}, {"ok": True}

            seller = stack.enter_context(local_server(merchant))
            allowed_origins.add(seller)
            results, tx = [], None

            class LocalTransport(httpx.AsyncHTTPTransport):
                async def handle_async_request(self, req):
                    check(str(req.url).startswith(seller + "/"), "buyer_nonlocal_request_refused")
                    return await super().handle_async_request(req)

            async def payment_case(case, cap, expected, reason=None):
                nonlocal tx
                before = counts.copy()
                store, observed = MemoryStore(), ObservedUrls()
                client = x402Client().register(NETWORK, scheme)
                http = x402HTTPClient(client)
                capture_request_url(http, observed)
                guard(client, {"maxPerCallUsd": cap, "maxDailyUsd": "0.10", "allowedNetworks": [NETWORK], "allowedAssets": {NETWORK: [ASSET]},
                               "expectedPriceUsd": {seller + "/" + case: expected}}, store=store, observed_urls=observed, require_observed_url=True)
                transport = x402AsyncTransport(http, transport=LocalTransport(trust_env=False))
                try:
                    response, error = None, None
                    async with httpx.AsyncClient(transport=transport, trust_env=False, follow_redirects=False, timeout=45) as buyer:
                        try:
                            response = await buyer.get(seller + "/" + case)
                        except Exception as exc:
                            error = exc
                    signing_calls = counts["signatures"] - before["signatures"]
                    paid_retries = counts["paidRequests"] - before["paidRequests"]
                    if reason:
                        check(error and reason in str(error) and signing_calls == 0 and paid_retries == 0, "guard_block_not_proved")
                        check(int(store.get().get("spentAtomic", "0")) == 0, "blocked_payment_debited")
                        results.append({"case": case, "status": "PASS", "reason": reason, "signingCalls": signing_calls, "paidRetries": paid_retries})
                    else:
                        check(not error and response.status_code == 200 and signing_calls == 1 and paid_retries == 1, "allowed_payment_failed")
                        receipt = decode(response.headers["PAYMENT-RESPONSE"])
                        check(HASH.fullmatch(receipt["transaction"]), "settlement_hash_missing")
                        tx = receipt["transaction"]
                        check(store.get().get("spentAtomic") == COST and store.get().get("pendingAtomic") == "0", "settlement_accounting_failed")
                        results.append({"case": case, "status": "PASS", "signingCalls": signing_calls, "paidRetries": paid_retries, "transaction": tx})
                except Exception:
                    results.append({"case": case, "status": "FAIL", **({"transaction": settlement_tx} if case == "allowed" and settlement_tx else {}),
                                    "reason": "guard_block_not_proved" if reason else "allowed_payment_or_accounting_failed"})
                emit(results[-1]["status"] + " " + case)

            async def payments():
                for params in [("allowed", "0.01", "0.01", None), ("policy-block", "0.01", "0.10", "max_per_call"),
                               ("quote-inflation", "0.10", "0.01", "expected_price_exceeded")]:
                    await asyncio.wait_for(payment_case(*params), timeout=55)

            asyncio.run(payments())
            tx = tx or settlement_tx  # Preserve public evidence if a buyer hook failed.
            try:
                check(tx, "allowed_case_has_no_transaction")
                explorer = "https://sepolia.basescan.org/tx/" + tx
                emit(("MOCK explorer (synthetic transaction): " if dry else "Explorer: ") + explorer)
                receipt = None
                for attempt in range(12):
                    receipt = rpc_call("eth_getTransactionReceipt", [tx])
                    if receipt:
                        break
                    time.sleep(1)
                results.append({"case": "receipt-round-trip", "status": "PASS", "explorer": explorer, **validate_receipt(receipt, tx, cfg["payTo"], payer)})
            except Exception:
                results.append({"case": "receipt-round-trip", "status": "FAIL", "transaction": tx, "reason": "receipt_or_expected_transfer_not_verified"})
            emit(results[-1]["status"] + " receipt-round-trip")
            if dry:
                check(counts["verifies"] == counts["settles"] == 1, "mock_facilitator_call_count")

            sha = lambda data: hashlib.sha256(data).hexdigest()
            vectors = ROOT / "spec/policy/vectors"
            vector_hashes = {p.name: sha(p.read_bytes()) for p in sorted(vectors.glob("*.json"))}
            vector_set_hash = sha("".join(n + "\0" + h + "\n" for n, h in vector_hashes.items()).encode())
            try:
                commit = subprocess.run(["git", "rev-parse", "HEAD"], cwd=ROOT, stdin=subprocess.DEVNULL, capture_output=True,
                                        timeout=5, check=True, text=True).stdout.strip()
            except Exception:
                commit = "unavailable"
            generated_at = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
            artifacts = ["verification/testnet/run.py", "packages/x402-warden-py/src/x402_warden/guard.py",
                         "packages/x402-warden-py/src/x402_warden/policy.py", "packages/x402-warden-py/src/x402_warden/store.py"]
            guard_version = tomllib.loads((ROOT / "packages/x402-warden-py/pyproject.toml").read_text())["project"]["version"]
            sdk_versions = {"x402": sdk_version, "httpx": importlib.metadata.version("httpx")}
            if not dry:
                sdk_versions.update({name: importlib.metadata.version(name) for name in ("eth-account", "eth-abi", "web3")})
            report = {"schemaVersion": 1, "generatedAt": generated_at, "mode": "dry-run" if dry else "live", "repoCommit": commit,
                      "runtime": {"python": platform.python_version()}, "packages": {"x402-warden": guard_version},
                      "sdkVersions": sdk_versions,
                      "network": NETWORK, "facilitatorURL": facilitator, "rpcURL": rpc, "vectorSetHash": vector_set_hash, "vectorHashes": vector_hashes,
                      "artifactHashes": {name: sha((ROOT / name).read_bytes()) for name in artifacts},
                      "expected": {"payTo": cfg["payTo"], "asset": ASSET, "amountAtomic": COST},
                      "evidence": ("Official x402 core/HTTP adapter; inert mock scheme, local facilitator, synthetic RPC receipt; no live signing or settlement"
                                   if dry else "Official exact-EVM signing; public facilitator settlement and RPC Transfer-log check"),
                      "cases": results, "transactionHashes": [tx] if tx else []}
            serialized = json.dumps(report, indent=2) + "\n"
            check(not leaks(serialized), "secret_provenance_refused")
            (HERE / "out").mkdir(exist_ok=True)
            output = HERE / "out" / (generated_at.replace(":", "-").replace(".", "-") + "-py.json")
            with output.open("x", encoding="utf-8") as target:
                target.write(serialized)
            emit("Provenance: " + str(output))
            return 0 if all(row["status"] == "PASS" for row in results) else 1
    finally:
        deadline.cancel()


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        allowed = {"missing_X402_TESTNET_PRIVATE_KEY", "invalid_X402_TESTNET_PRIVATE_KEY", "network_must_be_Base_Sepolia",
                   "facilitator_must_be_public_testnet_endpoint", "rpc_must_be_Sepolia_https", "missing_or_invalid_X402_TESTNET_PAY_TO",
                   "seller_payTo_must_differ_from_buyer", "RPC_chain_is_not_Base_Sepolia", "facilitator_missing_exact_Base_Sepolia",
                   "missing_Python_EVM_dependencies_x402_evm", "SDK_version_mismatch_expected_2.27.0", "secret_output_refused", "secret_provenance_refused"}
        print("FAIL " + (str(exc) if str(exc) in allowed else "setup_or_transport_failed (check installed SDKs and testnet endpoints)"), file=sys.stderr)
        sys.exit(1)
