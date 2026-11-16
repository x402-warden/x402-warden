from copy import deepcopy
import json
from pathlib import Path

import pytest

from x402_warden.spec import canonical, requirement_digest, result_payload
from x402_warden import evaluate, quote_id
from x402_warden.policy import normalize_url, origin
from x402_warden.vectors import run

VECTORS = Path(__file__).resolve().parents[3] / "spec" / "policy" / "vectors"
DECISIONS = json.loads((VECTORS / "decisions.json").read_text(encoding="utf-8"))
DIGESTS = json.loads((VECTORS / "digests.json").read_text(encoding="utf-8"))
PAYLOADS = json.loads((VECTORS / "result-payloads.json").read_text(encoding="utf-8"))
QUOTES = json.loads((VECTORS / "quote-ids.json").read_text(encoding="utf-8"))
ORIGINS = json.loads((VECTORS / "origin-normalization.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("v", DECISIONS, ids=lambda v: v["name"])
def test_shared_decisions_including_reason_order_and_purity(v):
    before = deepcopy(v)
    assert evaluate(v["policy"], v["state"], v["requirements"], v["paymentRequired"], v.get("observedUrl"), v.get("nowSeconds"), url_binding=v.get("urlBinding", "path")) == v["expected"]
    assert v == before


@pytest.mark.parametrize("v", DIGESTS, ids=lambda v: v["name"])
def test_shared_digests(v):
    assert requirement_digest(v["requirements"]) == v["expected"]


@pytest.mark.parametrize("v", PAYLOADS)
def test_shared_result_payloads(v):
    assert result_payload(v["result"]) == v["expected"]


def test_runner():
    assert run(VECTORS) == len(DECISIONS) + len(DIGESTS) + len(PAYLOADS) + len(QUOTES) + len(ORIGINS) + len(json.loads((VECTORS / "ledger.json").read_text()))


@pytest.mark.parametrize("v", ORIGINS, ids=lambda v: v["name"])
def test_shared_origin_normalization(v):
    if v["expected"] is None:
        with pytest.raises(ValueError):
            normalize_url(v["input"])
        req = {**DECISIONS[0]["requirements"], "resource": v["input"]}
        with pytest.raises(ValueError):
            quote_id(req)
        assert evaluate({}, {}, req, {}) == {"decision": "block", "reasons": ["check_error"]}
    else:
        assert {"url": normalize_url(v["input"]), "origin": origin(v["input"])} == v["expected"]


@pytest.mark.parametrize("v", QUOTES)
def test_shared_quote_ids(v):
    assert quote_id(v["requirements"], v.get("paymentRequired", {})) == v["expected"]


@pytest.mark.parametrize("value", [float("nan"), float("inf"), 2**53, {"value": -(2**53)}])
def test_canonical_unsafe_numbers(value):
    with pytest.raises(ValueError):
        canonical(value)


def test_explicit_null_resource_is_preserved():
    req = {**DECISIONS[0]["requirements"], "resource": None}
    assert evaluate({}, {}, req, {"resource": "https://good.example/"}) == {"decision": "block", "reasons": ["check_error"]}


def test_unknown_policy_field_fails_closed():
    assert evaluate({"maxPerCallUSD": "1"}, {}, DECISIONS[0]["requirements"], {})["reasons"] == ["check_error"]


def test_url_normalization():
    assert normalize_url("HTTPS://EXAMPLE.COM:443") == "https://example.com/"
