#!/usr/bin/env python3
"""No network: only --dry-run and locally rejected real-mode configurations."""
import sys
sys.dont_write_bytecode = True

import copy
import hashlib
import json
import os
from pathlib import Path
import secrets
import subprocess
import unittest

import run

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
DUMMY = "0x" + secrets.token_hex(32)  # Runtime-only sentinel. Never print/save it.
ENV = {k: v for k, v in os.environ.items() if not k.startswith("X402_TESTNET_")}
ENV["PYTHONDONTWRITEBYTECODE"] = "1"


class DryRunTests(unittest.TestCase):
    def launch(self, args, overrides=None):
        return subprocess.run([sys.executable, "-B", str(HERE / "run.py"), *args], cwd=ROOT,
                              env={**ENV, **(overrides or {})}, stdin=subprocess.DEVNULL,
                              capture_output=True, text=True, timeout=60)

    def no_secret(self, text):
        # Assertions must not echo the very key they are intended to protect.
        for value in (DUMMY, DUMMY[2:]):
            self.assertFalse(value.lower() in text.lower(), "secret appeared in output")

    def test_four_cases_and_provenance(self):
        result = self.launch(["--dry-run"], {"X402_TESTNET_PRIVATE_KEY": DUMMY})
        self.no_secret(result.stdout + result.stderr)
        self.assertEqual(result.returncode, 0, "runner failed; inspect static PASS/FAIL output")
        self.assertEqual(result.stderr, "")
        names = ["allowed", "policy-block", "quote-inflation", "receipt-round-trip"]
        for name in names:
            self.assertIn("PASS " + name, result.stdout)
        self.assertIn("MOCK explorer (synthetic transaction): https://sepolia.basescan.org/tx/", result.stdout)
        filename = Path(next(line.removeprefix("Provenance: ") for line in result.stdout.splitlines() if line.startswith("Provenance: ")))
        self.assertEqual(filename.parent, HERE / "out")
        self.assertTrue(filename.name.endswith("-py.json"))
        raw = filename.read_text(encoding="utf-8")
        self.no_secret(raw)
        report = json.loads(raw)
        self.assertEqual(report["mode"], "dry-run")
        self.assertEqual(report["network"], run.NETWORK)
        self.assertRegex(report["repoCommit"], r"^[0-9a-f]{40}$")
        self.assertEqual(report["sdkVersions"]["x402"], "2.27.0")
        self.assertTrue(report["runtime"]["python"])
        self.assertRegex(report["facilitatorURL"], r"^http://127\.0\.0\.1:\d+$")
        self.assertRegex(report["rpcURL"], r"^http://127\.0\.0\.1:\d+/rpc$")
        self.assertEqual([row["case"] for row in report["cases"]], names)
        self.assertTrue(all(row["status"] == "PASS" for row in report["cases"]))
        self.assertEqual(report["cases"][0]["signingCalls"], 1)
        self.assertEqual(report["cases"][0]["paidRetries"], 1)
        for row in report["cases"][1:3]:
            self.assertEqual(row["signingCalls"], 0)
            self.assertEqual(row["paidRetries"], 0)
        self.assertEqual(report["cases"][1]["reason"], "max_per_call")
        self.assertEqual(report["cases"][2]["reason"], "expected_price_exceeded")
        self.assertTrue(report["cases"][3]["transferVerified"])
        self.assertEqual(report["cases"][3]["amountAtomic"], run.COST)
        tx = report["cases"][0]["transaction"]
        self.assertEqual(report["cases"][3]["transaction"], tx)
        self.assertEqual(report["transactionHashes"], [tx])
        sha = lambda b: hashlib.sha256(b).hexdigest()
        hashes = {p.name: sha(p.read_bytes()) for p in sorted((ROOT / "spec/policy/vectors").glob("*.json"))}
        self.assertEqual(report["vectorHashes"], hashes)
        self.assertEqual(report["vectorSetHash"], sha("".join(n + "\0" + h + "\n" for n, h in hashes.items()).encode()))
        for name, digest in report["artifactHashes"].items():
            self.assertEqual(digest, sha((ROOT / name).read_bytes()))
        for path in (HERE / "out").glob("*.json"):
            self.no_secret(path.name)
            self.no_secret(path.read_text(encoding="utf-8"))

    def test_missing_private_key_refused_before_network(self):
        result = self.launch([])
        self.no_secret(result.stdout + result.stderr)
        self.assertEqual(result.returncode, 1)
        self.assertIn("missing_X402_TESTNET_PRIVATE_KEY", result.stderr)
        self.assertEqual(result.stdout, "")

    def test_mainnet_and_unsafe_endpoints_refused(self):
        configurations = [
            {"X402_TESTNET_NETWORK": "eip155:8453"}, {"X402_TESTNET_NETWORK": "solana:mainnet"},
            {"X402_TESTNET_FACILITATOR_URL": "https://api.cdp.coinbase.com/platform/v2/x402"},
            {"X402_TESTNET_FACILITATOR_URL": "https://mainnet.example/facilitator"},
            {"X402_TESTNET_RPC_URL": "https://mainnet.base.org"},
            {"X402_TESTNET_RPC_URL": "http://127.0.0.1:1/sepolia"},
            {"X402_TESTNET_RPC_URL": "https://sepolia.example@mainnet.base.org"},
        ]
        for config in configurations:
            for args in ([], ["--dry-run"]):
                with self.subTest(config=list(config), args=args):
                    result = self.launch(args, {"X402_TESTNET_PRIVATE_KEY": DUMMY, **config})
                    self.no_secret(result.stdout + result.stderr)
                    self.assertEqual(result.returncode, 1)
                    self.assertEqual(result.stdout, "")
                    self.assertRegex(result.stderr, r"FAIL (network_must_be_Base_Sepolia|facilitator_must_be_public_testnet_endpoint|rpc_must_be_Sepolia_https)")

    def test_receipt_rejects_forged_or_wrong_transfer(self):
        tx, payer, pay_to = "0x" + "aa" * 32, "0x" + "33" * 20, "0x" + "22" * 20
        good = {"transactionHash": tx, "status": "0x1", "blockNumber": "0x1", "blockHash": tx,
                "logs": [{"address": run.ASSET, "topics": [run.TRANSFER, run.topic(payer), run.topic(pay_to)],
                          "data": "0x" + format(int(run.COST), "064x")}]}
        self.assertTrue(run.validate_receipt(good, tx, pay_to, payer)["transferVerified"])
        with self.assertRaises(RuntimeError):
            run.validate_receipt(None, tx, pay_to, payer)
        for mutation in ("status", "tx", "empty", "token", "payer", "payee", "amount", "removed"):
            receipt = copy.deepcopy(good)
            if mutation == "status": receipt["status"] = "0x0"
            if mutation == "tx": receipt["transactionHash"] = "0x" + "bb" * 32
            if mutation == "empty": receipt["logs"] = []
            if mutation == "token": receipt["logs"][0]["address"] = payer
            if mutation == "payer": receipt["logs"][0]["topics"][1] = run.topic(pay_to)
            if mutation == "payee": receipt["logs"][0]["topics"][2] = run.topic(payer)
            if mutation == "amount": receipt["logs"][0]["data"] = "0x" + "00" * 32
            if mutation == "removed": receipt["logs"][0]["removed"] = True
            with self.assertRaises(RuntimeError):
                run.validate_receipt(receipt, tx, pay_to, payer)


if __name__ == "__main__":
    unittest.main()
