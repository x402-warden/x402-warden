"""Run the shared JSON fixtures without executing fixture code."""
import argparse
import hashlib
import json
from pathlib import Path

from .policy import evaluate, normalize_url, origin, quote_id, requirement_digest, result_payload


def normalized_origin(vector):
    try:
        return {"url": normalize_url(vector["input"]), "origin": origin(vector["input"])}
    except ValueError:
        return None


def ledger_vector(v):
    from .store import MemoryStore, resolve_reservation, record_payment_failure
    if 'receipt' in v:
        from types import SimpleNamespace
        from x402 import x402ClientSync
        from x402.schemas import PaymentRequired, PaymentRequirements, ResourceInfo
        from .guard import guard
        class InertScheme:
            scheme = "exact"
            def find_default_asset(self, asset, network):
                return {"symbol":"USDC","decimals":6,"address":req["asset"]}
            def create_payment_payload(self, requirements):
                return {"inert": "receipt-vector"}
        req = v['requirements']
        client = x402ClientSync().register(req['network'], InertScheme())
        store, diagnostics = MemoryStore(), []
        guard(client, {}, store=store, request_url=req['resource'], on_diagnostic=diagnostics.append)
        challenge = PaymentRequired(accepts=[PaymentRequirements.model_validate(req)],resource=ResourceInfo(url=req['resource']))
        payload = client.create_payment_payload(challenge)
        for _ in range(2):
            client.handle_payment_response(SimpleNamespace(payment_payload=payload,requirements=payload.accepted,settle_response=v['receipt'],payment_required=None,error=None))
        state=store.get()
        return dict(spentAtomic=state['spentAtomic'],pendingAtomic=state['pendingAtomic'],pins=len(state.get('payToPins',{})),prices=len(state.get('prices',{})),unverified=any(d['code']=='receipt_unverified' for d in diagnostics))
    if 'authorization' in v:
        from .policy import authorization_error, authorization_id
        a=v['authorization']
        return dict(error=authorization_error(a['payload'],a['approved'],a['reservedAt'],a['ceiling']),sameIdentity=authorization_id(a['payload'])==authorization_id(a['other']))
    try:
        store = MemoryStore(v['state'])
        store.get()
        for failure in v.get('failures', []):
            record_payment_failure(store, 'h', failure, 1794484800000)
        for outcome in v['outcomes']:
            store = MemoryStore(store.get())  # restart between every entry
            resolve_reservation(store, 'h', outcome, dict(source='operator',note='confirmed'), 1794484800000)
        state = store.get()
        result = dict(schemaVersion=state['schemaVersion'],spentAtomic=state.get('spentAtomic','0'),entries=len(state.get('reservations',{}).get('h',{}).get('resolutions',[])))
        if v.get('detailed'):
            r = state['reservations']['h']
            result.update(pendingAtomic=state.get('pendingAtomic','0'),unresolvedAtomic=state.get('unresolvedAtomic','0'),status=r['status'],authorizationId=r.get('authorizationId'))
        return result
    except ValueError:
        return 'refuse'


CHECKS = dict((
        ("ledger.json", ledger_vector),
        ("decisions.json", lambda v: evaluate(v["policy"], v["state"], v["requirements"], v["paymentRequired"], v.get("observedUrl"), v.get("nowSeconds"), url_binding=v.get("urlBinding", "path"))),
        ("digests.json", lambda v: requirement_digest(v["requirements"])),
        ("result-payloads.json", lambda v: result_payload(v["result"])),
        ("quote-ids.json", lambda v: quote_id(v["requirements"], v.get("paymentRequired", {}))),
        ("origin-normalization.json", normalized_origin),
))


def run_report(directory):
    """Hash exact fixture bytes and account for every entry, even after failures.

    The set hash is SHA-256 of sorted UTF-8 filenames, NUL, file bytes, NUL.
    Unknown kinds fail explicitly rather than silently losing coverage.
    """
    directory = Path(directory)
    paths = {p.name: p for p in directory.rglob("*.json")}
    if len(paths) != len(list(directory.rglob("*.json"))):
        raise ValueError("duplicate vector filenames")
    problems, loaded = [], {}
    digest = hashlib.sha256()
    for filename in sorted(set(paths) | set(CHECKS)):
        if filename not in paths:
            problems.append(f"{filename}: missing vector file")
            continue
        raw = paths[filename].read_bytes()
        digest.update(filename.encode("utf-8") + b"\0" + raw + b"\0")
        vectors = json.loads(raw)
        if not isinstance(vectors, list) or not vectors:
            problems.append(f"{filename}: expected nonempty array")
            continue
        if filename not in CHECKS:
            problems.append(f"{filename}: {len(vectors)} entries: unsupported vector kind (no Python checker registered)")
        loaded[filename] = vectors
    if problems:
        raise ValueError("\n".join(problems))

    files, failures = {}, []
    for filename, vectors in loaded.items():
        passed = 0
        for i, vector in enumerate(vectors):
            label = f"{filename}:{i}:{vector.get('name', i) if isinstance(vector, dict) else i}"
            try:
                actual = CHECKS[filename](vector)
                if actual != vector["expected"]:
                    failures.append(f"{label}: {actual!r} != {vector['expected']!r}")
                else:
                    passed += 1
            except Exception as error:
                failures.append(f"{label}: {type(error).__name__}: {error}")
        files[filename] = {"passed": passed, "total": len(vectors)}
    return {
        "vectors_passed": sum(f["passed"] for f in files.values()),
        "vectors_total": sum(f["total"] for f in files.values()),
        "vector_files": files,
        "vector_set_sha256": digest.hexdigest(),
        "vector_set_sha256_format": "sorted filename UTF-8 + NUL + raw file bytes + NUL",
        "not_applicable": [],
        "not_applicable_count": 0,
        "failures": failures,
    }


def run(directory):
    report = run_report(directory)
    if report["failures"]:
        raise AssertionError(f"{report['vectors_passed']}/{report['vectors_total']} shared vectors passed\n" + "\n".join(report["failures"]))
    return report["vectors_passed"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--report", type=Path, help="write machine-readable results")
    args = parser.parse_args()
    report = run_report(args.directory)
    if args.report:
        args.report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    for filename, counts in report["vector_files"].items():
        print(f"{filename}: {counts['passed']}/{counts['total']} passed")
    print(f"Not applicable: {report['not_applicable_count']}")
    print(f"Vector-set SHA-256: {report['vector_set_sha256']}")
    print(f"{report['vectors_passed']}/{report['vectors_total']} shared vectors passed")
    if report["failures"]:
        parser.exit(1, "\n".join(report["failures"]) + "\n")


if __name__ == "__main__":
    main()
