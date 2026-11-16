"""Semantics v3: evidence-based accounting, durable carry, and locked clocks."""
from contextlib import contextmanager
from datetime import datetime, timezone

import pytest
from x402 import x402Client, x402ClientSync

from x402_warden import FileStore, MemoryStore, evaluate, guard, list_unresolved_reservations, reconcile_reservations, record_settlement, resolve_reservation
from x402_warden.policy import normalize_url
from x402_warden.store import MAX_TIMESTAMP
from test_sdk import MockSignerScheme, NETWORK, PAYEE, challenge, invoke, respond, sdk

DAY = 86_400_000
MIDNIGHT = int(datetime(2026, 11, 12, tzinfo=timezone.utc).timestamp() * 1000)
START = MIDNIGHT - 60_000
ALLOW = lambda state: {"decision": "allow", "reasons": []}


def reserve(store, key="hold", *, signature="signed", bound=True, unsafe=False, ttl=120_000):
    metadata = {"quoteId": "quote:test", "url": "https://merchant.example/item",
                "payTo": PAYEE, "tofu": "settlement",
                "releaseUnresolvedAfterExpiry": unsafe}
    if signature is not None:
        metadata["signatureState"] = signature
    if bound:
        metadata["authorizationId"] = "auth:" + key
    store.reserve(key, "100000", ttl, reservation=metadata, check=ALLOW, now=START)


@pytest.fixture(params=[MemoryStore, FileStore])
def ledger(request, tmp_path):
    return request.param(tmp_path / "ledger.json") if request.param is FileStore else request.param()


@pytest.mark.parametrize("signature,bound", [("signed", True), ("possible", False),
                                            (None, False), ("unsigned", True)])
def test_rollover_carries_once_and_preserves_legacy_totals(ledger, signature, bound):
    ledger.set({"spentAtomic": "123", "pendingAtomic": "7", "unresolvedAtomic": "11"})
    reserve(ledger, signature=signature, bound=bound)
    assert ledger.get()["spentAtomic"] == "123"  # Undated initialization preserves spend.
    snapshots = []
    for day in (MIDNIGHT, MIDNIGHT + DAY, MIDNIGHT + 2 * DAY):
        snapshots.append(list_unresolved_reservations(ledger, day))
        state = ledger.get()
        assert (state["spentAtomic"], state["pendingAtomic"], state["unresolvedAtomic"]) == ("0", "7", "100011")
        assert state.get("prices", {}) == state.get("payToPins", {}) == {}
    assert snapshots[0] == snapshots[1] == snapshots[2]
    assert snapshots[0][0]["reason"] == "prior_day_unresolved"
    snapshots[0][0]["amount"] = "0"
    assert ledger.get()["reservations"]["hold"]["amount"] == "100000"


@pytest.mark.parametrize("outcome", ["debited", "not_debited"])
@pytest.mark.parametrize("by_auth", [False, True])
def test_resolution_and_late_debit_are_durable_and_idempotent(ledger, outcome, by_auth):
    reserve(ledger)
    list_unresolved_reservations(ledger, MIDNIGHT)
    key = "auth:hold" if by_auth else "hold"
    for _ in range(2):
        resolve_reservation(ledger, key, outcome, dict(source="operator",note="test final evidence"), MIDNIGHT)
    state = ledger.get()
    assert (state["pendingAtomic"], state["unresolvedAtomic"]) == ("0", "0")
    assert state["spentAtomic"] == ("100000" if outcome == "debited" else "0")
    assert bool(state.get("prices")) == (outcome == "debited")
    assert "reason" not in state["reservations"]["hold"]
    restarted = FileStore(ledger.path) if isinstance(ledger, FileStore) else MemoryStore(state)
    resolve_reservation(restarted, key, "debited", dict(source="operator",note="test final evidence"), MIDNIGHT)
    with pytest.raises(ValueError, match="conflicting resolution"):
        resolve_reservation(restarted, key, "not_debited", dict(source="operator",note="test final evidence"), MIDNIGHT)
    assert restarted.get()["spentAtomic"] == "100000"
    assert restarted.get()["reservations"]["hold"]["status"] == "spent"
    resolve_reservation(restarted, key, "debited", dict(source="operator",note="test final evidence"), MIDNIGHT + DAY)
    assert restarted.get()["spentAtomic"] == "0"  # Duplicate does not debit a second day.


@pytest.mark.parametrize("tofu", ["settlement", "allowed", "off"])
def test_resolution_pending_uses_original_observation_mode(ledger, tofu):
    reserve(ledger)
    with ledger.transaction() as state:
        state["reservations"]["hold"]["tofu"] = tofu
    resolve_reservation(ledger, "hold", "debited", dict(source="operator",note="test final evidence"), START)
    state = ledger.get()
    assert state["pendingAtomic"] == state["unresolvedAtomic"] == "0"
    assert bool(state.get("payToPins")) == (tofu == "settlement")
    assert bool(state.get("prices")) == (tofu != "allowed")


@pytest.mark.parametrize("unsafe", [False, True])
@pytest.mark.parametrize("signature,bound", [("signed", True), ("possible", False),
                                            (None, False), ("unsigned", False)])
def test_expiry_release_requires_unsigned_proof_or_bound_opt_in(ledger, unsafe, signature, bound):
    reserve(ledger, signature=signature, bound=bound, unsafe=unsafe, ttl=1_000)
    reconcile_reservations(ledger, START + 999)
    assert ledger.get()["pendingAtomic"] == "100000"
    reconcile_reservations(ledger, START + 1_000)
    state = ledger.get()
    released = signature == "unsigned" or (unsafe and bound)
    r = state["reservations"]["hold"]
    assert r["status"] == ("released" if released else "unresolved")
    assert state["pendingAtomic"] == "0"
    assert state["unresolvedAtomic"] == ("0" if released else "100000")
    if not released:
        assert r["reason"] == "authorization_expired_unresolved"
        reconcile_reservations(ledger, MIDNIGHT)
        assert ledger.get()["reservations"]["hold"]["reason"] == r["reason"]
    assert not state.get("prices") and not state.get("payToPins")


def test_unsigned_carries_in_pending_until_ttl(ledger):
    reserve(ledger, signature="unsigned", bound=False)
    assert list_unresolved_reservations(ledger, MIDNIGHT) == []
    assert ledger.get()["pendingAtomic"] == "100000"
    reconcile_reservations(ledger, MIDNIGHT + 60_000)
    assert ledger.get()["pendingAtomic"] == "0"


@pytest.mark.parametrize("unsafe", [False, True])
def test_guard_expiry_caps_candidate_pins_and_evidence(sdk, unsafe):
    client, signer, store = sdk
    clock = [START]
    signer.create_payment_payload = lambda requirements: {"authorization": {"from":"0x"+"33"*20,"to":requirements.pay_to,"value":requirements.amount,"nonce":"fixture","validBefore": str((START + 1_000) // 1000)}}
    guard(client, {"maxDailyUsd": "0.1", "releaseUnresolvedAfterExpiry": unsafe}, store=store, now=lambda: clock[0], require_observed_url=False)
    payload = invoke(client, "create_payment_payload", challenge())
    r = next(iter(store.get()["reservations"].values()))
    assert r["signatureState"] == "signed" and r["releaseUnresolvedAfterExpiry"] is unsafe
    clock[0] += 1_000
    records = list_unresolved_reservations(store, lambda: clock[0])
    if unsafe:
        assert records == []
        assert store.get()["pendingAtomic"] == store.get()["unresolvedAtomic"] == "0"
    else:
        assert len(records) == 1
        with pytest.raises(Exception, match="max_daily"):
            invoke(client, "create_payment_payload", challenge())
        # A second guard with no cap must still respect the unresolved candidate pin.
        other = guard(x402ClientSync().register(NETWORK, MockSignerScheme()), {}, store=store, now=lambda: clock[0], require_observed_url=False)
        changed = challenge()
        changed.accepts[0].pay_to = "0x" + "22" * 20
        with pytest.raises(Exception, match="payto_drift"):
            other.create_payment_payload(changed)
        respond(client, payload, success=False)
        assert len(list_unresolved_reservations(store, clock[0])) == 1
    respond(client, payload, success=True)
    respond(client, payload, success=True)
    state = store.get()
    assert state["unresolvedAtomic"] == state["pendingAtomic"] == "0"
    assert state["spentAtomic"] == "100000"
    assert "reason" not in next(iter(state["reservations"].values()))


def test_new_guard_cannot_weaken_prior_expiry_policy(sdk):
    client, signer, store = sdk
    clock = [START]
    signer.create_payment_payload = lambda requirements: {"authorization": {"from":"0x"+"33"*20,"to":requirements.pay_to,"value":requirements.amount,"nonce":"fixture","validBefore": str((START + 1_000) // 1000)}}
    guard(client, {}, store=store, now=lambda: clock[0], require_observed_url=False)
    invoke(client, "create_payment_payload", challenge())
    clock[0] += 1_000
    other = guard(x402ClientSync().register(NETWORK, MockSignerScheme()),
                  {"maxDailyUsd": "0.1", "releaseUnresolvedAfterExpiry": True}, store=store, now=lambda: clock[0], require_observed_url=False)
    with pytest.raises(Exception, match="max_daily"):
        other.create_payment_payload(challenge())
    assert store.get()["unresolvedAtomic"] == "100000"


def test_unknown_validity_never_expires_even_with_opt_in(sdk):
    client, _, store = sdk
    clock = [START]
    guard(client, {"releaseUnresolvedAfterExpiry": True}, store=store, now=lambda: clock[0], require_observed_url=False)
    invoke(client, "create_payment_payload", challenge())
    for clock[0] in (MIDNIGHT, MIDNIGHT + 10 * DAY):
        records = list_unresolved_reservations(store, clock[0])
        assert records[0]["expiresAt"] == MAX_TIMESTAMP
        assert store.get()["unresolvedAtomic"] == "100000"


@pytest.mark.parametrize("original,current", [("off", "settlement"), ("settlement", "off"), ("settlement", "allowed")])
def test_response_after_restart_commits_original_tofu_mode(sdk, original, current):
    client, _, store = sdk
    guard(client, {"tofu": original}, store=store, now=lambda: START, require_observed_url=False)
    payload = invoke(client, "create_payment_payload", challenge())
    restarted = guard(x402ClientSync().register(NETWORK, MockSignerScheme()), {"tofu": current}, store=store, now=lambda: MIDNIGHT, require_observed_url=False)
    respond(restarted, payload, success=True)
    state = store.get()
    assert bool(state.get("payToPins")) == (original != "off")
    assert state["prices"]["https://merchant.example/item"] == "100000"
    assert state["unresolvedAtomic"] == "0" and state["spentAtomic"] == "100000"


def test_unresolved_settlement_lookup_runs_before_next_budget_check(sdk):
    from x402.schemas import SettleResponse
    from x402.schemas.hooks import PaymentResponseContext
    client, _, store = sdk
    clock, receipts, lookups = [START], {}, []

    def evidence(reservation, payload):
        lookups.append(reservation["status"])
        return receipts.get(reservation["authorizationId"])

    guard(client, {"maxDailyUsd": "0.1"}, store=store, now=lambda: clock[0], settlement_evidence=evidence, require_observed_url=False)
    payload = invoke(client, "create_payment_payload", challenge())
    clock[0] = MIDNIGHT
    [r] = list_unresolved_reservations(store, clock[0])
    receipts[r["authorizationId"]] = PaymentResponseContext(payment_payload=payload, requirements=payload.accepted,
        settle_response=SettleResponse(success=True, transaction="tx", network=NETWORK))
    # Evidence consumes today's cap; the next UTC day resets that spend alone.
    with pytest.raises(Exception, match="max_daily"):
        invoke(client, "create_payment_payload", challenge())
    assert lookups == ["unresolved"] and store.get()["unresolvedAtomic"] == "0"
    clock[0] += DAY
    invoke(client, "create_payment_payload", challenge())
    assert store.get()["pendingAtomic"] == "100000"


def test_invalid_or_unknown_resolution_cannot_mutate_ledger(ledger):
    reserve(ledger)
    before = ledger.get()
    with pytest.raises(ValueError, match="invalid resolution"):
        resolve_reservation(ledger, "hold", "timeout", dict(source="operator",note="test final evidence"), MIDNIGHT)
    with pytest.raises(ValueError, match="unknown reservation"):
        resolve_reservation(ledger, "unknown", "not_debited", dict(source="operator",note="test final evidence"), MIDNIGHT)
    assert ledger.get() == before


@pytest.mark.parametrize("client_type", [x402ClientSync, x402Client])
def test_midnight_during_signing_preserves_unresolved_bucket(client_type):
    store, clock = MemoryStore(), [START]

    class Slow(MockSignerScheme):
        def create_payment_payload(self, requirements):
            r = next(iter(store.get()["reservations"].values()))
            assert r["signatureState"] == "possible" and r["expiresAt"] == MAX_TIMESTAMP
            clock[0] = MIDNIGHT
            assert len(list_unresolved_reservations(store, clock[0])) == 1
            return super().create_payment_payload(requirements)

    client = guard(client_type().register(NETWORK, Slow()), {"maxDailyUsd": "0.1"}, store=store, now=lambda: clock[0], require_observed_url=False)
    payload = invoke(client, "create_payment_payload", challenge())
    state = store.get()
    r = next(iter(state["reservations"].values()))
    assert r["signatureState"] == "signed" and r["status"] == "unresolved"
    assert state["pendingAtomic"] == "0" and state["unresolvedAtomic"] == "100000"
    respond(client, payload, success=True)
    assert store.get()["unresolvedAtomic"] == "0" and store.get()["spentAtomic"] == "100000"


APIS = [lambda s, t: reconcile_reservations(s, t), lambda s, t: list_unresolved_reservations(s, t),
        lambda s, t: record_settlement(s, "hold", {"final": True, "success": True}, t),
        lambda s, t: resolve_reservation(s, "hold", "not_debited", dict(source="operator",note="test final evidence"), t)]


@pytest.mark.parametrize("api", APIS, ids=["reconcile", "list", "record", "resolve"])
@pytest.mark.parametrize("store_type", [MemoryStore, FileStore])
def test_evidence_api_clocks_are_sampled_inside_lock(tmp_path, api, store_type):
    class Locked(store_type):
        locked = False

        @contextmanager
        def transaction(self):
            with super().transaction() as state:
                self.locked = True
                try:
                    yield state
                finally:
                    self.locked = False

    store = Locked(tmp_path / "ledger.json") if store_type is FileStore else Locked()
    reserve(store)
    calls = []

    def clock():
        calls.append(store.locked)
        return MIDNIGHT

    api(store, clock)
    assert calls == [True]


@pytest.mark.parametrize("api", APIS, ids=["reconcile", "list", "record", "resolve"])
def test_stale_evidence_snapshot_rolls_back(ledger, api):
    reserve(ledger)
    reconcile_reservations(ledger, MIDNIGHT)
    before = ledger.get()
    with pytest.raises(ValueError, match="backward ledger day"):
        api(ledger, START)
    assert ledger.get() == before


@pytest.mark.parametrize("bad_day", [None, 20261112, "2026-11-31", "2026-1-01", "garbage"])
def test_invalid_ledger_day_fails_before_any_mutation(ledger, bad_day):
    ledger.set({"day": bad_day, "spentAtomic": "123", "pendingAtomic": "456"})
    before = ledger.get()
    with pytest.raises((ValueError, TypeError)):
        reconcile_reservations(ledger, MIDNIGHT)
    assert ledger.get() == before


@pytest.mark.parametrize("mutation", [{"unresolvedAtomic": 10}, {"unresolvedAtomic": "99999"},
                                     {"signatureState": "invalid"}, {"releaseUnresolvedAfterExpiry": 1}])
def test_corrupt_unresolved_ledger_rolls_back(ledger, mutation):
    reserve(ledger)
    reconcile_reservations(ledger, MIDNIGHT)
    with ledger.transaction() as state:
        for key, value in mutation.items():
            if key == "unresolvedAtomic":
                state[key] = value
            else:
                state["reservations"]["hold"][key] = value
    before = ledger.get()
    with pytest.raises(ValueError):
        reconcile_reservations(ledger, MIDNIGHT + DAY)
    assert ledger.get() == before


def test_backward_guard_clock_blocks_before_signing(sdk):
    client, signer, store = sdk
    store.set({"day": "2026-11-12", "spentAtomic": "123"})
    guard(client, {}, store=store, now=lambda: START, require_observed_url=False)
    before = store.get()
    with pytest.raises(Exception, match="check_error"):
        invoke(client, "create_payment_payload", challenge())
    assert signer.signed == 0 and store.get() == before


@pytest.mark.parametrize("bad", [None, 0, 1, "true", [], {}])
def test_expiry_policy_flag_requires_json_boolean(bad):
    pr = challenge()
    assert evaluate({"releaseUnresolvedAfterExpiry": bad}, {}, pr.accepts[0], pr)["reasons"] == ["check_error"]


@pytest.mark.parametrize("url,expected", [("http://1.2.65535/", "http://1.2.255.255/"),
                                       ("http://0xffffffff/", "http://255.255.255.255/"),
                                       ("http://0127.0.0.1/", "http://87.0.0.1/"),
                                       ("http://0X7F.01/", "http://127.0.0.1/"),
                                       ("http://0x/", "http://0.0.0.0/")])
def test_numeric_ipv4_radix_and_final_component_expansion(url, expected):
    assert normalize_url(url) == expected


@pytest.mark.parametrize("host", ["1.2.65536", "256.1", "4294967296", "1.2.3.4.5", "1..2", "1.09", "example.09"])
def test_invalid_numeric_host_never_falls_back_to_dns(host):
    with pytest.raises(ValueError):
        normalize_url("https://" + host + "/")
