"""WHATWG resource identity regressions for exact price pins and quote IDs."""
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

import pytest

from x402_warden import evaluate, quote_id
from x402_warden.policy import normalize_url


BASE = "https://merchant.example"
REQ = {
    "scheme": "exact", "network": "eip155:8453",
    "asset": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    "payTo": "0x" + "11" * 20, "amount": "100000", "maxTimeoutSeconds": 60,
}
BLOCKED_PRICE = {"decision": "block", "reasons": ["expected_price_exceeded"]}

# Expected strings were checked with the built TypeScript package/WHATWG URL.
URLS = [
    ("query-backslash", BASE + r"/item?q=a\b", BASE + r"/item?q=a\b"),
    ("fragment-backslash", BASE + r"/item#a\b", BASE + r"/item#a\b"),
    ("path-backslash", BASE + r"/a\b", BASE + "/a/b"),
    ("authority-backslash", BASE + r"\item", BASE + "/item"),
    ("all-components", BASE + r"\a\b?q=c\d#e\f", BASE + r"/a/b?q=c\d#e\f"),
    ("fragment-question", BASE + r"/item#f?q=a\b", BASE + r"/item#f?q=a\b"),
    ("empty-query-before-fragment", BASE + r"/item?#a\b", BASE + r"/item?#a\b"),
    ("encoded-backslash", BASE + "/a%5cb?q=a%5Cb#c%5cd", BASE + "/a%5cb?q=a%5Cb#c%5cd"),
    ("path-punctuation", BASE + "/a[]^|b", BASE + "/a[]%5E|b"),
    ("query-punctuation", BASE + "/?q=[]^`{|}", BASE + "/?q=[]^`{|}"),
    ("fragment-punctuation", BASE + "/#[]^{|}#", BASE + "/#[]^{|}#"),
    ("query-encode-set", BASE + "/?q=\"'<>", BASE + "/?q=%22%27%3C%3E"),
    ("path-encode-set", BASE + "/a\"<>`{}b", BASE + "/a%22%3C%3E%60%7B%7Db"),
    ("fragment-encode-set", BASE + "/#a\"'<>`b", BASE + "/#a%22'%3C%3E%60b"),
    ("unicode", BASE + "/caf\u00e9?q=\u00e9#\u00e9", BASE + "/caf%C3%A9?q=%C3%A9#%C3%A9"),
    ("spaces", BASE + "/a b?q=c d#e f", BASE + "/a%20b?q=c%20d#e%20f"),
    ("trailing-query-space", BASE + "/?q=a ", BASE + "/?q=a"),
    ("query-space-before-fragment", BASE + "/?q=a #f", BASE + "/?q=a%20#f"),
    ("c0-trimming", "\x00\x1f " + BASE + "/item \x1f\x00", BASE + "/item"),
    ("tabs-newlines", "\tht\ntps://mer\rchant.example/a\tb?q=c\nd#e\rf\n", BASE + "/ab?q=cd#ef"),
    ("percent-case", BASE + "/a%2fb?q=%ab%AB#%ef%EF", BASE + "/a%2fb?q=%ab%AB#%ef%EF"),
    ("malformed-percent", BASE + "/%xy?q=%#%x", BASE + "/%xy?q=%#%x"),
    ("encoded-dot-path", BASE + r"/a\%2e%2E\item", BASE + "/item"),
    ("empty-query", BASE + "/item?", BASE + "/item?"),
    ("empty-fragment", BASE + "/item#", BASE + "/item#"),
    ("empty-both", BASE + "/item?#", BASE + "/item?#"),
    ("fragment-question-delimiter", BASE + "/item#?", BASE + "/item#?"),
    ("empty-username", "https://@merchant.example/item", BASE + "/item"),
    ("empty-credentials", "https://:@merchant.example/item", BASE + "/item"),
    ("scheme-case-port", "HTTPS://MERCHANT.EXAMPLE:443/item", BASE + "/item"),
    ("http-backslashes", r"http://merchant.example\a?q=b\c#d\e", r"http://merchant.example/a?q=b\c#d\e"),
    ("authority-ends-before-userinfo", r"https://merchant.example\@evil.example/item", BASE + "/@evil.example/item"),
]


@pytest.mark.parametrize("name,raw,expected", URLS, ids=[row[0] for row in URLS])
def test_whatwg_url_serialization(name, raw, expected):
    assert normalize_url(raw) == expected
    assert normalize_url({"url": raw}) == expected
    assert normalize_url(expected) == expected


@pytest.mark.parametrize("name,raw,expected", URLS, ids=[row[0] for row in URLS])
def test_quote_id_uses_whatwg_url(name, raw, expected):
    assert quote_id({**REQ, "resource": raw}) == quote_id({**REQ, "resource": expected})


@pytest.mark.parametrize("name,raw,expected", URLS, ids=[row[0] for row in URLS])
def test_exact_price_pin_uses_whatwg_url(name, raw, expected):
    reasons = ["expected_price_exceeded"] + (["injection"] if name == "c0-trimming" else [])
    assert evaluate({"expectedPriceUsd": {expected: "0.01"}}, {},
                    {**REQ, "resource": raw}, {}) == {"decision": "block", "reasons": reasons}


@pytest.mark.parametrize("component", ["?q=", "#"])
def test_query_and_fragment_backslashes_are_distinct_quote_and_pin_keys(component):
    raw = BASE + "/item" + component + r"a\b"
    slash = raw.replace("\\", "/")
    encoded = raw.replace("\\", "%5C")
    assert len({quote_id({**REQ, "resource": url}) for url in (raw, slash, encoded)}) == 3
    policy = {"expectedPriceUsd": {raw: "0.01"}}
    assert evaluate(policy, {}, {**REQ, "resource": raw}, {}) == BLOCKED_PRICE
    for other in (slash, encoded):
        # Price ceilings follow binding normalization, which omits fragments;
        # quote identities above still distinguish the complete wire resource.
        expected = BLOCKED_PRICE if component == '#' else {"decision": "allow", "reasons": []}
        assert evaluate(policy, {}, {**REQ, "resource": other}, {}) == expected


INVALID_URLS = [
    "https://user@merchant.example/item",
    "https://:password@merchant.example/item",
    "https://user:password@merchant.example/item",
    "https://%75ser@merchant.example/item",
    "https://@@merchant.example/item",
    "ftp://merchant.example/item?q=a\\b",
    "https://a<b.example/item",
    "https://a>b.example/item",
    "https://a^b.example/item",
    "https://a|b.example/item",
    "https://a\x00b.example/item",
    "https://a\x7fb.example/item",
    "https://[::1]junk/item",
    "https://[::1]junk:443/item",
]


@pytest.mark.parametrize("raw", INVALID_URLS)
def test_invalid_resources_fail_closed(raw):
    with pytest.raises(ValueError):
        normalize_url(raw)
    with pytest.raises(ValueError):
        quote_id({**REQ, "resource": raw})
    assert evaluate({}, {}, {**REQ, "resource": raw}, {}) == {"decision": "block", "reasons": ["check_error"]}


@pytest.mark.parametrize("raw", [
    "https:merchant.example/item",
    "https:/merchant.example/item",
    "https:////merchant.example/item",
    "https://%6derchant.example/item",
    "https://\u2603.example/item",
    BASE + "/item?q=\ud800#f",
    BASE + "/item?q=\udfff#f",
])
def test_documented_unsupported_whatwg_forms_fail_closed(raw):
    with pytest.raises(ValueError):
        normalize_url(raw)
    with pytest.raises(ValueError):
        quote_id({**REQ, "resource": raw})
    assert evaluate({}, {}, {**REQ, "resource": raw}, {}) == {"decision": "block", "reasons": ["check_error"]}


def test_url_table_matches_built_typescript():
    repo = Path(__file__).resolve().parents[3]
    dist = repo / "packages" / "x402-warden" / "dist" / "index.js"
    node = shutil.which("node")
    if not node or not dist.is_file():
        pytest.skip("URL parity requires Node and the sibling package's built dist")
    urls = [raw for _, raw, _ in URLS] + INVALID_URLS
    # Exhaust the printable ASCII encode sets in all three URL components.
    urls += [BASE + prefix + "a" + chr(c) + "b"
             for prefix in ("/", "/?q=", "/#") for c in range(32, 127)]
    urls += [BASE + prefix + "a" + chr(c) + "b"
             for prefix in ("/", "/?q=", "/#") for c in range(32)]
    urls += ["https://a" + chr(c) + "b.example/item" for c in range(128)]
    urls += [BASE + "/item?q=" + c + "#f" for c in ("\u00a0", "\u0080", "\ufffd", "\U0001f600")]
    script_source = r'''
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const { evaluate, quoteId, guard, MemoryStore } = await import(pathToFileURL(process.argv[2]));
const { urls, req } = JSON.parse(readFileSync(0, 'utf8'));
const output = [];
for (const raw of urls) {
  const requirements = { ...req, resource: raw };
  let normalized = null, id = null;
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error();
    normalized = url.href;
    id = quoteId(requirements);
    assert.equal(id, quoteId({ ...req, resource: normalized }));
  } catch (error) {
    if (error.code === 'ERR_ASSERTION') throw error;
    assert.throws(() => quoteId(requirements));
  }
  const policy = normalized === null ? {} : { expectedPriceUsd: { [normalized]: '0.01' } };
  const decision = evaluate(policy, {}, requirements, {});
  // For allowed URLs, inspect the package's actual serialized resource in a
  // guard reservation as well as comparing the native WHATWG URL and quote ID.
  if (evaluate({}, {}, requirements, {}).decision === 'allow') {
    let before;
    const client = {
      onBeforePaymentCreation(fn) { before = fn; },
      onAfterPaymentCreation() {}, onPaymentResponse() {},
    };
    const store = new MemoryStore();
    guard(client, {}, { store, requireObservedUrl:false, onDiagnostic() {} });
    assert.equal(await before({ selectedRequirements: requirements, paymentRequired: {} }), undefined);
    const reservations = Object.values((await store.get()).reservations);
    assert.equal(reservations.length, 1);
    assert.equal(reservations[0].url, normalized);
  }
  output.push({ normalized, id, decision });
}
process.stdout.write(JSON.stringify(output));
'''
    # Keep the throwaway Node script outside the repository, including on Windows.
    with tempfile.TemporaryDirectory(prefix="warden-url-parity-") as directory:
        script = Path(directory) / "compare.mjs"
        script.write_text(script_source, encoding="utf-8")
        result = subprocess.run(
            [node, str(script), str(dist)], input=json.dumps({"urls": urls, "req": REQ}),
            text=True, encoding="utf-8", capture_output=True, check=True, timeout=30)
    rows = json.loads(result.stdout)
    assert len(rows) == len(urls)
    for raw, row in zip(urls, rows):
        requirements = {**REQ, "resource": raw}
        if row["normalized"] is None:
            with pytest.raises(ValueError):
                normalize_url(raw)
            with pytest.raises(ValueError):
                quote_id(requirements)
            policy = {}
        else:
            assert normalize_url(raw) == row["normalized"], raw
            assert quote_id(requirements) == row["id"], raw
            policy = {"expectedPriceUsd": {row["normalized"]: "0.01"}}
        assert evaluate(policy, {}, requirements, {}) == row["decision"], raw
