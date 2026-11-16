# Trust boundary and supported configurations

The guard is an in-process hook. An alternate signing path bypasses it.
Keep signer access, client construction, policy, ledger and trusted resolution
APIs outside agent-controlled code. Callers must authenticate settlement evidence.

MemoryStore is the default and caps are optional. Production requires FileStore
and explicit maxPerCallUsd and maxDailyUsd caps, one shared ledger per payer, and
all writers using the same locking protocol. Preserve terminal IDs.

Supported configurations:

- MemoryStore: tests or explicitly ephemeral single-process use.
- FileStore: local one-host filesystem with cooperating processes. Crashed locks
  block; operator recovery requires stopping the old writer before recovery.
- Official SDK guarded creation/response hooks; HTTP helpers capture observed URLs.
  Callers without HTTP transport supply a trusted request URL or explicitly opt out.
- Existing supported exact scheme/network/asset combinations accepted by policy.

Durability is local to one host, not distributed. NFS and multi-host writers are
unsupported. The Windows path skips POSIX parent-directory fsync, so renamed
directory entries may be lost across power failure on Windows.

Observed URL checks default to origin plus path and any query asserted by the
requirements resource. `urlBinding: 'exact'` always binds the query; `'origin'`
is the explicit legacy opt-out. Method and body are not bound. Settlement does
not prove useful response delivery.

## Signed authorization validation and identity

At reserve time the ledger records reservedAt, approvedTerms and the configured
authorizationLimitSeconds (default 300). Recognized EIP-3009 and Permit2 payloads
must match the approved payee, amount, asset and network in their signed fields
and accepted envelope for v2. V1 has no accepted envelope: its top-level scheme
and network and signed authorization fields are checked against the reserved
approvedTerms. Its asset comes from that trusted reservation, with any supplied
EIP-712 token domain also checked. EIP-3009 validBefore / Permit2 deadline must be no later
than reservedAt + the policy ceiling. Equality passes. Validation runs before
merging a duplicate: an invalid signature retains its hold and identity, even
when another signature uses the same nonce. Rejected signatures cannot receive
an expiry refund through the expiry-refund opt-in. An already-created signature can
still settle after the guard rejects it.

EIP-3009 identity is network + token domain/contract + payer/from + nonce.
Permit2 identity is network + Permit2 domain/contract + signing account/from + nonce +
spender + normalized witness. Signature bytes, resource envelopes and unrelated
extensions do not change identity. Decimal/hex nonce encodings and address case
normalize. Equivalent valid authorizations reuse the original hold/debit; a
second creation is rejected and its redundant reservation is marked duplicateOf.
This release follows identity proof, never an error code alone.

The guard validates structure, not cryptographic signatures or the signer's actual
EIP-712 request. Signers and scheme implementations are trusted. Opaque schemes
retain whole-wire identities and indefinite holds; these changes add no scheme
or chain support. URL binding does not inspect the request method/body or the
cryptographic signing request.

Upgrade note: recognized EVM authorizationId values now use auth:eip3009:v1: or
auth:permit2:v1:. Older auth:v2: hashes cannot reveal a nonce. Matching old records
without approvedTerms block replacement solely while non-terminal and carrying
the legacy EVM markers (an EVM payee and a finite authorization expiry below the
maximum-timestamp sentinel). Opaque/non-EVM whole-wire records and terminal
reservations do not trigger this barrier. Affected records block until the original wire payload is
observed through the guarded response API (a receipt is optional for identity
observation). That observation preserves legacyAuthorizationId, so existing
operator references remain usable. Different envelopes cannot be matched to an
unobserved old hash; retain the old ledger and original payload. Old opaque
payloads still use auth:v2:. Resolution defaults preserve older call signatures;
provide explicit provenance for operator audits.

## Authentication and retry limitations

A SIWx authentication HTTP hook can sign login headers before the SDK asks the
payment guard to evaluate a quote. This includes challenges with foreign domain,
URI or resources when the authentication signer itself does not validate them.
Payment limits and observed-URL capture do not protect this earlier signing
boundary. The inert signer in `gauntlet/known-gaps.mjs` demonstrates ordering;
it makes no claim that an upstream SIWx implementation accepts foreign
challenges. Doctor's authentication fixture exercises its existing `SIWX001` rule.

Method/body binding, SIWx signing-boundary enforcement, and idempotent retry are
known limitations. Regression tests retain the original prevention expectations
as TS TODOs / Python strict xfails, linked here or to [holds.md](holds.md).
The separate Gauntlet known-gaps/accounting list is outside the enforcement
score. A lost response followed by a retry can authorize a second
payment; [retain and reconcile both holds](holds.md#lost-response-and-retry).

Receipt transaction IDs are checked solely for the requirements network's syntax.
`success: true` still debits when the ID is absent, empty, all zero or malformed,
but emits `receipt_unverified` and teaches no pin or price under settlement
learning. A well-formed fabricated ID can still pass this syntax check. The guard
does not query chain state for receipt validation or authenticate server claims.

## Reference links

Use the [limitations table](limitations.md) for case and pending-test paths,
[threat model](threat-model.md) for attacker capabilities, and
[options](options.md) for defaults. The executable SIWx and retry cases are in
[gauntlet/known-gaps.mjs](../gauntlet/known-gaps.mjs). Returned-field checks are in
[authorization.test.ts](../packages/x402-warden/test/authorization.test.ts);
[store.ts](../packages/x402-warden/src/store.ts) defines persistence behavior.
