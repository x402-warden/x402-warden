"""Round-2 TS scenarios exercised through the real official sync/async SDKs."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
import threading
from copy import deepcopy
import json
from types import SimpleNamespace

import pytest
from x402 import x402Client, x402ClientSync
from x402.http.x402_http_client import x402HTTPClient, x402HTTPClientSync
from x402.http.utils import encode_payment_response_header, encode_payment_signature_header
from x402.schemas import PaymentPayload, SettleResponse
from x402.schemas.hooks import (PaymentResponseContext, RecoveredPayloadResult,
                                RecoveredResponseResult)

from x402_warden import MemoryStore, authorization_id, capture_request_url, evaluate, guard, reconcile_reservations
from x402_warden.spec import canonical, requirement_digest
from test_sdk import MockSignerScheme, NETWORK, challenge, invoke, respond, sdk, statuses

CLOCK = 1_800_000_000_000


def response_context(payload, *, receipt=None, **observations):
    return SimpleNamespace(payment_payload=payload, requirements=payload.accepted,
                           settle_response=receipt, payment_required=None, error=None,
                           **observations)


def test_later_before_throw_releases_immediately(sdk):
    client, signer, store = sdk
    guard(client, {}, store=store, require_observed_url=False)
    def throws(ctx):
        raise RuntimeError("later before")
    client.on_before_payment_creation(throws)
    with pytest.raises(RuntimeError, match="later before"):
        invoke(client, "create_payment_payload", challenge())
    assert signer.signed == 0
    assert statuses(store) == ["released"]
    assert store.get()["pendingAtomic"] == "0"


def test_unused_recovery_capability_holds_indefinitely(sdk):
    client, signer, store = sdk
    signer.fail = True
    client.on_payment_creation_failure(lambda ctx: None)
    guard(client, {}, store=store, require_observed_url=False)
    with pytest.raises(RuntimeError, match="signing failure"):
        invoke(client, "create_payment_payload", challenge())
    r = next(iter(store.get()["reservations"].values()))
    assert r["status"] == "uncertain" and r["expiresAt"] == 2**53 - 1
    assert store.get()["pendingAtomic"] == "100000"


def test_earlier_after_failure_keeps_possible_payload(sdk):
    client, signer, store = sdk
    def throws(ctx):
        raise RuntimeError("earlier after")
    client.on_after_payment_creation(throws)
    guard(client, {}, store=store, require_observed_url=False)
    with pytest.raises(RuntimeError, match="earlier after"):
        invoke(client, "create_payment_payload", challenge())
    assert signer.signed == 1
    assert statuses(store) == ["uncertain"]
    assert store.get()["pendingAtomic"] == "100000"
    assert next(iter(store.get()["reservations"].values()))["expiresAt"] == 2**53 - 1


def test_earlier_recovery_payload_is_bound_and_frozen_at_return(sdk):
    client, signer, store = sdk
    signer.fail = True
    client.on_payment_creation_failure(lambda ctx: RecoveredPayloadResult(payload=PaymentPayload(
        accepted=ctx.selected_requirements, resource=ctx.payment_required.resource,
        payload={"recovered": True})))
    guard(client, {}, store=store, require_observed_url=False)
    payload = invoke(client, "create_payment_payload", challenge())
    r = next(iter(store.get()["reservations"].values()))
    assert r["authorizationId"] == authorization_id(payload)
    with pytest.raises(TypeError):
        payload.payload["recovered"] = False
    respond(client, PaymentPayload.model_validate(payload.model_dump(by_alias=True)), success=True)
    assert store.get()["spentAtomic"] == "100000"


@pytest.mark.parametrize("value", [None, True, 1800000060, "bad", "-1", "9007199254740992"])
def test_malformed_created_validity_rejects_but_binds_indefinite_hold(sdk, value):
    client, signer, store = sdk
    signer.create_payment_payload = lambda requirements: {"authorization": {"validBefore": value}}
    guard(client, {}, store=store, now=lambda: CLOCK, require_observed_url=False)
    with pytest.raises(ValueError, match="invalid authorization expiry"):
        invoke(client, "create_payment_payload", challenge())
    r = next(iter(store.get()["reservations"].values()))
    assert r["status"] == "uncertain" and r["expiresAt"] == 2**53 - 1
    assert r["authorizationId"].startswith("auth:v2:")
    reconcile_reservations(store, CLOCK + 120_000)
    assert store.get()["pendingAtomic"] == "100000"


def test_missing_created_validity_is_opaque(sdk):
    client, signer, store = sdk
    signer.create_payment_payload = lambda requirements: {"signedTransaction":"opaque"}
    guard(client, {}, store=store, require_observed_url=False)
    invoke(client, "create_payment_payload", challenge())
    assert next(iter(store.get()["reservations"].values()))["expiresAt"] == 2**53 - 1


@pytest.mark.parametrize("patch,reason", [
    ({"max_timeout_seconds": 301}, "authorization_window_too_long"),
    ({"extra": {"validBefore": str(CLOCK // 1000)}}, "authorization_expired"),
    ({"extra": {"validAfter": str(CLOCK // 1000 + 31)}}, "authorization_not_yet_valid"),
    ({"extra": {"decimals": None}}, "asset_decimals_mismatch"),
])
def test_authorization_and_decimals_abort_before_signing(sdk, patch, reason):
    client, signer, store = sdk
    guard(client, {}, store=store, now=lambda: CLOCK, require_observed_url=False)
    pr = challenge()
    for key, value in patch.items():
        setattr(pr.accepts[0], key, value)
    with pytest.raises(Exception, match=reason):
        invoke(client, "create_payment_payload", pr)
    assert signer.signed == 0
    assert store.get().get("pendingAtomic", "0") == "0"


def test_slow_before_rechecks_expired_quote(sdk):
    client, signer, store = sdk
    clock = [CLOCK]
    guard(client, {}, store=store, now=lambda: clock[0], require_observed_url=False)
    client.on_before_payment_creation(lambda ctx: clock.__setitem__(0, CLOCK + 2000))
    pr = challenge()
    pr.accepts[0].extra = {"validBefore": str(CLOCK // 1000 + 1)}
    with pytest.raises(Exception, match="authorization_expired"):
        invoke(client, "create_payment_payload", pr)
    assert signer.signed == 0
    assert store.get()["pendingAtomic"] == "0"


def test_final_boundary_rejects_bypassed_model_mutation(sdk):
    client, signer, store = sdk
    guard(client, {}, store=store, require_observed_url=False)
    # Emulate a runtime that cannot enforce frozen map/model assignment.
    client.on_before_payment_creation(lambda ctx: object.__setattr__(ctx.selected_requirements, "amount", "900000"))
    with pytest.raises(ValueError, match="quote mutated"):
        invoke(client, "create_payment_payload", challenge())
    assert signer.signed == 0
    assert store.get()["pendingAtomic"] == "0"


@pytest.mark.parametrize("earlier", ["recover", "throw"])
def test_preempted_response_accounts_and_diagnoses(sdk, earlier):
    client, _, store = sdk
    diagnostics = []
    def hook(ctx):
        if earlier == "throw":
            raise RuntimeError("application response")
        return RecoveredResponseResult()
    client.on_payment_response(hook)
    guard(client, {}, store=store, on_diagnostic=diagnostics.append, require_observed_url=False)
    payload = invoke(client, "create_payment_payload", challenge())
    if earlier == "throw":
        with pytest.raises(RuntimeError, match="application response"):
            respond(client, payload, success=True)
    else:
        assert respond(client, payload, success=True) == RecoveredResponseResult()
    assert store.get()["spentAtomic"] == "100000"
    assert store.get()["pendingAtomic"] == "0"
    assert [d["code"] for d in diagnostics] == ["response_hook_preempted"]


@pytest.mark.parametrize("observations,receipt,code,outcome", [
    ({"status": 200, "body_bytes": 0}, {"success": True, "transaction":"0x"+"ab"*32}, "paid_empty", "warn"),
    ({"status": 200, "body_bytes": 0}, None, "paid_empty", "uncertain"),
    ({"status": 402}, None, "payment_reasked", "uncertain"),
    ({}, {"success": False, "errorReason": "settlement_pending"}, "settlement_pending", "uncertain"),
])
def test_delivery_diagnostics_do_not_restore_budget(sdk, observations, receipt, code, outcome):
    client, _, store = sdk
    diagnostics = []
    guard(client, {}, store=store, on_diagnostic=diagnostics.append, require_observed_url=False)
    payload = invoke(client, "create_payment_payload", challenge())
    invoke(client, "handle_payment_response", response_context(payload, receipt=receipt, **observations))
    assert [d["code"] for d in diagnostics] == [code]  # no double observer diagnostic
    assert diagnostics[0]["outcome"] == outcome
    assert diagnostics[0]["reservationKey"] in store.get()["reservations"]
    assert int(store.get()["spentAtomic"]) + int(store.get()["pendingAtomic"]) == 100000


def test_challenge_reask_and_pending_diagnostics(sdk):
    client, _, store = sdk
    diagnostics = []
    guard(client, {}, store=store, on_diagnostic=diagnostics.append, require_observed_url=False)
    payload = invoke(client, "create_payment_payload", challenge())
    pr = challenge()
    pr.error = "settlement_pending"
    ctx = PaymentResponseContext(payment_payload=payload, requirements=payload.accepted, payment_required=pr)
    invoke(client, "handle_payment_response", ctx)
    assert [d["code"] for d in diagnostics] == ["payment_reasked", "settlement_pending"]
    assert store.get()["pendingAtomic"] == "100000"


def test_logger_failure_never_affects_settlement(sdk):
    client, _, store = sdk
    def logger(d):
        raise RuntimeError("logger")
    guard(client, {}, store=store, on_diagnostic=logger, require_observed_url=False)
    payload = invoke(client, "create_payment_payload", challenge())
    invoke(client, "handle_payment_response", response_context(payload, status=200, body_bytes=0, receipt={"success": True, "transaction":"0x"+"ab"*32}))
    assert store.get()["spentAtomic"] == "100000"


def test_settlement_replay_survives_restart_and_deduplicates_callbacks(sdk):
    client, signer, store = sdk
    diagnostics = []
    guard(client, {}, store=store, on_diagnostic=diagnostics.append, require_observed_url=False)
    first = invoke(client, "create_payment_payload", challenge())
    respond(client, first, success=True)
    respond(client, first, success=True)
    restarted = type(client)().register(NETWORK, signer)
    guard(restarted, {}, store=store, on_diagnostic=diagnostics.append, require_observed_url=False)
    second = invoke(restarted, "create_payment_payload", challenge())
    respond(restarted, second, success=True)
    respond(restarted, second, success=True)
    assert [d["code"] for d in diagnostics] == ["settlement_replay"]
    assert store.get()["spentAtomic"] == "200000"
    assert store.get()["pendingAtomic"] == "0"
    assert {r["settlementId"] for r in store.get()["reservations"].values()} == {NETWORK + ":0x" + "ab"*32}


@pytest.mark.parametrize("length,empty", [("0", True), (None, False), ("-1", False), ("0.0", False), ("9007199254740992", False)])
def test_http_capture_empty_body_observation(sdk, length, empty):
    client, _, store = sdk
    diagnostics = []
    http = x402HTTPClient(client) if isinstance(client, x402Client) else x402HTTPClientSync(client)
    observed = capture_request_url(http)
    guard(client, {}, store=store, observed_urls=observed, on_diagnostic=diagnostics.append, require_observed_url=False)
    payload = invoke(client, "create_payment_payload", challenge())
    receipt = encode_payment_response_header(SettleResponse(success=True, transaction="0x"+"ab"*32, network=NETWORK))
    headers = {"content-length": length, "payment-response": receipt}
    invoke(http, "process_payment_result", payload, lambda name: headers.get(name.lower()), 200)
    assert [d["code"] for d in diagnostics] == (["paid_empty"] if empty else [])
    assert store.get()["spentAtomic"] == "100000"


@pytest.mark.parametrize("extensions", [None, {}])
def test_wire_identity_matches_official_http_encoding(sdk, extensions):
    import base64
    client, _, store = sdk
    guard(client, {}, store=store, require_observed_url=False)
    pr = challenge()
    pr.extensions = extensions
    payload = invoke(client, "create_payment_payload", pr)
    encoded = encode_payment_signature_header(payload)
    wire = json.loads(base64.b64decode(encoded))
    assert authorization_id(payload) == authorization_id(wire)
    assert next(iter(store.get()["reservations"].values()))["authorizationId"] == authorization_id(wire)
    # Raw JSON null is preserved and differs from absence.
    assert authorization_id({"extensions": None}) != authorization_id({})
    assert authorization_id({"extensions": {}}) != authorization_id({})


def test_extension_enrichment_finalizes_before_binding_and_freezing(sdk):
    client, _, store = sdk
    class Extension:
        key = "test-enrichment"
        def enrich_payment_payload(self, payload, payment_required):
            payload.extensions = {"test-enrichment": {"signed": "final"}}
            return payload
    client.register_extension(Extension())
    guard(client, {}, store=store, require_observed_url=False)
    payload = invoke(client, "create_payment_payload", challenge())
    assert payload.extensions["test-enrichment"] == {"signed": "final"}
    assert next(iter(store.get()["reservations"].values()))["authorizationId"] == authorization_id(payload)
    with pytest.raises(TypeError):
        payload.extensions["test-enrichment"]["signed"] = "changed"
    respond(client, payload, success=True)
    assert store.get()["spentAtomic"] == "100000"


@pytest.mark.parametrize("max_age,explicit,expected", [(60, None, None), (0, None, "provider_stale"), (60, 10, "provider_stale")])
def test_provider_max_age_fallback_and_precedence(sdk, max_age, explicit, expected):
    client, signer, store = sdk
    class Provider:
        max_age_seconds = max_age
        def audit(self, url, req, audit_challenge):
            assert audit_challenge["maxAgeSeconds"] == (explicit if explicit is not None else max_age)
            with pytest.raises(TypeError):
                audit_challenge["nonce"] = "mutated"
            return {"verdict": "caution", "url": url, "terms_digests": [requirement_digest(req)],
                    "issuedAt": audit_challenge["now"] - 10, "nonce": audit_challenge["nonce"]}
    guard(client, {}, store=store, provider=Provider(), provider_max_age_seconds=explicit, now=lambda: CLOCK, require_observed_url=False)
    if expected:
        with pytest.raises(Exception, match=expected):
            invoke(client, "create_payment_payload", challenge())
        assert signer.signed == 0
    else:
        invoke(client, "create_payment_payload", challenge())
        assert list(store.get()["providerNonces"].values()) == [CLOCK + 50_000]


def test_provider_explicit_null_expiry_never_uses_max_age(sdk):
    client, signer, store = sdk
    def provider(url, req, audit_challenge):
        return {"verdict": "allow", "url": url, "terms_digests": [requirement_digest(req)],
                "issuedAt": audit_challenge["now"], "expiresAt": None, "nonce": audit_challenge["nonce"]}
    guard(client, {}, store=store, provider=provider, provider_max_age_seconds=60, on_provider_error="allow", require_observed_url=False)
    with pytest.raises(Exception, match="provider_stale"):
        invoke(client, "create_payment_payload", challenge())
    assert signer.signed == 0


def test_signing_hold_survives_advertised_timeout():
    entered, finish = threading.Event(), threading.Event()
    clock, store = [CLOCK], MemoryStore()
    class SlowScheme(MockSignerScheme):
        def create_payment_payload(self, requirements):
            entered.set()
            assert finish.wait(timeout=5)
            return {"authorization": {"from":"0x"+"33"*20,"to":requirements.pay_to,"value":requirements.amount,"nonce": "slow", "validBefore": str(clock[0] // 1000 + 60)}}
    client = guard(x402ClientSync().register(NETWORK, SlowScheme()), {"maxDailyUsd": "0.1"}, store=store, now=lambda: clock[0], require_observed_url=False)
    with ThreadPoolExecutor(max_workers=1) as pool:
        creating = pool.submit(client.create_payment_payload, challenge())
        try:
            assert entered.wait(timeout=5)
            clock[0] += 61_000
            reconcile_reservations(store, clock[0])
            assert store.get()["pendingAtomic"] == "100000"
            with pytest.raises(Exception, match="max_daily"):
                client.create_payment_payload(challenge())
        finally:
            finish.set()
        creating.result(timeout=5)


def test_concurrent_identical_quote_failures_are_isolated():
    entered, fail = threading.Event(), threading.Event()
    signer, store = MockSignerScheme(), MemoryStore()
    calls = 0
    def create(requirements):
        nonlocal calls
        calls += 1
        if calls == 1:
            entered.set()
            assert fail.wait(timeout=5)
            raise RuntimeError("first signer")
        return {"nonce": "second"}
    signer.create_payment_payload = create
    client = guard(x402ClientSync().register(NETWORK, signer), {}, store=store, require_observed_url=False)
    pr = challenge()
    with ThreadPoolExecutor(max_workers=1) as pool:
        first = pool.submit(client.create_payment_payload, pr)
        try:
            assert entered.wait(timeout=5)
            second = client.create_payment_payload(pr)
        finally:
            fail.set()
        with pytest.raises(RuntimeError, match="first signer"):
            first.result(timeout=5)
    assert sorted(statuses(store)) == ["released", "uncertain"]
    assert store.get()["pendingAtomic"] == "100000"
    client.handle_payment_response(response_context(second, receipt={"success": True, "transaction":"0x"+"ab"*32}))
    assert store.get()["spentAtomic"] == "100000"
    assert store.get()["pendingAtomic"] == "0"


def test_readonly_response_dispatch_hoists_guard_before_recovery():
    class Client(x402ClientSync):
        def __setattr__(self, name, value):
            if name == "handle_payment_response":
                raise AttributeError("read only")
            super().__setattr__(name, value)
    diagnostics, store = [], MemoryStore()
    client = Client().register(NETWORK, MockSignerScheme())
    client.on_payment_response(lambda ctx: RecoveredResponseResult())
    guard(client, {}, store=store, on_diagnostic=diagnostics.append, require_observed_url=False)
    payload = client.create_payment_payload(challenge())
    assert respond(client, payload, success=True) == RecoveredResponseResult()
    assert store.get()["spentAtomic"] == "100000"
    assert [d["code"] for d in diagnostics] == ["response_hook_reordered"]


def test_trusted_evidence_is_reconciled_before_next_budget_check(sdk):
    client, _, store = sdk
    submitted = []
    def evidence(reservation, payload):
        assert payload is submitted[0]
        return response_context(payload, receipt={"success": True, "transaction":"0x"+"ab"*32})
    guard(client, {"maxDailyUsd": "0.1"}, store=store, settlement_evidence=evidence, require_observed_url=False)
    submitted.append(invoke(client, "create_payment_payload", challenge()))
    with pytest.raises(Exception, match="max_daily"):
        invoke(client, "create_payment_payload", challenge())
    assert store.get()["pendingAtomic"] == "0"
    assert store.get()["spentAtomic"] == "100000"


def test_evidence_after_restart_can_use_persisted_authorization_id(sdk):
    client, signer, store = sdk
    guard(client, {}, store=store, require_observed_url=False)
    payload = invoke(client, "create_payment_payload", challenge())
    restarted = type(client)().register(NETWORK, signer)
    def evidence(reservation, cached):
        assert cached is None
        assert reservation["authorizationId"] == authorization_id(payload)
        return response_context(payload, receipt={"success": True, "transaction":"0x"+"ab"*32})
    guard(restarted, {"maxDailyUsd": "0.1"}, store=store, settlement_evidence=evidence, require_observed_url=False)
    with pytest.raises(Exception, match="max_daily"):
        invoke(restarted, "create_payment_payload", challenge())
    assert store.get()["spentAtomic"] == "100000"


def test_wrong_evidence_authorization_fails_closed(sdk):
    client, signer, store = sdk
    def evidence(reservation, payload):
        wrong = PaymentPayload(accepted=payload.accepted, payload={"wrong": True})
        return response_context(wrong, receipt={"success": True, "transaction":"0x"+"ab"*32})
    guard(client, {}, store=store, settlement_evidence=evidence, require_observed_url=False)
    invoke(client, "create_payment_payload", challenge())
    with pytest.raises(Exception, match="check_error"):
        invoke(client, "create_payment_payload", challenge())
    assert signer.signed == 1
    assert store.get()["pendingAtomic"] == "100000"


@pytest.mark.parametrize("url", ["http://09/", "http://1.2.3.999/", "http://%65xample.com/"])
def test_unsupported_whatwg_forms_fail_closed(url):
    req = challenge().accepts[0].model_dump(by_alias=True)
    req["resource"] = url
    assert evaluate({}, {}, req, {})["reasons"] == ["check_error"]


@pytest.mark.parametrize("url,expected", [
    ("https://example.com/?", "https://example.com/?"),
    ("https://example.com/#", "https://example.com/#"),
    ("https://example.com/?#", "https://example.com/?#"),
    ("https://[0:0:0:0:0:0:0:1]/", "https://[::1]/"),
])
def test_supported_url_edge_normalization(url, expected):
    from x402_warden.policy import normalize_url
    assert normalize_url(url) == expected


def test_schema_invalid_duplicate_network_allowlist_fails_closed():
    # TS currently accepts this despite policy.schema.json's uniqueItems rule.
    req = challenge().accepts[0].model_dump(by_alias=True)
    req["resource"] = "https://merchant.example/item"
    assert evaluate({"allowedNetworks": [NETWORK, NETWORK]}, {}, req, {})["reasons"] == ["check_error"]


def test_siwx_conflict_aborts_before_signing(sdk):
    client, signer, store = sdk
    guard(client, {}, store=store, require_observed_url=False)
    pr = challenge()
    pr.extensions = {"sign-in-with-x": {"domain": "evil.example", "uri": "https://evil.example/"}}
    with pytest.raises(Exception, match="siwx_origin_mismatch"):
        invoke(client, "create_payment_payload", pr)
    assert signer.signed == 0


def test_shared_signer_is_not_modified_and_late_registration_is_checked(sdk):
    client, signer, store = sdk
    original = signer.create_payment_payload
    guard(client, {"maxPerCallUsd": "0.01"}, store=store, require_observed_url=False)
    client.register(NETWORK, signer)
    assert signer.create_payment_payload == original
    with pytest.raises(Exception, match="max_per_call"):
        invoke(client, "create_payment_payload", challenge())
    assert signer.signed == 0


def test_identical_created_authorization_cannot_bind_twice(sdk):
    client, signer, store = sdk
    signer.create_payment_payload = lambda requirements: {"nonce": "identical"}
    guard(client, {}, store=store, require_observed_url=False)
    invoke(client, "create_payment_payload", challenge())
    with pytest.raises(ValueError, match="authorization replay"):
        invoke(client, "create_payment_payload", challenge())
    assert store.get()["pendingAtomic"] == "100000"
    assert statuses(store) == ["uncertain", "released"]
