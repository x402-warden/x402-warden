from copy import deepcopy
import asyncio
from types import SimpleNamespace

import pytest
from x402 import x402Client, x402ClientSync
from x402.schemas import PaymentPayload
from x402.schemas.hooks import PaymentResponseContext, RecoveredResponseResult

from x402_warden import FileStore, MemoryStore, ObservedUrls, guard, quote_id, reconcile_reservations, record_settlement
from test_sdk import (MockSignerScheme, NETWORK, PAYEE, challenge, invoke,
                      respond, sdk, statuses)


def test_later_hook_cannot_mutate_terms_or_metadata(sdk):
    client, signer, store = sdk
    guard(client, {}, store=store, require_observed_url=False)

    def mutate(ctx):
        ctx.selected_requirements.amount = "999999"

    client.on_before_payment_creation(mutate)
    with pytest.raises(TypeError, match="immutable"):
        invoke(client, "create_payment_payload", challenge())
    assert signer.signed == 0
    assert store.get()["pendingAtomic"] == "0"


def test_nested_metadata_and_payload_are_frozen(sdk):
    client, _, store = sdk
    guard(client, {}, store=store, require_observed_url=False)
    pr = challenge()
    pr.accepts[0].extra = {"nested": ["approved"]}
    payload = invoke(client, "create_payment_payload", pr)
    with pytest.raises(TypeError):
        payload.payload["inertMockSignature"] = "mutated"
    with pytest.raises(TypeError):
        pr.accepts[0].extra["nested"].append("changed")


def test_settlement_success_with_observer_error_still_spends(sdk):
    client, _, store = sdk
    guard(client, {}, store=store, require_observed_url=False)
    payload = invoke(client, "create_payment_payload", challenge())
    respond(client, payload, success=True, error=RuntimeError("server handler failed"))
    assert statuses(store) == ["spent"]


def test_earlier_response_recovery_cannot_skip_accounting(sdk):
    client, _, store = sdk
    client.on_payment_response(lambda ctx: RecoveredResponseResult())
    guard(client, {}, store=store, require_observed_url=False)
    payload = invoke(client, "create_payment_payload", challenge())
    assert respond(client, payload, success=True) == RecoveredResponseResult()
    assert store.get()["spentAtomic"] == "100000"


def test_unknown_response_never_invents_spend(sdk):
    client, _, store = sdk
    guard(client, {}, store=store, require_observed_url=False)
    pr = challenge()
    payload = PaymentPayload(accepted=pr.accepts[0], payload={"unknown": True})
    with pytest.raises(ValueError, match="unmatched"):
        respond(client, payload, success=True)
    assert store.get().get("spentAtomic", "0") == "0"


@pytest.mark.parametrize("tofu", ["settlement", "allowed", "off"])
def test_tofu_observations(sdk, tofu):
    client, _, store = sdk
    guard(client, {"tofu": tofu}, store=store, require_observed_url=False)
    payload = invoke(client, "create_payment_payload", challenge())
    assert bool(store.get().get("payToPins")) == (tofu == "allowed")
    assert bool(store.get().get("prices")) == (tofu == "allowed")
    respond(client, payload, success=False)
    assert bool(store.get().get("prices")) == (tofu == "allowed")
    respond(client, payload, success=True)
    assert bool(store.get().get("payToPins")) == (tofu != "off")
    assert store.get()["prices"]["https://merchant.example/item"] == "100000"


def test_active_candidate_locks_payee(sdk):
    client, signer, store = sdk
    guard(client, {}, store=store, require_observed_url=False)
    invoke(client, "create_payment_payload", challenge())
    second = challenge()
    second.accepts[0].pay_to = "0x2222222222222222222222222222222222222222"
    with pytest.raises(Exception, match="payto_drift"):
        invoke(client, "create_payment_payload", second)
    assert signer.signed == 1
    assert store.get().get("payToPins", {}) == {}


def test_durable_response_dedupe_after_restart_and_midnight(tmp_path):
    path = tmp_path / "state.json"
    store = FileStore(path)
    first = guard(x402ClientSync().register(NETWORK, MockSignerScheme()), {}, store=store, require_observed_url=False)
    payload = first.create_payment_payload(challenge())
    respond(first, payload, success=True)
    copied = PaymentPayload.model_validate(payload.model_dump(by_alias=True))
    restarted_store = FileStore(path)
    with restarted_store.transaction() as state:
        state["day"] = "2001-01-01"
    restarted = guard(x402ClientSync().register(NETWORK, MockSignerScheme()), {}, store=restarted_store, require_observed_url=False)
    respond(restarted, copied, success=True)
    assert restarted_store.get()["spentAtomic"] == "0"
    assert restarted_store.get()["pendingAtomic"] == "0"


def test_validity_expiry_and_late_success():
    clock = [1_800_000_000_000]

    class ExpiringScheme(MockSignerScheme):
        def create_payment_payload(self, requirements):
            payload = super().create_payment_payload(requirements)
            payload["authorization"] = {"from":"0x"+"33"*20,"to":requirements.pay_to,"value":requirements.amount,"nonce":"fixture","validBefore": str(clock[0] // 1000 + 120)}
            return payload

    store = MemoryStore()
    client = guard(x402ClientSync().register(NETWORK, ExpiringScheme()), {}, store=store, now=lambda: clock[0], require_observed_url=False)
    payload = client.create_payment_payload(challenge())
    clock[0] += 119_999
    reconcile_reservations(store, clock[0])
    assert statuses(store) == ["uncertain"]
    clock[0] += 1
    reconcile_reservations(store, clock[0])
    assert statuses(store) == ["unresolved"]
    assert store.get()["pendingAtomic"] == "0"
    assert store.get()["unresolvedAtomic"] == "100000"
    respond(client, payload, success=True)
    respond(client, payload, success=True)
    assert statuses(store) == ["spent"]
    assert store.get()["spentAtomic"] == "100000"
    assert store.get()["unresolvedAtomic"] == "0"


def test_final_evidence_releases_unknown_validity(sdk):
    client, _, store = sdk
    guard(client, {}, store=store, require_observed_url=False)
    payload = invoke(client, "create_payment_payload", challenge())
    key = next(iter(store.get()["reservations"]))
    with pytest.raises(ValueError, match="nonfinal"):
        record_settlement(store, key, {"final": True, "success": False, "transaction": "tx"})
    record_settlement(store, key, {"final": True, "success": False})
    assert statuses(store) == ["released"]
    record_settlement(store, key, {"final": True, "success": True})
    assert statuses(store) == ["spent"]
    assert store.get()["spentAtomic"] == "100000"


def test_crash_lock_fails_closed(tmp_path):
    path = tmp_path / "state.json"
    (tmp_path / "state.json.lock").mkdir()
    with pytest.raises(TimeoutError, match="lock timeout"):
        FileStore(path, lock_timeout_ms=0).get()


def test_transaction_rolls_back_every_field():
    store = MemoryStore({"pendingAtomic": "10"})
    with pytest.raises(RuntimeError):
        with store.transaction() as state:
            state.update(pendingAtomic="0", payToPins={"bad": "pin"})
            raise RuntimeError("rollback")
    assert store.get() == {"pendingAtomic": "10", "schemaVersion": 1}


def test_strict_observed_url_mode(sdk):
    client, signer, store = sdk
    guard(client, {}, store=store, require_observed_url=True)
    with pytest.raises(Exception, match="resource_url_missing"):
        invoke(client, "create_payment_payload", challenge())
    assert signer.signed == 0


def test_conflicting_observed_urls(sdk):
    client, signer, store = sdk
    pr = challenge()
    observed = ObservedUrls()
    observed.capture(SimpleNamespace(payment_required=pr, request_url="https://merchant.example/item"))
    with pytest.raises(ValueError, match="ambiguous"):
        observed.capture(SimpleNamespace(payment_required=pr, request_url="https://other.example/"))
    guard(client, {}, store=store, observed_urls=observed, request_url="https://other.example/", require_observed_url=False)
    with pytest.raises(Exception, match="resource_origin_mismatch"):
        invoke(client, "create_payment_payload", pr)
    assert signer.signed == 0


@pytest.mark.parametrize("field,value,reason", [("issuedAt", 2**53, "provider_stale"), ("expiresAt", 0, "provider_stale"), ("nonce", "old", "provider_nonce_mismatch"), ("url", "https://other.example/", "provider_url_mismatch"), ("verdict", "unknown", "provider_invalid")])
def test_invalid_provider_bindings_never_fail_open(sdk, field, value, reason):
    from x402_warden.spec import requirement_digest
    client, signer, store = sdk

    def provider(url, req, challenge):
        result = {"verdict": "allow", "url": url, "terms_digests": [requirement_digest(req)], "issuedAt": challenge["now"], "expiresAt": challenge["now"] + 60, "nonce": challenge["nonce"]}
        result[field] = value
        return result

    guard(client, {}, provider=provider, store=store, on_provider_error="allow", require_observed_url=False)
    with pytest.raises(Exception, match=reason):
        invoke(client, "create_payment_payload", challenge())
    assert signer.signed == 0


@pytest.mark.parametrize("timing", ["fresh", "future", "expired"])
def test_provider_freshness_across_second_boundary(sdk, timing):
    from x402_warden.guard import ProviderValidationError, audit_expiry
    from x402_warden.spec import requirement_digest

    client, signer, store = sdk
    clock = [1_800_000_000_999]

    def provider(url, req, audit_challenge):
        # Simulate HTTP work crossing the next second without sleeping.
        clock[0] += 1
        issued = clock[0] // 1000
        assert issued == audit_challenge["now"] + 1
        result = {"verdict": "allow", "url": url, "terms_digests": [requirement_digest(req)],
                  "issuedAt": issued, "expiresAt": issued + 60, "nonce": audit_challenge["nonce"]}
        # Reproduce the private loopback provider's premature rejection.
        with pytest.raises(ProviderValidationError, match="provider_stale"):
            audit_expiry(result, audit_challenge, url, req)
        if timing == "future":
            result["issuedAt"] += 1
        elif timing == "expired":
            result["issuedAt"], result["expiresAt"] = issued - 60, issued
        return result

    guard(client, {}, provider=provider, store=store, now=lambda: clock[0],
          on_provider_error="allow", require_observed_url=False)
    if timing == "fresh":
        invoke(client, "create_payment_payload", challenge())
        assert signer.signed == 1
        assert len(store.get()["providerNonces"]) == 1
    else:
        with pytest.raises(Exception, match="provider_stale"):
            invoke(client, "create_payment_payload", challenge())
        assert signer.signed == 0
        assert store.get().get("providerNonces", {}) == {}


def test_concurrent_async_requests_reserve_atomically():
    store = MemoryStore()
    client = guard(x402Client().register(NETWORK, MockSignerScheme()), {"maxDailyUsd": "0.1"}, store=store, require_observed_url=False)

    async def run():
        return await asyncio.gather(*(client.create_payment_payload(challenge()) for _ in range(10)), return_exceptions=True)

    results = asyncio.run(run())
    assert sum(isinstance(r, PaymentPayload) for r in results) == 1
    assert store.get()["pendingAtomic"] == "100000"


def test_scheme_receives_server_extensions():
    received = []

    class ExtensionScheme(MockSignerScheme):
        def create_payment_payload(self, requirements, extensions=None):
            received.append(extensions)
            return super().create_payment_payload(requirements)

    client = guard(x402ClientSync().register(NETWORK, ExtensionScheme()), {}, require_observed_url=False)
    pr = challenge()
    pr.extensions = {"mockExtension": {"info": "approved"}}
    client.create_payment_payload(pr)
    assert received == [{"mockExtension": {"info": "approved"}}]


def test_unbound_unique_recovery_response_persists_authorization():
    store = MemoryStore()
    pr = challenge()
    qid = quote_id(pr.accepts[0], pr)
    store.reserve("unbound", "100000", 60000,
                  reservation={"quoteId": qid, "url": pr.resource.url, "payTo": PAYEE, "tofu": "settlement"},
                  check=lambda state: {"decision": "allow", "reasons": []})
    client = guard(x402ClientSync().register(NETWORK, MockSignerScheme()), {}, store=store, require_observed_url=False)
    payload = PaymentPayload(accepted=pr.accepts[0], resource=pr.resource, payload={"recovered": "external"})
    respond(client, payload, success=True)
    assert statuses(store) == ["spent"]
    assert store.get()["reservations"]["unbound"]["authorizationId"].startswith("auth:v2:")


def test_unbound_ambiguous_recovery_response_keeps_budget_held():
    store = MemoryStore()
    pr = challenge()
    for key in ("first", "second"):
        store.reserve(key, "100000", 60000,
                      reservation={"quoteId": quote_id(pr.accepts[0], pr), "url": pr.resource.url, "payTo": PAYEE},
                      check=lambda state: {"decision": "allow", "reasons": []})
    client = guard(x402ClientSync().register(NETWORK, MockSignerScheme()), {}, store=store, require_observed_url=False)
    payload = PaymentPayload(accepted=pr.accepts[0], resource=pr.resource, payload={"recovered": "external"})
    with pytest.raises(ValueError, match="ambiguous"):
        respond(client, payload, success=True)
    assert store.get()["pendingAtomic"] == "200000"


def test_reservation_key_conflict_is_atomic():
    store = MemoryStore()
    metadata = {"quoteId": "quote:mock", "url": "https://merchant.example/", "payTo": PAYEE}
    reserve = lambda: store.reserve("same-key", "100000", 60000, reservation=metadata, check=lambda state: {"decision": "allow", "reasons": []})
    assert reserve()["decision"] == "allow"
    assert reserve() == {"decision": "block", "reasons": ["reservation_conflict"]}
    assert store.get()["pendingAtomic"] == "100000"


@pytest.mark.parametrize("corruption", ["numeric-spend", "numeric-pending", "invalid-record", "underfunded-pending"])
def test_corrupt_ledger_fails_closed_before_reset_or_expiry(corruption):
    store = MemoryStore()
    store.reserve("key", "100000", 60000,
                  reservation={"quoteId": "quote:mock", "url": "https://merchant.example/", "payTo": PAYEE},
                  check=lambda state: {"decision": "allow", "reasons": []})
    with store.transaction() as state:
        state["day"] = "2000-01-01"
        if corruption == "numeric-spend":
            state["spentAtomic"] = 0
        elif corruption == "numeric-pending":
            state["pendingAtomic"] = 100000
        elif corruption == "invalid-record":
            state["reservations"]["key"]["status"] = "unknown"
        else:
            state["pendingAtomic"] = "0"
    before = store.get()
    signer = MockSignerScheme()
    client = guard(x402ClientSync().register(NETWORK, signer), {}, store=store, require_observed_url=False)
    with pytest.raises(Exception, match="check_error"):
        client.create_payment_payload(challenge())
    assert signer.signed == 0
    assert store.get() == before


def test_provider_nonce_replay_is_atomic(monkeypatch):
    import uuid
    from x402_warden.spec import requirement_digest
    monkeypatch.setattr(uuid, "uuid4", lambda: uuid.UUID(int=1))
    store = MemoryStore()

    def provider(url, req, challenge):
        return {"verdict": "allow", "url": url, "terms_digests": [requirement_digest(req)], "issuedAt": challenge["now"], "expiresAt": challenge["now"] + 60, "nonce": challenge["nonce"]}

    client = guard(x402ClientSync().register(NETWORK, MockSignerScheme()), {}, provider=provider, store=store, require_observed_url=False)
    client.create_payment_payload(challenge())
    with pytest.raises(Exception, match="provider_replay"):
        client.create_payment_payload(challenge("200000"))
    assert store.get()["pendingAtomic"] == "100000"

@pytest.mark.parametrize('code', ['before_verify_hook_error', 'before_settle_hook_error'])
def test_upstream_phase_signed_error_retains_capacity(sdk, code):
    from x402.schemas import SettleResponse
    client, signer, store = sdk
    guard(client, {'maxDailyUsd':'0.1'}, store=store, require_observed_url=False)
    payload = invoke(client, 'create_payment_payload', challenge())
    response = PaymentResponseContext(payment_payload=payload, requirements=payload.accepted,
        settle_response=SettleResponse(success=False,error_reason=code,transaction='',network=NETWORK))
    for _ in range(2):
        invoke(client, 'handle_payment_response', response)
    assert store.get()['pendingAtomic'] == '100000'
    assert next(iter(store.get()['reservations'].values()))['upstreamError']['code'] == code
    with pytest.raises(Exception,match='max_daily'):
        invoke(client, 'create_payment_payload', challenge())
    respond(client,payload,success=True,error=RuntimeError('advisory hook failed'))
    invoke(client, 'handle_payment_response', response)
    assert store.get()['spentAtomic'] == '100000'
    assert store.get()['pendingAtomic'] == '0'
