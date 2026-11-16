# Python port questions: Semantics v3 and remaining differences

Re-read the full shared policy README, revision-0.4 contract, all five generated
fixture files and current TS guard/store source. All shared
decisions, ordered reasons, digests, quote IDs and signed projections pass.
`verify.py` checks the generator with `--check` without regenerating shared files.

1. **C1: observable unsigned exit — answered by lane answer 1.** Public creation
   and a per-client scheme boundary are normative stronger integration. Python
   releases later-before aborts/throws/frozen-quote mutations immediately, and
   releases observed throwing signers only with no produced payload, an observed
   failure, and known absence of recovery hooks. Possible payloads, after-hook
   failures and unused/unknown recovery capabilities keep indefinite uncertainty.
   Signing holds survive the advertised timeout. The caller must use the wrapped
   public client; saved raw methods/private creation entry points are unsupported.

2. **C2: SDK abort result — answered by lane answer 2.** Python uses the official
   `x402.schemas.hooks.AbortResult`, retaining comma-joined ordered reason codes.

3. **C3: invalid authorization validity — answered by lane answer 3.** Malformed
   present EVM `payload.authorization.validBefore` rejects public creation after
   committing its authorization ID and indefinite hold. Missing/opaque validity
   permits creation and holds indefinitely. A rejection does not undo a signature.

4. **C4: mutation and post-creation extension enrichment — answered by lane
   answer 4.** Freeze/detach the selected terms and metadata, then recheck the full
   quote and authorization clock at the final scheme boundary before signing.
   Official Python SDKs enrich extensions after after-hooks. Python's public
   wrapper is the explicit outer finalization adapter: trusted after-hooks and
   SDK enrichment finish before the final wire payload is recursively frozen,
   hashed, bound, and exposed. Recovery follows that same public exit. There is
   no automatic rehash of an already exposed authorization. An after/enrichment
   failure with possible payload production retains an indefinite hold, without
   treating intermediate bytes as a finalized authorization.

5. **C5: WHATWG URL edge cases — answered by lane answer 5.** WHATWG is normative;
   unsupported forms fail closed with `check_error`. Python normalizes required
   numeric IPv4 aliases and validates non-transitional UTS46/contextual joiners.
   Percent-encoded hosts and Unicode hosts outside the IDNA implementation's
   repertoire (for example a snowman) fail closed with `check_error`; TS can
   accept those outside the required corpus. No custom evaluator reason is used.
   Empty query/fragment delimiters and compressed IPv6 are normalized explicitly.
   No claim of complete WHATWG conformance is made; the shared corpus is not a
   complete URL conformance suite. More exotic forms need shared edge fixtures.

6. **C6: cross-runtime optional fields — answered by lane answer 6.** Identity
   follows finalized JSON wire bytes. Official Python HTTP serialization uses
   `model_dump_json(by_alias=True, exclude_none=True)`, so SDK model `None` fields
   are omitted from ID projection. Dictionary JSON nulls and empty objects remain
   distinct from absence. Tests compare IDs against decoded official HTTP headers
   for `extensions=None` and `{}`, including final extension enrichment. Legacy
   requirement digests and signed projections keep their existing strict bytes.
   Cross-runtime ledger migration and file-lock interoperability are not claimed.

Python uses the official SDK's `_schemes`/`_schemes_v1` maps, native creation and
response hook lists, and (where available) `get_labeled_client_hooks` to prove
recovery absence. Per-client proxies do not modify a shared scheme/signer. Exact
tested SDKs and pass counts are recorded in `verification.json`; no inference of
compatibility with untested versions is made.

## Remaining TS/spec conflicts

The following were reproduced by in-memory transpilation of current TS source
and its upstream-order double; outputs are in `ts-discrepancies.json` (run
`node verify_ts_conflicts.mjs`). The TS lane is read-only. Python regression
tests cover the normative behavior. Neither difference changes shared vectors.

- **Duplicate replay diagnostics.** After two distinct authorizations settle
  with the same transaction, a new response context repeating the second
  authorization emits another `settlement_replay` in TS. The README says a
  duplicate callback for the same authorization is not replay. Python persists
  `settlementId` and warns once on that authorization's first report of reuse.
  Both implementations count 200000 atomic spent and restore no budget.
- **Invalid policy allowlists.** TS accepts
  `allowedNetworks: ["eip155:8453", "eip155:8453"]`; schema `uniqueItems` rejects
  it. TS also checks fewer allowlist/pin constraints than revision 0.4's schema.
  Python retains schema validation and returns only `check_error` for the
  reproduced duplicate-list case. Spec/schema validity should govern this case,
  but exact implementation parity needs lane A to resolve that discrepancy.
- **Original TOFU mode on response settlement.** The normative v3 resolution
  rule says positive evidence commits under the reservation's original mode.
  Python applies that rule both to explicit resolution and response evidence.
  TS `recordSettlement` follows the original mode, but `accountResponse` uses
  the current guard's policy. Reproduce a reservation created with `tofu: off`,
  then process its receipt through a new guard with `tofu: settlement`: TS
  creates a payee pin; Python keeps pinning off and records the settled price.
  The opposite policy change can also suppress original settlement-mode commits
  in TS. Follow the written original-mode rule pending Lane A's correction.

## V3 lifecycle decisions

Expiry is not no-debit evidence. Signed/possibly signed reservations transfer
pending to unresolved at known expiry or day rollover; unresolved survives later
days, counts toward every daily cap and locks candidate payees. Day rollover
takes precedence when both transfer triggers apply; retain the first reason.
Only trusted unsigned proof or the reservation's saved boolean opt-in can allow
expiry-only release, and that opt-in requires a bound authorization's observed
validity. Legacy omitted signature state means possible; omitted release flag
means false. Legacy totals without records remain occupied.

Python exports `list_unresolved_reservations` and `resolve_reservation`, with
detached records, key/authorization-ID lookup and debited/not_debited outcomes.
Resolution handles pending or unresolved holds, clears reasons at terminal
transition, deduplicates across restart and counts late positive evidence once.
Evidence is a trusted operator/provider boundary, never a generic timeout.
Callable/default clocks are sampled under the transaction lock in reserve,
inspection, reconciliation and evidence APIs. Backward/invalid ledger days
raise and roll back; initializing a missing day preserves existing totals.

## Declared integration limits

Transport status/content-length capture does not consume bodies; absent length
is unknown, and a chunked empty body needs a measuring transport to supply
`body_bytes=0`. V1 callback bypass and paid fetch rejection keep budget held
until trusted evidence by default, including after validity expiry. Raw v1 legacy requirements that
do not satisfy the normative network/structure contract are refused before
signing. No wallet, chain/facilitator, delivery-utility, cross-runtime ledger, or
general WHATWG guarantee is inferred from inert official-SDK tests.

## Round 5 URL normalization review

The Python normalizer now converts special-scheme backslashes only before the
first `?` or `#`. Query and fragment backslashes remain literal, so an exact
`https://merchant.example/item?q=a\b` price ceiling of `0.01` USD blocks a
`100000` atomic quote with `expected_price_exceeded`. Path backslashes still
alias slashes; query/fragment backslashes, slashes and `%5C` stay distinct quote
IDs and exact price keys.

The review also fixed over-encoding of `[]|` in paths, backslashes and
`` []^`{|} `` in queries, and backslashes and `#[]^{|}` in fragments. Generated
percent escapes use uppercase hex, while existing escapes (including lowercase
and malformed escapes) keep their spelling, matching TypeScript. Spaces encode
as `%20`, with leading/trailing C0 controls and spaces trimmed before parsing;
tabs/CR/LF are stripped throughout. Empty `?`, `#` and `?#` delimiters survive.
Empty userinfo (`@` or `:@`) is removed; nonempty userinfo is rejected. The
review additionally found and fixed acceptance of forbidden ASCII host
characters/controls and silent removal of junk following an IPv6 closing bracket.

`tests/test_url_normalization.py` adds 120 regressions, including a 559-URL
cross-check using the sibling TypeScript package's **built dist**. Its Node
script is created in the system temporary directory outside the repository.
It compares serialized strings, full quote IDs, and exact-price decisions,
and checks the TS guard's actual reservation URL for accepted requirements.
The table includes all printable ASCII and C0 characters in each component,
all ASCII host characters, Unicode, empty delimiters and userinfo. Run it with
the existing venv using `python -I -m pytest`.

The first full run had 626 passing tests. Lane A then changed the shared
decision, origin and quote fixtures, adding 76 collected tests. With those
fixtures and the 120 local regressions, the full suite passes 822 tests. No
shared fixtures were edited by this lane. This is a run of the existing venv,
not a repeat of the two-SDK matrix recorded in `verification.json`.

Remaining URL divergences reproduced against the built TS package are
conservative rejections in Python (`normalize_url`/`quote_id` raise;
`evaluate` returns only `check_error`):

| Input form | TypeScript behavior | Python behavior |
| --- | --- | --- |
| `https:merchant.example/item`, `https:/merchant.example/item`, `https:////merchant.example/item` | Normalizes to `https://merchant.example/item` | Rejects missing or extra authority slashes |
| `https://%6derchant.example/item` | Decodes the host to `merchant.example` | Rejects percent-encoded hosts (existing limit) |
| `https://\u2603.example/item` (literal snowman host) | Accepts `xn--n3h.example` | Rejects Unicode hosts outside the IDNA repertoire (existing limit) |
| An unpaired UTF-16 surrogate in a query (tested U+D800 and U+DFFF) | Replaces with U+FFFD, serialized as `%EF%BF%BD` | Rejects UTF-8 encoding of the surrogate |

These forms have explicit fail-closed regressions. No remaining divergence was
observed in the supported serialization/price-pin table; this review still
does not claim general WHATWG conformance.
