"""Official SDK hooks and boundaries for abort, recovery and observer ordering."""
from __future__ import annotations

from contextvars import ContextVar
from copy import deepcopy
from dataclasses import dataclass
from datetime import datetime, timezone
from functools import wraps
import inspect
import re
import sys
import uuid

from ._freeze import freeze
from .reasons import block_message

from .policy import (amount, as_dict, authorization_id, legacy_authorization_id, authorization_error, intent_id, effective_requirements,
                     evaluate, normalize_url, origin, quote_id, requirement_digest,
                     safe_integer, bound_url, receipt_trusted)
from .store import (MAX_TIMESTAMP, MemoryStore, active, commit_observation, reconcile,
                    record_settlement, remove_hold, late_resolution)


def _block(*, reason):
    from x402.schemas.hooks import AbortResult
    return AbortResult(reason=block_message(reason))


class ProviderValidationError(ValueError):
    """Invalid provider output is always fail-closed."""


def audit_expiry(result, challenge, url, req):
    if not isinstance(result, dict) or result.get("verdict") not in ("allow", "caution", "block"):
        raise ProviderValidationError("provider_invalid")
    digests = result.get("terms_digests")
    if not isinstance(digests, list) or requirement_digest(req) not in digests:
        raise ProviderValidationError("provider_terms_mismatch")
    if result.get("url") != url:
        raise ProviderValidationError("provider_url_mismatch")
    issued, expires, now = result.get("issuedAt"), result.get("expiresAt"), challenge["now"]
    max_age = challenge.get("maxAgeSeconds")
    if not safe_integer(issued) or issued > now:
        raise ProviderValidationError("provider_stale")
    if max_age is not None and not safe_integer(max_age, 1):
        raise ProviderValidationError("provider_stale")
    if "expiresAt" not in result and max_age is None:
        raise ProviderValidationError("provider_stale")
    if "expiresAt" in result and (not safe_integer(expires) or expires <= issued):
        raise ProviderValidationError("provider_stale")
    expiry = min(expires if expires is not None else MAX_TIMESTAMP, issued + max_age if max_age is not None else MAX_TIMESTAMP)
    if expiry <= now or expiry * 1000 > MAX_TIMESTAMP:
        raise ProviderValidationError("provider_stale")
    if not isinstance(result.get("nonce"), str) or result["nonce"] != challenge["nonce"]:
        raise ProviderValidationError("provider_nonce_mismatch")
    return int(expiry * 1000)


@dataclass
class _Attempt:
    key: str | None = None
    req: dict | None = None
    payment_required: object = None
    quote: str | None = None
    signing: bool = False
    produced: bool = False
    failed: bool = False
    selected: object = None
    observed: str | None = None


def guard(client, policy, *, provider=None, store=None, on_provider_error="block",
          request_url=None, observed_urls=None, require_observed_url=True,
          provider_max_age_seconds=None, now=None, on_diagnostic=None,
          settlement_evidence=None, url_binding="path"):
    """Return the same official sync/async client with payment policy installed.

    A provider exposes audit(url, requirements, challenge) and returns a bound,
    fresh audit. Sync clients require sync providers. Stores must implement
    transaction() and reserve(). ``now`` returns epoch milliseconds; reserve()
    must sample the passed clock callable inside its locked transaction.
    """
    from x402.schemas.hooks import AbortResult

    if url_binding not in ("origin", "path", "exact"):
        raise ValueError("invalid url_binding")
    if on_provider_error not in ("allow", "block"):
        raise ValueError("on_provider_error must be block or allow")
    if getattr(client, "_x402_warden_guarded", False):
        raise ValueError("client already guarded")
    # Signing-boundary proxies require the official SDK registry contract.
    # Reject incomplete clients before installing any hooks or wrappers.
    methods = ("create_payment_payload", "handle_payment_response", "register", "register_v1",
               "on_before_payment_creation", "on_after_payment_creation",
               "on_payment_creation_failure", "on_payment_response")
    if not all(callable(getattr(client, name, None)) for name in methods):
        raise TypeError("unsupported client: missing SDK methods")
    for name in ("_schemes", "_schemes_v1"):
        mappings = getattr(client, name, None)
        if not isinstance(mappings, dict) or not all(
                isinstance(schemes, dict) and all(callable(getattr(scheme, "create_payment_payload", None))
                                                for scheme in schemes.values())
                for schemes in mappings.values()):
            raise TypeError("unsupported client: invalid SDK scheme registry")
    store = store if store is not None else MemoryStore()
    if not all(callable(getattr(store, name, None)) for name in ("transaction", "reserve")):
        raise TypeError("store must provide atomic transaction() and reserve()")
    policy = deepcopy(policy)
    now = now or (lambda: int(datetime.now(timezone.utc).timestamp() * 1000))
    attempt = ContextVar("x402_warden_attempt", default=None)
    original_create = client.create_payment_payload
    is_async = inspect.iscoroutinefunction(original_create)
    created_payloads = {}
    response_attempt = ContextVar("x402_warden_response", default=None)

    def diagnostic(code, message, key=None, outcome="warn"):
        d = {"code": code, "outcome": outcome, "message": message}
        if key is not None:
            d["reservationKey"] = key
        try:
            if on_diagnostic is not None:
                on_diagnostic(d)
            else:
                print(f"[x402-warden:{code}] {message}", file=sys.stderr)
        except Exception:
            pass  # Logging cannot change accounting or authorize a refund.

    def pending_evidence():
        return [r for r in store.get().get("reservations", {}).values()
                if active(r) and r.get("authorizationId")]

    def apply_evidence(r, ctx):
        if ctx is not None:
            if authorization_id(ctx.payment_payload) != r["authorizationId"] and legacy_authorization_id(ctx.payment_payload) not in (r["authorizationId"],r.get("legacyAuthorizationId")):
                raise ValueError("settlement evidence authorization mismatch")
            response(ctx)

    def check(state, req, observed, payment_required):
        # A changed quote cannot prove safety without an established intent.
        if any(r.get('cancelUnknown') and (not r.get('intentId') or r['intentId'] == intent_id(req) or r['quoteId'] == quote_id(req)) for r in state.get('reservations', {}).values()):
            return dict(decision='block',reasons=['cancel_outcome_unknown'])
        # Legacy recognized EVM signatures have an EVM payee and finite expiry;
        # opaque whole-wire identities use MAX_TIMESTAMP.
        if any(active(r) and re.fullmatch(r'0x[0-9a-f]{40}',r['payTo'],re.I) and r['expiresAt']<MAX_TIMESTAMP and r.get('authorizationId','').startswith('auth:v2:') and not r.get('approvedTerms') and not r.get('identityObserved') and r['url']==normalize_url(req['resource']) and r['payTo'].lower()==req['payTo'].lower() and r['amount']==str(amount(req)) for r in state.get('reservations',{}).values()):
            return dict(decision='block',reasons=['authorization_identity_unavailable'])
        snapshot = deepcopy(state)
        pins = snapshot.setdefault("payToPins", {})
        for r in state.get("reservations", {}).values():
            if active(r):
                pins.setdefault(r.get("observationKey", origin(r["url"])), r["payTo"])
        return evaluate(policy, snapshot, req, payment_required, observed, now() // 1000, url_binding=url_binding)

    def prepare(ctx):
        freeze(ctx)
        req = effective_requirements(ctx.selected_requirements, ctx.payment_required)
        captured = observed_urls.get(ctx) if observed_urls is not None else None
        configured = request_url(ctx) if callable(request_url) else request_url
        sources = [getattr(ctx, "request_url", None), captured, configured]
        observed = next((u for u in sources if u is not None), None)
        if require_observed_url and observed is None:
            return _block(reason="resource_url_missing")
        if any(u is not None and origin(u) != origin(observed) for u in sources):
            return _block(reason="resource_origin_mismatch")
        with store.transaction() as state:
            reconcile(state, now())
            decision = check(state, req, observed, ctx.payment_required)
        if decision["decision"] == "block":
            return _block(reason=",".join(decision["reasons"]))
        max_age = provider_max_age_seconds if provider_max_age_seconds is not None else getattr(provider, "max_age_seconds", None)
        challenge = {"nonce": str(uuid.uuid4()), "now": now() // 1000, "maxAgeSeconds": max_age}
        return req, observed, challenge

    def reserve(ctx, req, observed, challenge, audit):
        url = normalize_url(req["resource"])
        expiry = None
        if audit is not None:
            expiry = audit_expiry(audit, {**challenge, "now": now() // 1000}, url, req)
            if audit["verdict"] == "block":
                return _block(reason="provider_block")
        current = attempt.get()
        if current is None or current.key is not None:
            return _block(reason="check_error")
        qid = quote_id(ctx.selected_requirements, ctx.payment_required)
        key = qid + ":" + str(uuid.uuid4())
        reservation = {"quoteId": qid, "intentId": intent_id(req), "approvedTerms":deepcopy(req), "authorizationLimitSeconds":policy.get("maxAuthorizationSeconds",300), "url": url, "observationKey":bound_url(url,url_binding), "priceKey":url if url_binding == "origin" else bound_url(url,url_binding), "payTo": req["payTo"], "tofu": policy.get("tofu", "settlement"),
                       "signatureState": "unsigned", "releaseUnresolvedAfterExpiry": policy.get("releaseUnresolvedAfterExpiry", False)}

        def final_check(state):
            decision = check(state, req, observed, ctx.payment_required)
            if decision["decision"] == "block":
                return decision
            if audit is not None:
                try:
                    audit_expiry(audit, {**challenge, "now": now() // 1000}, url, req)
                except ProviderValidationError as error:
                    return {"decision": "block", "reasons": [str(error)]}
                if challenge["nonce"] in state.get("providerNonces", {}):
                    return {"decision": "block", "reasons": ["provider_replay"]}
            return decision

        def commit(state):
            if audit is not None:
                state.setdefault("providerNonces", {})[challenge["nonce"]] = expiry
            if policy.get("tofu") == "allowed":
                commit_observation(state, {**reservation, "amount": str(amount(req))})

        decision = store.reserve(key, str(amount(req)), req["maxTimeoutSeconds"] * 1000,
                                 reservation=reservation, check=final_check, commit=commit, now=now)
        if decision["decision"] == "block":
            return _block(reason=",".join(decision["reasons"]))
        current.key, current.req, current.quote = key, req, qid
        current.payment_required = ctx.payment_required
        current.selected, current.observed = ctx.selected_requirements, observed

    def provider_call(req, challenge):
        return getattr(provider, "audit", provider)(normalize_url(req["resource"]), deepcopy(req), freeze(deepcopy(challenge)))

    def aborted(error):
        reason = str(error) if isinstance(error, ProviderValidationError) and str(error).startswith("provider_") else "check_error"
        return _block(reason=reason)

    def before(ctx):
        try:
            freeze(ctx)
            if settlement_evidence is not None:
                for r in pending_evidence():
                    evidence = settlement_evidence(deepcopy(r), created_payloads.get(r["authorizationId"]))
                    if inspect.isawaitable(evidence):
                        if inspect.iscoroutine(evidence):
                            evidence.close()
                        raise TypeError("async evidence requires async client")
                    apply_evidence(r, evidence)
            prepared = prepare(ctx)
            if isinstance(prepared, AbortResult):
                return prepared
            req, observed, challenge = prepared
            audit = None
            if provider is not None:
                try:
                    audit = provider_call(req, challenge)
                    if inspect.isawaitable(audit):
                        if inspect.iscoroutine(audit):
                            audit.close()
                        raise ProviderValidationError("provider_error")
                    if audit is None:
                        raise ProviderValidationError("provider_invalid")
                except Exception as error:
                    if isinstance(error, ProviderValidationError):
                        raise
                    if on_provider_error != "allow":
                        return _block(reason="provider_error")
            return reserve(ctx, req, observed, challenge, audit)
        except Exception as error:
            return aborted(error)

    async def before_async(ctx):
        try:
            freeze(ctx)
            if settlement_evidence is not None:
                for r in pending_evidence():
                    evidence = settlement_evidence(deepcopy(r), created_payloads.get(r["authorizationId"]))
                    if inspect.isawaitable(evidence):
                        evidence = await evidence
                    apply_evidence(r, evidence)
            prepared = prepare(ctx)
            if isinstance(prepared, AbortResult):
                return prepared
            req, observed, challenge = prepared
            audit = None
            if provider is not None:
                try:
                    audit = provider_call(req, challenge)
                    if inspect.isawaitable(audit):
                        audit = await audit
                    if audit is None:
                        raise ProviderValidationError("provider_invalid")
                except Exception as error:
                    if isinstance(error, ProviderValidationError):
                        raise
                    if on_provider_error != "allow":
                        return _block(reason="provider_error")
            return reserve(ctx, req, observed, challenge, audit)
        except Exception as error:
            return aborted(error)

    def bind(payload, current):
        freeze(payload)
        if current.key is None:
            # Recovery of an earlier hook failure must not bypass policy.
            raise ValueError("unreserved recovered authorization")
        aid = authorization_id(payload)
        invalid = None
        with store.transaction() as state:
            at = now()
            reconcile(state, at)
            r = state["reservations"][current.key]
            if not active(r):
                raise ValueError("inactive reservation")
            if r.get("authorizationId") not in (None, aid):
                raise ValueError("authorization mutated")
            invalid=authorization_error(payload,r.get('approvedTerms',current.req),r.get('reservedAt',at),r.get('authorizationLimitSeconds',policy.get('maxAuthorizationSeconds',300)))
            duplicate=next((other for other in state['reservations'].values() if other['key']!=r['key'] and (other.get('authorizationId') in (aid,legacy_authorization_id(payload)) or other.get('legacyAuthorizationId')==legacy_authorization_id(payload))),None)
            if invalid:
                r.update(authorizationId=aid,signatureState='signed',authorizationError=invalid,expiresAt=MAX_TIMESTAMP)
                if r['status']!='unresolved':r['status']='uncertain'
            elif duplicate:
                remove_hold(state,r)
                r.update(status='released',signatureState='signed',duplicateOf=duplicate['key'])
                invalid='authorization replay'
            else:
                r["authorizationId"], r["signatureState"] = aid, "signed"
                if r["status"] != "unresolved":
                    r["status"] = "uncertain"
                created_payloads[aid] = payload
                r['expiresAt']=MAX_TIMESTAMP
                body=as_dict(payload).get('payload',{})
                a=body.get('authorization',body.get('permit2Authorization'))
                if isinstance(a,dict):
                    r['expiresAt']=max(at,int(a.get('validBefore',a.get('deadline')))*1000)
        # Persist identity and occupied capacity before rejecting a created signature.
        if invalid:
            raise ValueError(invalid)

    def after(ctx):
        current = attempt.get()
        if current is None:
            raise ValueError("missing creation boundary")
        current.produced = True
        # The official SDK enriches extensions after all after-hooks. The public
        # wrapper is the final observation: bind/freeze exactly once after that
        # trusted enrichment and before exposing the wire payload.
        with store.transaction() as state:
            at = now()
            reconcile(state, at)
            r = state["reservations"][current.key]
            if r["status"] != "unresolved":
                r["status"] = "uncertain"
            r["signatureState"], r["expiresAt"] = "possible", MAX_TIMESTAMP

    def failure(ctx):
        # A later RecoveredPayloadResult may still return an authorization.
        current = attempt.get()
        if current is not None:
            current.failed = True

    def no_recovery(current):
        try:
            from x402.hook_adapters import get_labeled_client_hooks
            hooks = get_labeled_client_hooks("on_payment_creation_failure", client,
                                            getattr(current.payment_required, "x402_version", 2),
                                            current.selected, getattr(current.payment_required, "extensions", None))
            return len(hooks) == 1 and hooks[0][1] is failure
        except ImportError:
            # 2.20 has only manual creation-failure hooks; extension enrichment
            # is outside the generator and cannot recover signing failures.
            hooks = getattr(client, "_on_payment_creation_failure_hooks", None)
            return isinstance(hooks, list) and hooks == [failure]
        except Exception:
            return False

    def failed(current):
        if current.key is None:
            return
        with store.transaction() as state:
            # Do not expire a reservation while a signing exit is being resolved.
            r = state["reservations"][current.key]
            if active(r):
                unsigned = ("authorizationId" not in r and not current.produced
                            and (not current.signing or (current.failed and no_recovery(current))))
                if not unsigned:
                    if r["status"] != "unresolved":
                        r["status"] = "uncertain"
                    r["signatureState"] = "signed" if r.get("authorizationId") else "possible"
                    if "authorizationId" not in r:
                        r["expiresAt"] = MAX_TIMESTAMP
                else:
                    remove_hold(state, r)
                    r["status"] = "released"

    def response(ctx):
        aid = authorization_id(ctx.payment_payload)
        transport = observed_urls.response(ctx.payment_payload) if observed_urls is not None else {}
        status = getattr(ctx, "status", None)
        status = transport.get("status") if status is None else status
        size = getattr(ctx, "body_bytes", None)
        size = transport.get("bodyBytes") if size is None else size
        warnings = []
        with store.transaction() as state:
            at = now()
            reconcile(state, at)
            r = next((r for r in state.get("reservations", {}).values() if r.get("authorizationId") in (aid,legacy_authorization_id(ctx.payment_payload)) or r.get("legacyAuthorizationId")==legacy_authorization_id(ctx.payment_payload)), None)
            if r is None:
                pr = as_dict(ctx.payment_required) if ctx.payment_required is not None else {"resource": as_dict(ctx.payment_payload).get("resource")}
                try:
                    qid = quote_id(ctx.requirements, pr)
                except (ValueError, TypeError, AttributeError) as error:
                    raise ValueError("unmatched payment response") from error
                matches = [candidate for candidate in state.get("reservations", {}).values()
                           if candidate["quoteId"] == qid and active(candidate) and "authorizationId" not in candidate]
                if len(matches) > 1:
                    raise ValueError("ambiguous payment response")
                if matches:
                    r = matches[0]
                    r["authorizationId"] = aid
                    r["signatureState"] = "signed"
                    # A recovered payload may have bypassed creation observers.
                    # No receipt proves validity when success is absent.
                    r["expiresAt"] = MAX_TIMESTAMP
            if r is None:
                raise ValueError("unmatched or mutated payment response")
            if r.get('authorizationId') and r['authorizationId']!=aid:
                r['legacyAuthorizationId']=r['authorizationId']
            r['authorizationId']=aid
            if not r.get('approvedTerms'):r['identityObserved']=True
            if not r.get('intentId') and r.get('approvedTerms'):
                try:
                    # Only saved, quote-bound approved terms establish legacy intent.
                    approved = r['approvedTerms']
                    if quote_id(approved) == r['quoteId'] and not authorization_error(ctx.payment_payload,approved,r.get('reservedAt',at),r.get('authorizationLimitSeconds',300)):
                        r['intentId'] = intent_id(approved)
                except (ValueError, TypeError, KeyError, AttributeError):
                    pass  # Unestablished intent keeps cancellation checks fail closed.
            settle = ctx.settle_response
            success = (settle.get("success") if isinstance(settle, dict) else getattr(settle, "success", None)) is True
            transaction = settle.get("transaction") if isinstance(settle, dict) else getattr(settle, "transaction", None)
            error_reason = settle.get("errorReason") if isinstance(settle, dict) else getattr(settle, "error_reason", None)
            payment_required = getattr(ctx, "payment_required", None)
            pr_error = payment_required.get("error") if isinstance(payment_required, dict) else getattr(payment_required, "error", None)
            upstream_code = error_reason or pr_error
            if upstream_code in ("before_verify_hook_error", "before_settle_hook_error"):
                r["upstreamError"] = dict(code=upstream_code, phase="verify" if upstream_code == "before_verify_hook_error" else "settle", at=at)
                warnings.append((upstream_code, "Upstream hook failed after signing; final evidence is required to release capacity."))
            if status == 402 or payment_required is not None:
                warnings.append(("payment_reasked", "Server requested payment again; budget remains occupied."))
            if error_reason == "settlement_pending" or pr_error == "settlement_pending":
                warnings.append(("settlement_pending", "Settlement is pending; payment and delivery remain uncertain."))
            if status is not None and 200 <= status < 300 and size == 0:
                warnings.append(("paid_empty", "Paid response has an empty body; settlement does not prove useful delivery."))
            trusted = receipt_trusted(transaction, r.get("approvedTerms", {}).get("network", as_dict(ctx.requirements).get("network")))
            if success and not trusted:
                warnings.append(("receipt_unverified", "Successful receipt debited; transaction format is unverified, so no observations are learned."))
            if success and isinstance(transaction, str) and transaction:
                sid = str(as_dict(ctx.requirements).get("network", "")) + ":" + transaction
                if r.get("settlementId") != sid and any(other["key"] != r["key"] and other.get("settlementId") == sid for other in state["reservations"].values()):
                    warnings.append(("settlement_replay", "Transaction reported for another authorization; no budget is restored."))
                r["settlementId"] = sid
            if r["status"] == "spent":
                pass
            elif success:
                late_resolution(r, at, transaction if isinstance(transaction, str) else None)
                remove_hold(state, r)
                state["spentAtomic"] = str(int(state["spentAtomic"]) + int(r["amount"]))
                r["status"] = "spent"
                if trusted and r.get("tofu") != "allowed":
                    commit_observation(state, r)
            elif r["status"] in ("reserved", "uncertain"):
                r["status"] = "uncertain"
            key = r["key"]
        for code, message in warnings:
            diagnostic(code, message, key, "warn" if success else "uncertain")
        return None

    def response_hook(ctx):
        marker = response_attempt.get()
        if marker is not None and marker["ctx"] is ctx:
            marker["reached"] = True
            return None  # Dispatch-boundary accounting already ran.
        return response(ctx)

    # The SDK runs the scheme after all before hooks. A per-client proxy checks
    # the approved full quote immediately before the signing boundary. It also
    # distinguishes an abort before signing from ambiguous signing failures.
    class CheckedScheme:
        def __init__(self, scheme):
            self._scheme = scheme

        def __getattr__(self, name):
            return getattr(self._scheme, name)

        def create_payment_payload(self, requirements, extensions=None, context=None, **kwargs):
            current = attempt.get()
            if current is None or current.key is None or current.quote != quote_id(requirements, current.payment_required):
                raise ValueError("approved quote mutated before signing")
            with store.transaction() as state:
                reconcile(state, now())
                r = state["reservations"][current.key]
                if not active(r):
                    raise ValueError("inactive signing reservation")
                snapshot = deepcopy(state)
                bucket = "unresolvedAtomic" if r["status"] == "unresolved" else "pendingAtomic"
                snapshot[bucket] = str(int(snapshot[bucket]) - int(r["amount"]))
                decision = check(snapshot, effective_requirements(requirements, current.payment_required), current.observed, current.payment_required)
                if decision["decision"] == "block":
                    raise ValueError(block_message(",".join(decision["reasons"])))
                r["expiresAt"] = MAX_TIMESTAMP
                r["signatureState"] = "possible"
            current.signing = True
            method = self._scheme.create_payment_payload
            parameters = inspect.signature(method).parameters
            if "extensions" in parameters:
                kwargs["extensions"] = extensions
            if "context" in parameters:
                kwargs["context"] = context
            result = method(requirements, **kwargs)
            if inspect.isawaitable(result):
                async def produced():
                    value = await result
                    current.produced = True
                    return value
                return produced()
            current.produced = True
            return result

    # There is no public signing-boundary hook in 2.20+. Keep this dependency
    # explicit and exercise it against both the floor and latest official SDK.
    for name in ("_schemes", "_schemes_v1"):
        mappings = getattr(client, name)
        setattr(client, name, {network: {scheme: CheckedScheme(value) for scheme, value in schemes.items()} for network, schemes in mappings.items()})
    for name in ("register", "register_v1"):
        original_register = getattr(client, name)

        def register(network, scheme, _register=original_register):
            return _register(network, CheckedScheme(scheme))

        setattr(client, name, register)

    @wraps(original_create)
    def create(*args, **kwargs):
        current = _Attempt()
        token = attempt.set(current)
        try:
            payload = freeze(original_create(*args, **kwargs))
            bind(payload, current)
            return payload
        except BaseException:
            failed(current)
            raise
        finally:
            attempt.reset(token)

    @wraps(original_create)
    async def create_async(*args, **kwargs):
        current = _Attempt()
        token = attempt.set(current)
        try:
            payload = freeze(await original_create(*args, **kwargs))
            bind(payload, current)
            return payload
        except BaseException:
            failed(current)
            raise
        finally:
            attempt.reset(token)

    client.on_before_payment_creation(before_async if is_async else before)
    client.on_after_payment_creation(after)
    client.on_payment_creation_failure(failure)
    response_hooks = getattr(client, "_payment_response_hooks", None)
    response_count = len(response_hooks) if isinstance(response_hooks, list) else None
    client.on_payment_response(response_hook)
    registered_response = response_hooks[response_count] if response_count is not None else None
    # An earlier observer may return RecoveredResponseResult and skip remaining
    # hooks. Account first at the public dispatch boundary; the registered hook
    # is idempotent when the SDK reaches it again.
    original_response = client.handle_payment_response
    if is_async:
        @wraps(original_response)
        async def dispatch_async(ctx):
            response(ctx)
            marker = {"ctx": ctx, "reached": False}
            token = response_attempt.set(marker)
            try:
                return await original_response(ctx)
            finally:
                response_attempt.reset(token)
                if not marker["reached"]:
                    diagnostic("response_hook_preempted", "Earlier response hook skipped the guard observer; accounting ran at dispatch. Register the guard first.")
    else:
        @wraps(original_response)
        def dispatch(ctx):
            response(ctx)
            marker = {"ctx": ctx, "reached": False}
            token = response_attempt.set(marker)
            try:
                return original_response(ctx)
            finally:
                response_attempt.reset(token)
                if not marker["reached"]:
                    diagnostic("response_hook_preempted", "Earlier response hook skipped the guard observer; accounting ran at dispatch. Register the guard first.")
    try:
        client.handle_payment_response = dispatch_async if is_async else dispatch
    except (AttributeError, TypeError):
        if isinstance(response_hooks, list) and registered_response in response_hooks:
            index = response_hooks.index(registered_response)
            if index > 0:
                response_hooks.insert(0, response_hooks.pop(index))
                diagnostic("response_hook_reordered", "Guard accounting moved before earlier response hooks. Register the guard first.")
        else:
            diagnostic("response_observer_fallback", "Response dispatch unavailable; supply settlement_evidence or record_settlement.", outcome="uncertain")
    client.create_payment_payload = create_async if is_async else create
    client._x402_warden_guarded = True
    return client
