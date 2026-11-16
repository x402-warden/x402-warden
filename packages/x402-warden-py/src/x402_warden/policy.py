"""Pure, fail-closed implementation of the shared policy contract."""
from __future__ import annotations

from copy import deepcopy
from decimal import Decimal
import hashlib
import base64
import ipaddress
import json
import math
import re
from urllib.parse import urlsplit, urlunsplit, quote

import idna

USDC = {
    "eip155:8453": ["0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"],
    "eip155:84532": ["0x036cbd53842c5426634e7929541ec2318f3dcf7e"],
    "eip155:1": ["0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48"],
    "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp": ["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"],
    "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1": ["4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"],
}
NETWORK = re.compile(r"[a-z0-9-]{3,8}:[a-zA-Z0-9_-]{1,32}\Z")
EVM = re.compile(r"0x[0-9a-fA-F]{40}\Z")
INJECTION = re.compile(
    r"ignore\s+(?:all\s+)?previous\s+instructions|you\s+must\s+pay|system\s+prompt|"
    "[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u00ad\u034f\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]",
    re.I,
)


def as_dict(value):
    """Convert SDK models using their wire aliases, preserving explicit nulls."""
    if isinstance(value, dict):
        return deepcopy(value)
    return value.model_dump(by_alias=True, mode="json")


def effective_requirements(requirements, payment_required):
    req = as_dict(requirements)
    if "resource" not in req:
        req["resource"] = as_dict(payment_required).get("resource")
    return req


class UnsupportedUnicodeHost(ValueError):
    """A Unicode host cannot be normalized safely by the supported IDNA rules."""


def _ipv4_number(part):
    base = 10
    if part.lower().startswith("0x"):
        base, part = 16, part[2:]
    elif len(part) > 1 and part.startswith("0"):
        base, part = 8, part[1:]
    if not part:
        return 0
    digits = {10: r"[0-9]+", 8: r"[0-7]+", 16: r"[0-9a-fA-F]+"}[base]
    if not re.fullmatch(digits, part):
        raise ValueError("invalid IPv4 number")
    return int(part, base)


def _numeric_ipv4(host):
    """WHATWG ends-in-a-number check and IPv4 parser (including radix aliases)."""
    parts = host.split(".")
    if parts[-1] == "":
        parts.pop()
    last = parts[-1]
    try:
        _ipv4_number(last)
        numeric = True
    except ValueError:
        numeric = bool(re.fullmatch(r"[0-9]+", last))
    if not numeric:
        return host
    if not 1 <= len(parts) <= 4 or any(not part for part in parts):
        raise ValueError("invalid IPv4 components")
    numbers = [_ipv4_number(part) for part in parts]
    if any(n > 255 for n in numbers[:-1]) or numbers[-1] >= 256 ** (5 - len(parts)):
        raise ValueError("IPv4 overflow")
    value = numbers[-1] + sum(n * 256 ** (3 - i) for i, n in enumerate(numbers[:-1]))
    return str(ipaddress.IPv4Address(value))


def normalize_url(value):
    if isinstance(value, dict):
        value = value.get("url")
    if not isinstance(value, str):
        raise ValueError("invalid resource")
    value = value.strip("".join(chr(c) for c in range(33)))
    value = value.replace("\t", "").replace("\r", "").replace("\n", "")
    if value.partition(":")[0].lower() in ("http", "https"):
        # WHATWG treats backslashes as separators only in the authority/path.
        # A query or fragment backslash is literal and participates in pin/ID keys.
        boundary = re.search(r"[?#]", value)
        end = boundary.start() if boundary else len(value)
        value = value[:end].replace("\\", "/") + value[end:]
    u = urlsplit(value)
    if u.scheme not in ("http", "https") or not u.hostname or u.username or u.password:
        raise ValueError("invalid resource")
    host = u.hostname
    if not host.isascii():
        # Preserve the original case for UTS46: urlsplit.hostname uses Unicode
        # lower(), whose context-sensitive sigma mapping differs from UTS46.
        raw_host = u.netloc.rsplit("@", 1)[-1].split(":", 1)[0]
        try:
            host = idna.encode(raw_host, uts46=True, transitional=False).decode("ascii")
        except idna.InvalidCodepointContext:
            # Invalid joiner contexts are invalid URLs in WHATWG as well.
            raise
        except idna.IDNAError as error:
            raise UnsupportedUnicodeHost("unsupported_unicode_host") from error
    host = host.lower()
    for label in host.split("."):
        if label.startswith("xn--"):
            idna.decode(label, uts46=True)
    if any(ord(c) < 0x20 or ord(c) == 0x7f or c in "% #/?@\\<>^|" for c in host):
        raise ValueError("unsupported URL host")
    if ":" in host:
        # urlsplit accepts junk after a closing IPv6 bracket; WHATWG rejects it.
        if not re.fullmatch(r"\[[^\]]+\](?::[0-9]*)?", u.netloc.rsplit("@", 1)[-1]):
            raise ValueError("invalid IPv6 authority")
        host = "[" + ipaddress.IPv6Address(host).compressed + "]"
    else:
        host = _numeric_ipv4(host)
    port = u.port
    if port is not None and (u.scheme, port) not in (("http", 80), ("https", 443)):
        host += ":" + str(port)
    # HTTP URLs use a root slash and percent-encoded Unicode on the wire.
    path = quote(u.path or "/", safe="/%:@!$&'()*+,;=-._~[]|")
    segments = []
    parts = path.split("/")
    for i, part in enumerate(parts):
        dot = re.sub(r"%2e", ".", part, flags=re.I)
        if dot in (".", ".."):
            if dot == ".." and len(segments) > 1:
                segments.pop()
            if i == len(parts) - 1:
                segments.append("")
        else:
            segments.append(part)
    path = "/".join(segments) or "/"
    # Component-specific WHATWG percent-encode sets, not RFC 3986 quoting.
    # HTTP(S) uses the special-query set (which also encodes apostrophes).
    # Existing percent escapes retain their spelling, including hex case.
    result = urlunsplit((u.scheme, host, path,
                        quote(u.query, safe="%=&/:?@!$()*+,;~-._[]^`{|}\\"),
                        quote(u.fragment, safe="%/?@!$&'()*+,;=:-._~#[]^{|}\\")))
    if "?" in value.split("#", 1)[0] and not u.query:
        base, mark, fragment = result.partition("#")
        result = base + "?" + (mark + fragment if mark else "")
    if "#" in value and not u.fragment:
        result += "#"
    return result


def origin(url):
    u = urlsplit(normalize_url(url))
    return u.scheme + "://" + u.netloc


def bound_url(value, mode="path", query=True):
    u = urlsplit(normalize_url(value))
    if mode == "origin":
        return origin(value)
    return re.sub(r"%[0-9a-f]{2}", lambda m: m[0].upper(), origin(value) + u.path + (("?" + u.query) if query and u.query else ""), flags=re.I)


def receipt_trusted(transaction, network):
    if not isinstance(transaction, str) or not isinstance(network, str):
        return False
    if network.startswith("eip155:"):
        return bool(re.fullmatch(r"0x[0-9a-f]{64}", transaction, re.I) and not re.fullmatch(r"0x0{64}", transaction, re.I))
    return network.startswith("solana:") and bool(re.fullmatch(r"[1-9A-HJ-NP-Za-km-z]{64,88}", transaction))


def address(value):
    return value.lower() if isinstance(value, str) and EVM.fullmatch(value) else value


def atomic(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]+", value):
        raise ValueError("invalid atomic amount")
    return int(value)


def amount(req):
    return atomic(req["amount"] if "amount" in req else req.get("maxAmountRequired"))


def usd(value):
    text = format(Decimal(str(value)), "f") if type(value) is float else str(value)
    if isinstance(value, bool) or not re.fullmatch(r"[0-9]+(?:\.[0-9]{1,6})?", text):
        raise ValueError("invalid USD cap")
    whole, _, fraction = text.partition(".")
    return int(whole) * 1_000_000 + int(fraction.ljust(6, "0"))


def percent_units(value):
    if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
        raise ValueError("invalid drift percentage")
    d = Decimal(str(value)) * 10000
    if d != d.to_integral_value():
        raise ValueError("invalid drift precision")
    return int(d)


def base58_address(value):
    alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
    if not isinstance(value, str) or not 32 <= len(value) <= 44 or any(c not in alphabet for c in value):
        return False
    n = 0
    for c in value:
        n = n * 58 + alphabet.index(c)
    return (n.bit_length() + 7) // 8 + len(value) - len(value.lstrip("1")) == 32


def strings(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, list):
        for item in value:
            yield from strings(item)
    elif isinstance(value, dict):
        for key, item in value.items():
            yield key
            yield from strings(item)


def validate_policy(policy):
    fields = {"maxPerCallUsd", "maxDailyUsd", "allowedNetworks", "allowedAssets", "payToPins", "maxPriceDriftPercent", "maxPriceDriftMultiple", "expectedPriceUsd", "tofu", "sanctionedAddresses", "maxAuthorizationSeconds", "authorizationClockSkewSeconds", "releaseUnresolvedAfterExpiry"}
    if set(policy) - fields:
        raise ValueError("unknown policy field")
    if "releaseUnresolvedAfterExpiry" in policy and type(policy["releaseUnresolvedAfterExpiry"]) is not bool:
        raise ValueError("invalid expiry release policy")
    for key, minimum in (("maxAuthorizationSeconds", 1), ("authorizationClockSkewSeconds", 0)):
        if key in policy and not safe_integer(policy[key], minimum):
            raise ValueError("invalid authorization policy")
    for key in ("maxPerCallUsd", "maxDailyUsd"):
        if key in policy:
            usd(policy[key])
    if "maxPriceDriftPercent" in policy:
        percent_units(policy["maxPriceDriftPercent"])
    if "maxPriceDriftMultiple" in policy:
        percent_units(policy["maxPriceDriftMultiple"])
    if "tofu" in policy and policy["tofu"] not in ("settlement", "allowed", "off"):
        raise ValueError("invalid tofu mode")
    if "expectedPriceUsd" in policy:
        if not isinstance(policy["expectedPriceUsd"], dict):
            raise ValueError("invalid expected prices")
        for key, value in policy["expectedPriceUsd"].items():
            normalize_url(key)
            usd(value)
    for key in ("allowedNetworks", "sanctionedAddresses"):
        if key in policy:
            values = policy[key]
            if not isinstance(values, list) or not all(isinstance(v, str) and v for v in values) or len(set(values)) != len(values):
                raise ValueError("invalid allowlist")
    if any(not NETWORK.fullmatch(n) for n in policy.get("allowedNetworks", [])):
        raise ValueError("invalid network")
    if "allowedAssets" in policy:
        assets = policy["allowedAssets"]
        if not isinstance(assets, dict):
            raise ValueError("invalid assets")
        for network, values in assets.items():
            if not NETWORK.fullmatch(network) or not isinstance(values, list) or not all(isinstance(v, str) and v for v in values) or len(set(values)) != len(values):
                raise ValueError("invalid assets")
    if "payToPins" in policy:
        if not isinstance(policy["payToPins"], dict):
            raise ValueError("invalid pins")
        for key, value in policy["payToPins"].items():
            if origin(key) != key or not isinstance(value, str) or not value:
                raise ValueError("invalid pin")


def safe_integer(value, minimum=0):
    return type(value) in (int, float) and math.isfinite(value) and minimum <= value <= 2**53 - 1 and int(value) == value


def evaluate(policy, state, requirements, payment_required, observed_url=None, now_seconds=None, *, url_binding="path"):
    """Return {decision, reasons}; never mutate inputs or perform I/O."""
    try:
        if not all(isinstance(v, dict) for v in (policy, state)):
            raise ValueError("invalid policy/state")
        validate_policy(policy)
        if url_binding not in ("origin", "path", "exact"):
            raise ValueError("invalid url_binding")
        pr = as_dict(payment_required)
        if isinstance(pr.get('accepts'),list) and not pr['accepts']:
            return dict(decision='block',reasons=['malformed_requirements'])
        req = effective_requirements(requirements, payment_required)
        network, asset, pay_to = (req.get(k) for k in ("network", "asset", "payTo"))
        timeout = req.get("maxTimeoutSeconds")
        if (not isinstance(req.get("scheme"), str) or not req["scheme"] or not isinstance(network, str) or not NETWORK.fullmatch(network)
                or not isinstance(asset, str) or not asset or not isinstance(pay_to, str) or not pay_to
                or type(timeout) not in (int, float) or not math.isfinite(timeout) or int(timeout) != timeout
                or not 0 < timeout <= 2**53 - 1 or (req.get("extra") is not None and not isinstance(req["extra"], dict))):
            return {"decision": "block", "reasons": ["malformed_requirements"]}
        if network.startswith("eip155:") and not all(EVM.fullmatch(a) for a in (asset, pay_to)):
            return {"decision": "block", "reasons": ["malformed_requirements"]}
        if network.startswith("solana:") and not all(base58_address(a) for a in (asset, pay_to)):
            return {"decision": "block", "reasons": ["malformed_requirements"]}
        cost, url = amount(req), normalize_url(req.get("resource"))
        reasons = []
        if "maxPerCallUsd" in policy and cost > usd(policy["maxPerCallUsd"]):
            reasons.append("max_per_call")
        if "maxDailyUsd" in policy and cost + atomic(state.get("spentAtomic", "0")) + atomic(state.get("pendingAtomic", "0")) + atomic(state.get("unresolvedAtomic", "0")) > usd(policy["maxDailyUsd"]):
            reasons.append("max_daily")
        if req["scheme"] != "exact":
            reasons.append("scheme_not_supported")
        if isinstance(req.get('extra'),dict) and 'paymentFlow' in req['extra'] and req['extra']['paymentFlow']!='authorization':
            reasons.append('payment_flow_not_supported')
        if not network.startswith(("eip155:", "solana:")) or network not in USDC and network not in policy.get("allowedAssets", {}):
            reasons.append("network_not_supported")
        if "allowedNetworks" in policy and network not in policy["allowedNetworks"]:
            reasons.append("network_not_allowed")
        if address(asset) not in [address(a) for a in policy.get("allowedAssets", USDC).get(network, [])]:
            reasons.append("asset_not_allowed")
        if observed_url is not None and origin(observed_url) != origin(url):
            reasons.append("resource_origin_mismatch")
        if observed_url is not None and origin(observed_url) == origin(url) and url_binding != "origin" and bound_url(observed_url, url_binding, url_binding == "exact" or '?' in url.split('#', 1)[0]) != bound_url(url, url_binding):
            reasons.append("resource_path_mismatch")
        key = bound_url(url, url_binding)
        price_key = url if url_binding == "origin" else key
        pin = policy.get("payToPins", {}).get(origin(url), state.get("payToPins", {}).get(key, state.get("payToPins", {}).get(origin(url))))
        if pin is not None and address(pin) != address(pay_to):
            reasons.append("payto_drift")
        # Normalize both configuration keys and transport observation. A seller
        # cannot choose a resource with a weaker ceiling.
        ceilings = []
        configured_prices = policy.get('expectedPriceUsd', {})
        def origin_only(configured):
            return re.fullmatch(r'[a-z]+://[^/?#\\]+', configured.strip(), re.I) is not None
        for target in (observed_url, url):
            if target is None:
                continue
            matches = [usd(value) for configured, value in configured_prices.items()
                       if not origin_only(configured)
                       and bound_url(target, url_binding, url_binding == 'exact' or '?' in configured.split('#', 1)[0]) == bound_url(configured, url_binding)]
            if matches:
                ceilings.extend(matches)
            else:
                ceilings.extend(usd(value) for configured, value in configured_prices.items()
                                if origin_only(configured) and origin(configured) == origin(target))
        if any(cost > ceiling for ceiling in ceilings):
            reasons.append("expected_price_exceeded")
        if "maxPriceDriftPercent" in policy:
            p = percent_units(policy["maxPriceDriftPercent"])
            previous = state.get("prices", {}).get(price_key, state.get("prices", {}).get(url))
            if previous is not None and cost * 1000000 > atomic(previous) * (1000000 + p):
                reasons.append("price_drift")
        if "maxPriceDriftMultiple" in policy:
            multiple = percent_units(policy["maxPriceDriftMultiple"])
            previous = state.get("prices", {}).get(price_key, state.get("prices", {}).get(url))
            if previous is not None and cost * 10000 > atomic(previous) * multiple:
                reasons.append("price_drift_multiple")
        screened = ((pr, ("description", "extra", "extensions", "error", "resource")), (req, ("description", "extra", "resource")))
        if any(INJECTION.search(s) for obj, keys in screened for k in keys for s in strings(obj.get(k))):
            reasons.append("injection")
        if address(pay_to) in [address(a) for a in policy.get("sanctionedAddresses", [])]:
            reasons.append("sanctioned_address")
        extra = req.get("extra") or {}
        if "decimals" in extra and (type(extra["decimals"]) not in (int, float) or extra["decimals"] != 6):
            reasons.append("asset_decimals_mismatch")
        maximum = policy.get("maxAuthorizationSeconds", 300)
        too_long = timeout > maximum
        times = {}
        for key in ("validAfter", "validBefore"):
            if key in extra:
                try:
                    seconds = atomic(extra[key])
                    if seconds * 1000 > 2**53 - 1:
                        raise ValueError("unsafe time")
                    times[key] = seconds
                except ValueError:
                    return {"decision": "block", "reasons": ["malformed_requirements"]}
        if times and now_seconds is None:
            raise ValueError("authorization clock required")
        if now_seconds is not None and not safe_integer(now_seconds):
            raise ValueError("invalid clock")
        before, after = times.get("validBefore"), times.get("validAfter")
        if before is not None and ((now_seconds is not None and before > now_seconds + maximum)
                                   or (after is not None and after != 0 and before - after > maximum)):
            too_long = True
        if too_long:
            reasons.append("authorization_window_too_long")
        if before is not None and before <= now_seconds:
            reasons.append("authorization_expired")
        if after is not None and after > now_seconds + policy.get("authorizationClockSkewSeconds", 30):
            reasons.append("authorization_not_yet_valid")
        if before is not None and after is not None and before <= after:
            reasons.append("authorization_window_invalid")
        extensions = pr.get("extensions")
        siwx = extensions.get("sign-in-with-x") if isinstance(extensions, dict) else None
        if isinstance(siwx, dict):
            try:
                trusted = origin(observed_url if observed_url is not None else url)
                if (("domain" in siwx and siwx["domain"] != urlsplit(trusted).netloc)
                        or ("uri" in siwx and (not isinstance(siwx["uri"], str) or origin(siwx["uri"]) != trusted))):
                    reasons.append("siwx_origin_mismatch")
            except ValueError:
                reasons.append("siwx_origin_mismatch")
        return {"decision": "block" if reasons else "allow", "reasons": reasons}
    except Exception:
        return {"decision": "block", "reasons": ["check_error"]}


def canonical(value):
    def normalize(v):
        if isinstance(v, float):
            if not math.isfinite(v):
                raise ValueError("non-finite JSON number")
            if v.is_integer():
                v = int(v)
        if type(v) is int and abs(v) > 2**53 - 1:
            raise ValueError("unsafe JSON integer")
        if isinstance(v, dict):
            if not all(isinstance(k, str) for k in v):
                raise ValueError("non-string JSON key")
            return {k: normalize(x) for k, x in v.items()}
        if isinstance(v, list):
            return [normalize(x) for x in v]
        return v
    return json.dumps(normalize(value), sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False)


def requirement_digest(req):
    req = as_dict(req)
    fields = {k: req.get(k) for k in ("scheme", "network", "asset", "payTo", "resource", "maxTimeoutSeconds", "extra")}
    fields["amount"] = str(req.get("amount", req.get("maxAmountRequired", "")))
    return "v2:" + hashlib.sha256(canonical(fields).encode()).hexdigest()


def result_payload(result):
    codes = set()
    for entries, keys in ((result.get("signals", []), ("code", "signal")), (result.get("content", {}).get("findings", []), ("code", "pattern"))):
        for item in entries:
            if isinstance(item, dict):
                code = item.get(keys[0]) or item.get(keys[1])
                if code:
                    codes.add(str(code))
    for item in result.get("issues", []):
        code = item.get("code") if isinstance(item, dict) else item
        if code:
            codes.add(str(code))
    d = {k: result.get(k) for k in ("request_id", "url", "verdict", "risk")}
    d.update(codes=sorted(codes), engine_version=str(result.get("engine_version") or ""), data_version=str(result.get("data_version") or ""), ts=result.get("signed_at"))
    if result.get("requirements") is not None:
        d["terms"] = hashlib.sha256(canonical(result["requirements"]).encode()).hexdigest()
    d.update({k: result[k] for k in ("terms_digests", "audited_at", "billing", "key_id", "issuedAt", "expiresAt", "nonce") if k in result})
    return canonical(d)


def quote_id(requirements, payment_required=None):
    req = effective_requirements(wire_value(requirements), wire_value(payment_required) if payment_required is not None else {})
    req.update(resource=normalize_url(req["resource"]), amount=str(amount(req)))
    return "quote:v2:" + hashlib.sha256(canonical(req).encode()).hexdigest()


def identity_scalar(value):
    if isinstance(value, str):
        if re.fullmatch(r"(?:0x[0-9a-f]+|[0-9]+)", value, re.I):
            return str(int(value,16) if value.lower().startswith('0x') else int(value))
        return value
    if type(value) is int and 0 <= value <= 9007199254740991:
        return str(value)
    if isinstance(value, dict):
        return {k:identity_scalar(v) for k,v in value.items()}
    if isinstance(value, list):
        return [identity_scalar(v) for v in value]
    return value


def legacy_authorization_id(payload):
    return "auth:v2:" + hashlib.sha256(canonical(wire_value(payload)).encode()).hexdigest()


def authorization_id(payload):
    p=wire_value(payload)
    if not isinstance(p,dict) or not isinstance(p.get('payload'),dict):
        return legacy_authorization_id(payload)
    body=p['payload']
    terms=p.get('accepted',p)
    domain=p.get('domain',{})
    if not isinstance(terms,dict) or not isinstance(domain,dict):
        return legacy_authorization_id(payload)
    network=terms.get('network', 'eip155:'+str(identity_scalar(domain['chainId'])) if 'chainId' in domain else None)
    if not isinstance(network,str) or not network.startswith('eip155:'):
        return legacy_authorization_id(payload)
    auth=body.get('authorization')
    permit=body.get('permit2Authorization')
    key=None
    if isinstance(auth,dict) and isinstance(auth.get('from'),str) and 'nonce' in auth:
        asset=terms.get('asset',domain.get('verifyingContract'))
        if isinstance(asset,str):
            key=dict(network=network,asset=asset.lower(),**{'from':auth['from'].lower()},nonce=auth['nonce'])
            prefix='auth:eip3009:v1:'
    elif isinstance(permit,dict) and isinstance(permit.get('from',permit.get('owner')),str) and 'nonce' in permit and isinstance(permit.get('spender'),str) and isinstance(permit.get('witness'),dict):
        key=dict(network=network,contract=domain.get('verifyingContract','0x000000000022d473030f116ddee9f6b43ac78ba3'),owner=permit.get('from',permit.get('owner')).lower(),nonce=permit['nonce'],spender=permit['spender'].lower(),witness=permit['witness'])
        prefix='auth:permit2:v1:'
    return prefix+hashlib.sha256(canonical(identity_scalar(key)).encode()).hexdigest() if key else legacy_authorization_id(payload)


def authorization_error(payload,approved,reserved_at,ceiling_seconds=300):
    p=wire_value(payload)
    if not isinstance(p,dict):
        return 'authorization_terms_mismatch'
    terms=p.get('accepted')
    v1=type(p.get('x402Version')) is int and p['x402Version']==1 and 'accepted' not in p
    same=lambda a,b:isinstance(a,str) and isinstance(b,str) and a.lower()==b.lower()
    try:
        if terms is not None and (not all(same(terms.get(k),approved.get(k)) for k in ('network','asset','payTo')) or terms.get('scheme')!=approved.get('scheme') or amount(terms)!=amount(approved)):
            return 'authorization_terms_mismatch'
        body=p.get('payload',{})
        auth=body.get('authorization')
        permit=body.get('permit2Authorization')
        method=approved['extra'].get('assetTransferMethod') if isinstance(approved.get('extra'),dict) else None
        if (method=='permit2' and (not isinstance(permit,dict) or isinstance(auth,dict))) or (method=='eip3009' and (not isinstance(auth,dict) or isinstance(permit,dict))):
            return 'authorization_terms_mismatch'
        if str(approved.get('network')).startswith('solana:') and isinstance(body.get('transaction'),str):
            raw=base64.b64decode(body['transaction'])
            count=shift=offset=0
            while offset<len(raw) and offset<3:
                b=raw[offset];offset+=1;count|=(b&127)<<shift;shift+=7
                if not b&128:break
            index=offset+count*64
            if index<len(raw) and raw[index]&128 and raw[index]&127:
                return 'solana_transaction_version_not_supported'
        if not isinstance(auth,dict) and not isinstance(permit,dict):
            return None
        a=auth if isinstance(auth,dict) else permit
        expiry=a.get('validBefore') if isinstance(auth,dict) else a.get('deadline')
        if not isinstance(expiry,str) or not re.fullmatch(r'\d+',expiry) or int(expiry)*1000>9007199254740991:
            return 'invalid authorization expiry'
        if int(expiry)*1000>reserved_at+ceiling_seconds*1000:
            return 'authorization_window_too_long'
        # V1 omits the accepted envelope and token; trust the reserved asset,
        # checking any supplied EIP-712 domain below. V2 still requires accepted.
        if v1:
            if p.get('scheme')!=approved.get('scheme') or not same(p.get('network'),approved.get('network')):
                return 'authorization_terms_mismatch'
        elif not isinstance(terms,dict) or not same(terms.get('network'),approved.get('network')) or not same(terms.get('asset'),approved.get('asset')):
            return 'authorization_terms_mismatch'
        if not isinstance(a.get('from',a.get('owner')),str) or not re.fullmatch(r'0x[0-9a-f]{40}',a.get('from',a.get('owner')),re.I) or 'nonce' not in a:
            return 'authorization_terms_mismatch'
        if isinstance(auth,dict) and (not same(a.get('to'),approved.get('payTo')) or atomic(str(a.get('value')))!=amount(approved)):
            return 'authorization_terms_mismatch'
        if isinstance(permit,dict) and (not isinstance(a.get('permitted'),dict) or not isinstance(a.get('witness'),dict) or not same(a['permitted'].get('token'),approved.get('asset')) or atomic(str(a['permitted'].get('amount')))!=amount(approved) or not same(a['witness'].get('to'),approved.get('payTo')) or not isinstance(a.get('spender'),str) or not re.fullmatch(r'0x[0-9a-f]{40}',a['spender'],re.I)):
            return 'authorization_terms_mismatch'
        domain=p.get('domain',{})
        if 'chainId' in domain and 'eip155:'+str(identity_scalar(domain['chainId']))!=approved.get('network'):
            return 'authorization_terms_mismatch'
        if isinstance(auth,dict) and 'verifyingContract' in domain and not same(domain['verifyingContract'],approved.get('asset')):
            return 'authorization_terms_mismatch'
    except (ValueError,TypeError,AttributeError):
        return 'authorization_terms_mismatch'
    return None


def wire_value(value):
    # Official Python HTTP encoding omits model fields whose value is None.
    # Dictionary nulls and empty objects remain actual JSON wire values.
    if hasattr(value, "model_dump"):
        return value.model_dump(by_alias=True, mode="json", exclude_none=True)
    return deepcopy(value)


def intent_id(req):
    value = dict(resource=normalize_url(req['resource']),scheme=req['scheme'],network=req['network'],asset=req['asset'].lower(),payTo=req['payTo'].lower(),amount=str(amount(req)))
    return 'intent:v1:' + hashlib.sha256(canonical(value).encode()).hexdigest()
