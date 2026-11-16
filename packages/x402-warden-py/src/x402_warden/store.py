"""Snapshot stores with atomic read/modify/write transactions."""
from __future__ import annotations

from contextlib import contextmanager
from copy import deepcopy
import errno
import json
import os
from pathlib import Path
import threading
import sys
import time
import uuid
from datetime import datetime, timezone

from .policy import atomic

def version(state):
    if type(state.get("schemaVersion", 1)) is not int or state.get("schemaVersion", 1) != 1:
        raise ValueError("unsupported ledger schemaVersion")
    state["schemaVersion"] = 1
    return state


MAX_TIMESTAMP = 2**53 - 1


def sample_clock(now=None):
    """Call only after acquiring the ledger transaction lock."""
    now = now() if callable(now) else now
    now = int(datetime.now(timezone.utc).timestamp() * 1000) if now is None else now
    if type(now) is not int or not 0 <= now <= MAX_TIMESTAMP:
        raise ValueError("invalid clock")
    return now


def active(reservation):
    return reservation["status"] in ("reserved", "uncertain", "unresolved")


def remove_hold(state, reservation):
    if active(reservation):
        bucket = "unresolvedAtomic" if reservation["status"] == "unresolved" else "pendingAtomic"
        state[bucket] = str(atomic(state.get(bucket, "0")) - atomic(reservation["amount"]))
    reservation.pop("reason", None)


def reconcile(state, now=None):
    """Carry signed/possibly signed holds across expiry and UTC days."""
    version(state)
    now = sample_clock(now)
    # Validate before day reset/expiry can discard evidence of corruption.
    pending = atomic(state.get("pendingAtomic", "0"))
    unresolved = atomic(state.get("unresolvedAtomic", "0"))
    atomic(state.get("spentAtomic", "0"))
    reservations = state.get("reservations", {})
    if not isinstance(reservations, dict):
        raise ValueError("invalid ledger reservations")
    held = unresolved_held = 0
    for key, reservation in reservations.items():
        if (not isinstance(reservation, dict) or reservation.get("key") != key
                or reservation.get("status") not in ("reserved", "uncertain", "unresolved", "spent", "released")
                or type(reservation.get("expiresAt")) is not int or not 0 <= reservation["expiresAt"] <= MAX_TIMESTAMP
                or not isinstance(reservation.get("quoteId"), str) or not reservation["quoteId"]
                or not isinstance(reservation.get("url"), str) or not isinstance(reservation.get("payTo"), str)
                or ("signatureState" in reservation and reservation["signatureState"] not in ("unsigned", "possible", "signed"))
                or ("releaseUnresolvedAfterExpiry" in reservation and type(reservation["releaseUnresolvedAfterExpiry"]) is not bool)):
            raise ValueError("invalid ledger reservation")
        cost = atomic(reservation.get("amount"))
        if reservation["status"] in ("reserved", "uncertain"):
            held += cost
        if reservation["status"] == "unresolved":
            unresolved_held += cost
    if pending < held:
        raise ValueError("ledger pending total below active reservations")
    if unresolved < unresolved_held:
        raise ValueError("ledger unresolved total below unresolved reservations")
    day = datetime.fromtimestamp(now / 1000, timezone.utc).date().isoformat()
    if "day" in state:
        ledger_day = state["day"]
        if (not isinstance(ledger_day, str) or len(ledger_day) != 10
                or datetime.strptime(ledger_day, "%Y-%m-%d").date().isoformat() != ledger_day
                or ledger_day > day):
            raise ValueError("invalid or backward ledger day")
    rollover = "day" in state and state["day"] < day
    if rollover:
        state["spentAtomic"] = "0"
    state["day"] = day
    state.setdefault("spentAtomic", "0")
    state.setdefault("pendingAtomic", "0")
    state.setdefault("unresolvedAtomic", "0")
    for reservation in state.get("reservations", {}).values():
        expiry = reservation["expiresAt"]
        if type(expiry) is not int or not 0 <= expiry <= MAX_TIMESTAMP:
            raise ValueError("invalid reservation expiry")
        pending = reservation["status"] in ("reserved", "uncertain")
        unsigned = reservation.get("signatureState") == "unsigned" and not reservation.get("authorizationId")
        unsafe_release = reservation.get("releaseUnresolvedAfterExpiry") is True and bool(reservation.get("authorizationId"))
        if active(reservation) and not reservation.get("cancelUnknown") and not reservation.get("authorizationError") and expiry <= now and (unsigned or unsafe_release):
            remove_hold(state, reservation)
            reservation["status"] = "released"
        elif pending and not unsigned and (rollover or expiry <= now):
            state["pendingAtomic"] = str(atomic(state["pendingAtomic"]) - atomic(reservation["amount"]))
            state["unresolvedAtomic"] = str(atomic(state["unresolvedAtomic"]) + atomic(reservation["amount"]))
            reservation["status"] = "unresolved"
            reservation["reason"] = "prior_day_unresolved" if rollover else "authorization_expired_unresolved"
    atomic(state["pendingAtomic"])
    state["providerNonces"] = {key: expiry for key, expiry in state.get("providerNonces", {}).items() if expiry > now}


def reconcile_reservations(store, now=None):
    with store.transaction() as state:
        reconcile(state, now)


def list_unresolved_reservations(store, now=None):
    """Reconcile under lock and return detached records for trusted inspection."""
    with store.transaction() as state:
        reconcile(state, now)
        return deepcopy([r for r in state.get("reservations", {}).values() if r["status"] == "unresolved" or r.get("cancelUnknown")])


def resolve_reservation(store, key_or_authorization_id, outcome, evidence, now=None):
    """Caller is the trust boundary; evidence must establish a final outcome."""
    if (outcome not in ("debited", "not_debited") or not isinstance(evidence, dict)
            or evidence.get("source") not in ("operator", "chain", "facilitator")
            or not isinstance(evidence.get("note"), str) or not evidence["note"].strip()
            or ("transaction" in evidence and not isinstance(evidence["transaction"], str))):
        raise ValueError("invalid resolution evidence")
    for field in ('resolvedBy', 'evidenceSource'):
        if field in evidence and (not isinstance(evidence[field], str) or not evidence[field].strip()):
            raise ValueError('invalid resolution provenance')
    if 'observedAt' in evidence and (type(evidence['observedAt']) is not int or not 0 <= evidence['observedAt'] <= sample_clock(now)):
        raise ValueError('invalid resolution observation time')
    with store.transaction() as state:
        at = sample_clock(now)
        reconcile(state, at)
        r = state.get("reservations", {}).get(key_or_authorization_id)
        if r is None:
            r = next((r for r in state.get("reservations", {}).values() if r.get("authorizationId") == key_or_authorization_id or r.get("legacyAuthorizationId") == key_or_authorization_id), None)
        if r is None:
            raise ValueError("unknown reservation")
        previous = r.get("resolution", {}).get("outcome", "debited" if r["status"] == "spent" else "not_debited" if r["status"] == "released" else None)
        if previous == outcome and not r.get("cancelUnknown"):
            return
        if previous == "debited" and outcome != "debited":
            raise ValueError("conflicting resolution")
        remove_hold(state, r)
        if outcome == "debited" and previous != "debited":
            state["spentAtomic"] = str(atomic(state["spentAtomic"]) + atomic(r["amount"]))
            if r.get("tofu") != "allowed":
                commit_observation(state, r)
        r["status"] = "spent" if outcome == "debited" else "released"
        r.pop('cancelUnknown', None)
        r.pop('reason', None)
        r["resolution"] = {**deepcopy(evidence), "outcome": outcome, "at": at,
            "resolvedBy": evidence.get('resolvedBy', 'unspecified:' + evidence['source']),
            "evidenceSource": evidence.get('evidenceSource', evidence['source']), "observedAt": evidence.get('observedAt', at)}
        r.setdefault("resolutions", []).append(deepcopy(r["resolution"]))


def late_resolution(r, at, transaction=None):
    if r.get('resolution', {}).get('outcome') != 'not_debited':
        return
    r['resolution'] = dict(outcome='debited',source='facilitator',note='Final positive settlement evidence',resolvedBy='facilitator',evidenceSource='settlement_receipt',observedAt=at,at=at)
    if transaction:
        r['resolution']['transaction'] = transaction
    r.setdefault('resolutions', []).append(deepcopy(r['resolution']))


def commit_observation(state, reservation):
    if reservation.get("tofu", "settlement") != "off":
        from .policy import origin
        state.setdefault("payToPins", {}).setdefault(reservation.get("observationKey", origin(reservation["url"])), reservation["payTo"])
    state.setdefault("prices", {})[reservation.get("priceKey", reservation["url"])] = reservation["amount"]


def record_payment_failure(store, key, failure, now=None):
    """A failure code never establishes a final no-debit outcome."""
    if failure.get('phase') not in ('verify', 'settle', 'cancel') or not isinstance(failure.get('code'), str) or not failure['code'].strip():
        raise ValueError('invalid payment failure')
    with store.transaction() as state:
        at = sample_clock(now)
        reconcile(state, at)
        r = state.get('reservations', {}).get(key)
        if r is None:
            r = next((r for r in state.get('reservations', {}).values() if r.get('authorizationId') == key or r.get('legacyAuthorizationId') == key), None)
        if r is None:
            raise ValueError('unknown reservation')
        if failure['phase'] == 'cancel':
            if not r.get('authorizationId'):
                raise ValueError('cancel requires authorization identity')
            r['cancelUnknown'] = True
            if r['status'] != 'spent':
                remove_hold(state,r)
                state['unresolvedAtomic'] = str(atomic(state['unresolvedAtomic']) + atomic(r['amount']))
                r['status'] = 'unresolved'
            r['reason'] = 'cancel_outcome_unknown'
        r['upstreamError'] = dict(failure, at=at)
        if active(r) and r['status'] != 'unresolved':
            r['status'] = 'uncertain'


def record_settlement(store, key_or_authorization_id, evidence, now=None):
    if evidence.get("final") is not True or type(evidence.get("success")) is not bool or (not evidence["success"] and evidence.get("transaction")):
        raise ValueError("nonfinal settlement evidence")
    with store.transaction() as state:
        at = sample_clock(now)
        reconcile(state, at)
        reservation = state.get("reservations", {}).get(key_or_authorization_id)
        if reservation is None:
            reservation = next((r for r in state.get("reservations", {}).values() if r.get("authorizationId") == key_or_authorization_id or r.get("legacyAuthorizationId") == key_or_authorization_id), None)
        if reservation is None:
            raise ValueError("unknown reservation")
        if reservation["status"] == "spent":
            return
        remove_hold(state, reservation)
        if evidence["success"]:
            late_resolution(reservation, at, evidence.get("transaction"))
            state["spentAtomic"] = str(atomic(state["spentAtomic"]) + atomic(reservation["amount"]))
            if reservation.get("tofu") != "allowed":
                commit_observation(state, reservation)
        reservation["status"] = "spent" if evidence["success"] else "released"


class MemoryStore:
    def __init__(self, state=None):
        self.lock = threading.RLock()
        self._state = deepcopy(state or {})

    def get(self):
        with self.lock:
            return version(deepcopy(self._state))

    def set(self, state):
        with self.lock:
            self._state = version(deepcopy(state))

    @contextmanager
    def transaction(self):
        with self.lock:
            state = self.get()
            yield state
            self.set(state)

    def reserve(self, key, amount, ttl, *, reservation, check, commit=None, now=None):
        """Reserve atomically; a callable ``now`` is sampled after taking the lock."""
        if type(ttl) is not int or ttl <= 0:
            raise ValueError("invalid TTL")
        atomic(amount)
        with self.transaction() as state:
            now = sample_clock(now)
            reconcile(state, now)
            if now + ttl > MAX_TIMESTAMP:
                raise ValueError("invalid TTL")
            reservations = state.setdefault("reservations", {})
            if key in reservations:
                return {"decision": "block", "reasons": ["reservation_conflict"]}
            decision = check(deepcopy(state))
            if (not isinstance(decision, dict) or decision.get("decision") not in ("allow", "block")
                    or not isinstance(decision.get("reasons"), list)):
                raise ValueError("invalid reserve check")
            if decision["decision"] == "block":
                return decision
            if commit is not None:
                commit(state)
            reservations[key] = {**deepcopy(reservation), "key": key, "amount": amount, "reservedAt": now, "expiresAt": now + ttl, "status": "reserved"}
            state["pendingAtomic"] = str(atomic(state["pendingAtomic"]) + atomic(amount))
            return {"decision": "allow", "reasons": []}


class FileStore(MemoryStore):
    """JSON store; sibling lock directory serializes processes, os.replace commits.

    Use one path per payer. Corrupt/truncated files raise instead of granting a
    fresh budget. Crash-held locks fail closed until an operator recovers them.
    """
    def __init__(self, path, lock_timeout_ms=5000, on_persistence_boundary=None):
        super().__init__()
        if type(lock_timeout_ms) is not int or lock_timeout_ms < 0:
            raise ValueError("invalid lock timeout")
        self.lock_timeout_ms = lock_timeout_ms
        self.on_persistence_boundary = on_persistence_boundary
        self.path = Path(path).resolve()
        self.path.parent.mkdir(parents=True, exist_ok=True)

    @contextmanager
    def _file_lock(self):
        with self.lock:
            lock_path = Path(str(self.path) + ".lock")
            started = time.monotonic()
            while True:
                try:
                    lock_path.mkdir()
                    break
                except OSError as error:
                    # Windows mkdir can see access denied during delete-pending
                    # rmdir by another holder. Never remove or steal that lock.
                    if not (isinstance(error, FileExistsError) or
                            (sys.platform == "win32" and error.errno in (errno.EACCES, errno.EPERM))):
                        raise
                    if (time.monotonic() - started) * 1000 >= self.lock_timeout_ms:
                        raise TimeoutError("store lock timeout")
                    time.sleep(0.01)
            try:
                yield
            finally:
                lock_path.rmdir()

    def _read(self):
        try:
            with self.path.open(encoding="utf-8") as handle:
                state = json.load(handle)
        except FileNotFoundError:
            return version({})
        if not isinstance(state, dict):
            raise ValueError("invalid durable state")
        return version(state)

    def _write(self, state):
        version(state)
        temporary = self.path.with_name(self.path.name + "." + uuid.uuid4().hex + ".tmp")
        try:
            with temporary.open("x", encoding="utf-8") as handle:
                json.dump(state, handle, ensure_ascii=True, allow_nan=False, separators=(",", ":"))
                handle.flush()
                os.fsync(handle.fileno())
            if self.on_persistence_boundary:
                self.on_persistence_boundary('temp_synced', deepcopy(state))
            os.replace(temporary, self.path)
            if self.on_persistence_boundary:
                self.on_persistence_boundary('renamed', deepcopy(state))
            if os.name != "nt":
                descriptor = os.open(self.path.parent, os.O_RDONLY)
                try:
                    os.fsync(descriptor)
                finally:
                    os.close(descriptor)
            if self.on_persistence_boundary:
                self.on_persistence_boundary('directory_synced', deepcopy(state))
        finally:
            temporary.unlink(missing_ok=True)

    def get(self):
        with self._file_lock():
            return self._read()

    def set(self, state):
        with self._file_lock():
            self._write(state)

    @contextmanager
    def transaction(self):
        with self._file_lock():
            state = self._read()
            yield state
            self._write(state)
