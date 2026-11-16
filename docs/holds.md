# Resolving payment holds

Expiry, timeout and a missing receipt do not prove no money moved. Inspect holds
with listUnresolvedReservations / list_unresolved_reservations. Resolve solely
with final operator, authenticated chain or facilitator evidence identifying the
reservation or authorization. The library does no authentication: whoever can
call resolution on this store controls this payer ledger. Keep resolution in an
operator script rather than agent-reachable code.

Run all examples from the repository with `npm run test:examples --prefix
packages/x402-warden`. Build dependencies and the Python package must already
be installed. The runner uses `PYTHON` when set, otherwise the guard's local
virtual environment or `python`. No wallet, network or SDK keys are needed.

Every example creates and cleans up its own FileStore in the OS temporary
directory. Shared [JavaScript fixtures](../examples/holds/lib/fixture.mjs) and
[Python fixtures](../examples/holds/lib/fixture.py) create inert authorizations
and fixed-clock evidence. This evidence is synthetic; production operators must
supply independently authenticated final evidence for the exact ID.

The `runnable=...` fences below are the complete example files, checked byte for
byte by [the checker](../examples/holds/check_doc_examples.mjs), including line
endings and the final newline. Every top-level example must appear in this guide.

### Inspect and resolve

These examples show a hold after expiry, a final debit with provenance, and a
repeated resolution across restart that debits once.

[examples/holds/read-resolve.mjs](../examples/holds/read-resolve.mjs)

```js runnable=examples/holds/read-resolve.mjs
import assert from 'node:assert/strict';
import { FileStore, listUnresolvedReservations, resolveReservation } from '../../packages/x402-warden/dist/index.js';
import { at, evidence, client, temporaryStore, balances } from './lib/fixture.mjs';

await temporaryStore(async (store, path) => {
  const id = await client(store).create('first');
  const expired = new Date(at.getTime() + 61_000);
  const holds = await listUnresolvedReservations(new FileStore(path), expired);
  assert.equal(holds.length, 1);
  assert.equal(holds[0].authorizationId, id);
  await balances(store, '0', '0', '100000');
  await resolveReservation(store, id, 'debited', evidence, expired);
  await resolveReservation(new FileStore(path), id, 'debited', evidence, expired);
  assert.deepEqual(await listUnresolvedReservations(store, expired), []);
  await balances(store, '100000', '0', '0');
  const resolved = (await store.get()).reservations[holds[0].key];
  assert.equal(resolved.resolutions.length, 1);
  assert.equal(resolved.resolution.transaction, evidence.transaction);
});
```

[examples/holds/read_resolve.py](../examples/holds/read_resolve.py)

```python runnable=examples/holds/read_resolve.py
from x402_warden import FileStore, list_unresolved_reservations, resolve_reservation
from lib.fixture import AT, EVIDENCE, client, create, temporary_store, balances

with temporary_store() as (store, path):
    aid = create(client(store))
    expired = AT + 61_000
    holds = list_unresolved_reservations(FileStore(path), expired)
    assert len(holds) == 1
    assert holds[0]['authorizationId'] == aid
    balances(store, '0', '0', '100000')
    resolve_reservation(store, aid, 'debited', EVIDENCE, expired)
    resolve_reservation(FileStore(path), aid, 'debited', EVIDENCE, expired)
    assert list_unresolved_reservations(store, expired) == []
    balances(store, '100000', '0', '0')
    resolved = store.get()['reservations'][holds[0]['key']]
    assert len(resolved['resolutions']) == 1
    assert resolved['resolution']['transaction'] == EVIDENCE['transaction']
```

Use not_debited solely for definitive no historical debit. Evidence requires a
nonblank note. The ledger stores the latest resolution and ordered resolutions
history with observation timestamps. Repeating an outcome is a no-op; conflicting
outcomes error, except late success after release: it debits once and preserves
both entries, even across restart. recordSettlement / record_settlement and
successful receipts also record late positive evidence after manual release.

After a crash, verify the old writer is stopped before manually removing a stale
lock directory. Preserve the ledger and all terminal IDs; reopen FileStore and
inspect before resolving. Missing schemaVersion migrates to 1 at next commit;
a future version refuses to load. Never discard a ledger to restore capacity.

### Lock recovery (isolated fixture)

These scripts simulate a lock left by a stopped writer, assert that opening the
store blocks without changing ledger bytes, then remove that fixture lock.
They preserve the original authorization identity through inspection and
resolution. Do not run lock removal against a live writer.

[examples/holds/lock-recovery.mjs](../examples/holds/lock-recovery.mjs)

```js runnable=examples/holds/lock-recovery.mjs
import assert from 'node:assert/strict';
import { mkdir, rmdir, readFile } from 'node:fs/promises';
import { FileStore, listUnresolvedReservations, resolveReservation } from '../../packages/x402-warden/dist/index.js';
import { at, evidence, client, temporaryStore, balances } from './lib/fixture.mjs';

await temporaryStore(async (store, path) => {
  const id = await client(store).create('first');
  const ledger = await readFile(path);
  // Simulate a stale lock. This example owns the fixture and has no live writer.
  await mkdir(path + '.lock');
  await assert.rejects(listUnresolvedReservations(new FileStore(path, 0), at), /store lock timeout/);
  assert.deepEqual(await readFile(path), ledger);
  // In production, independently verify the old writer has stopped first.
  await rmdir(path + '.lock');
  store = new FileStore(path);
  const expired = new Date(at.getTime() + 61_000);
  const holds = await listUnresolvedReservations(store, expired);
  assert.equal(holds[0].authorizationId, id);
  await resolveReservation(store, id, 'debited', evidence, expired);
  await balances(store, '100000', '0', '0');
  assert.equal(Object.keys((await new FileStore(path).get()).reservations).length, 1);
});
```

[examples/holds/lock_recovery.py](../examples/holds/lock_recovery.py)

```python runnable=examples/holds/lock_recovery.py
from unittest import TestCase
from x402_warden import FileStore, list_unresolved_reservations, resolve_reservation
from lib.fixture import AT, EVIDENCE, client, create, temporary_store, balances

with temporary_store() as (store, path):
    aid = create(client(store))
    ledger = path.read_bytes()
    lock = path.with_name(path.name + '.lock')
    # Simulate a stale lock. This example owns the fixture and has no live writer.
    lock.mkdir()
    with TestCase().assertRaisesRegex(TimeoutError, 'lock timeout'):
        FileStore(path, lock_timeout_ms=0).get()
    assert path.read_bytes() == ledger
    # In production, independently verify the old writer has stopped first.
    lock.rmdir()
    store = FileStore(path)
    expired = AT + 61_000
    holds = list_unresolved_reservations(store, expired)
    assert holds[0]['authorizationId'] == aid
    resolve_reservation(store, aid, 'debited', EVIDENCE, expired)
    balances(store, '100000', '0', '0')
    assert len(FileStore(path).get()['reservations']) == 1
```

## Failed cancellation

If a facilitator cancel call rejects, the integration must call
`recordPaymentFailure(store, authorizationId, {phase:'cancel',code:upstreamCode})`
(Python: `record_payment_failure`, same dictionary keys). The client guard cannot
observe a server-side cancel call automatically. Never infer successful cancellation
from the original verify/settle error or an empty transaction.

This records cancelUnknown and retains identity. An active hold moves to unresolved;
a prior positive receipt keeps its debit. Either case blocks automatic creation for
the same economic intent (resource URL, scheme, network, asset, payee and amount),
even if quote metadata/timeouts change. Inspection includes these records. Expiry
opt-in cannot refund a cancellation-unknown hold. FileStore preserves this across
restart. Trusted resolution clears the replacement block; positive receipts
still debit once. A prior positive debit cannot be resolved as not_debited.

Resolution evidence also accepts resolvedBy, evidenceSource and observedAt (epoch
milliseconds, not in the future). Supply the actual operator/service identity and
lookup reference. For backward compatibility omitted fields are recorded as
`unspecified:<source>`, source, and resolution time respectively; those defaults
are not authenticated identity. The existing at field is the resolution time.

The following examples cover cancellation failure both with and without a prior
positive receipt. They reopen the store, block a changed quote for the same
intent until trusted resolution, and preserve a prior debit.

[examples/holds/cancel-failure.mjs](../examples/holds/cancel-failure.mjs)

```js runnable=examples/holds/cancel-failure.mjs
import assert from 'node:assert/strict';
import { FileStore, listUnresolvedReservations, recordPaymentFailure, resolveReservation, recordSettlement } from '../../packages/x402-warden/dist/index.js';
import { at, evidence, client, temporaryStore, balances } from './lib/fixture.mjs';

for (const priorDebit of [false, true]) await temporaryStore(async (store, path) => {
  const id = await client(store, { releaseUnresolvedAfterExpiry: true }).create('first');
  if (priorDebit) await recordSettlement(store, id, { final: true, success: true }, at);
  await recordPaymentFailure(store, id, { phase: 'cancel', code: 'facilitator_unavailable' }, at);
  store = new FileStore(path);
  const expired = new Date(at.getTime() + 61_000);
  const holds = await listUnresolvedReservations(store, expired);
  assert.equal(holds.length, 1);
  assert.equal(holds[0].cancelUnknown, true);
  await balances(store, priorDebit ? '100000' : '0', '0', priorDebit ? '0' : '100000');
  const restarted = client(store, { releaseUnresolvedAfterExpiry: true });
  await assert.rejects(restarted.create('replacement', { maxTimeoutSeconds: 120, extra: { name: 'USDC' } }), /cancel_outcome_unknown/);
  if (priorDebit) await assert.rejects(resolveReservation(store, id, 'not_debited', evidence, expired), /conflicting resolution/);
  await resolveReservation(store, id, priorDebit ? 'debited' : 'not_debited', {
    ...evidence, note: priorDebit ? 'Final debit confirmed' : 'Definitive no historical debit confirmed',
  }, expired);
  assert.deepEqual(await listUnresolvedReservations(store, expired), []);
  await restarted.create('replacement');
  await balances(store, priorDebit ? '100000' : '0', '100000', '0');
});
```

[examples/holds/cancel_failure.py](../examples/holds/cancel_failure.py)

```python runnable=examples/holds/cancel_failure.py
from unittest import TestCase
from x402_warden import (FileStore, list_unresolved_reservations,
                             record_payment_failure, resolve_reservation, record_settlement)
from lib.fixture import AT, EVIDENCE, client, create, temporary_store, balances

for prior_debit in (False, True):
    with temporary_store() as (store, path):
        aid = create(client(store, releaseUnresolvedAfterExpiry=True))
        if prior_debit:
            record_settlement(store, aid, dict(final=True, success=True), AT)
        record_payment_failure(store, aid, dict(phase='cancel', code='facilitator_unavailable'), AT)
        store = FileStore(path)
        expired = AT + 61_000
        holds = list_unresolved_reservations(store, expired)
        assert len(holds) == 1
        assert holds[0]['cancelUnknown'] is True
        balances(store, '100000' if prior_debit else '0', '0', '0' if prior_debit else '100000')
        restarted = client(store, releaseUnresolvedAfterExpiry=True)
        with TestCase().assertRaisesRegex(Exception, 'cancel_outcome_unknown'):
            create(restarted, timeout=120)
        if prior_debit:
            with TestCase().assertRaisesRegex(ValueError, 'conflicting resolution'):
                resolve_reservation(store, aid, 'not_debited', EVIDENCE, expired)
        proof = {**EVIDENCE, 'note': 'Final debit confirmed' if prior_debit else 'Definitive no historical debit confirmed'}
        resolve_reservation(store, aid, 'debited' if prior_debit else 'not_debited', proof, expired)
        assert list_unresolved_reservations(store, expired) == []
        create(restarted)
        balances(store, '100000' if prior_debit else '0', '100000', '0')
```

## Lost response and retry

A seller can receive an authorization while its response is lost. A new fetch
of the same purchase can receive a fresh 402 and create a second authorization.
There is no logical-purchase idempotency API in 1.0. Both signatures can be used;
keep both holds even though the application wanted one purchase.

1. Preserve the ledger and both original payloads/authorization IDs when the
   paid request times out. Do not release the original hold on transport failure.
2. Prefer checking the original authorization's final outcome before retrying.
   If a retry is necessary, budget for another authorization and capture its ID.
3. Inspect `store.get().reservations` (TS: `await store.get()`); signed holds are
   initially uncertain, and appear in `listUnresolvedReservations` /
   `list_unresolved_reservations` after expiry or day rollover. Neither timeout
   nor expiry proves no historical debit.
4. Obtain trusted final evidence for each ID independently. Resolve a confirmed
   debit with `resolveReservation(store, firstId, 'debited', evidence)` (Python:
   `resolve_reservation(store, first_id, 'debited', evidence)`). Leave the second
   hold until its own final outcome is known. Definitive no-debit evidence
   permits releasing it.

For two $0.10 authorizations under a $0.30 cap, the lost-response retry must show
`spent=0, pending=200000` atomic units. Resolving the original as debited changes
this to `spent=100000, pending=100000`. Repeating that resolution or receiving
a late successful callback for the original leaves those balances unchanged.
After expiry the remaining pending amount moves to unresolved without freeing
capacity. Do not erase either terminal identity or reuse evidence for the other.

These examples reproduce the accounting recipe with inert payloads: two holds,
one final debit, duplicate resolution and a late successful callback, then
expiry and independent resolution of the second ID. Both terminal IDs survive.

[examples/holds/lost-response.mjs](../examples/holds/lost-response.mjs)

```js runnable=examples/holds/lost-response.mjs
import assert from 'node:assert/strict';
import { FileStore, listUnresolvedReservations, resolveReservation, recordSettlement } from '../../packages/x402-warden/dist/index.js';
import { at, evidence, client, temporaryStore, balances } from './lib/fixture.mjs';

await temporaryStore(async (store, path) => {
  const payer = client(store);
  const firstId = await payer.create('first');
  // Both paid responses were lost; neither transport failure releases a hold.
  const secondId = await payer.create('retry');
  assert.notEqual(firstId, secondId);
  await balances(store, '0', '200000', '0');
  await resolveReservation(store, firstId, 'debited', evidence, at);
  await resolveReservation(new FileStore(path), firstId, 'debited', evidence, at);
  await recordSettlement(store, firstId, { final: true, success: true, transaction: evidence.transaction }, at);
  await balances(store, '100000', '100000', '0');
  const expired = new Date(at.getTime() + 61_000);
  const holds = await listUnresolvedReservations(store, expired);
  assert.deepEqual(holds.map(r => r.authorizationId), [secondId]);
  await balances(store, '100000', '0', '100000');
  // Only this second ID's independent final evidence permits releasing it.
  await resolveReservation(store, secondId, 'not_debited', {
    source: 'operator', note: 'Retry ID independently verified: no historical debit',
  }, expired);
  await balances(store, '100000', '0', '0');
  assert.equal(Object.keys((await new FileStore(path).get()).reservations).length, 2);
});
```

[examples/holds/lost_response.py](../examples/holds/lost_response.py)

```python runnable=examples/holds/lost_response.py
from x402_warden import FileStore, list_unresolved_reservations, resolve_reservation, record_settlement
from lib.fixture import AT, EVIDENCE, client, create, temporary_store, balances

with temporary_store() as (store, path):
    payer = client(store)
    first_id = create(payer)
    # Both paid responses were lost; neither transport failure releases a hold.
    second_id = create(payer)
    assert first_id != second_id
    balances(store, '0', '200000', '0')
    resolve_reservation(store, first_id, 'debited', EVIDENCE, AT)
    resolve_reservation(FileStore(path), first_id, 'debited', EVIDENCE, AT)
    record_settlement(store, first_id, dict(final=True, success=True, transaction=EVIDENCE['transaction']), AT)
    balances(store, '100000', '100000', '0')
    expired = AT + 61_000
    holds = list_unresolved_reservations(store, expired)
    assert [r['authorizationId'] for r in holds] == [second_id]
    balances(store, '100000', '0', '100000')
    # Only this second ID's independent final evidence permits releasing it.
    resolve_reservation(store, second_id, 'not_debited', dict(
        source='operator', note='Retry ID independently verified: no historical debit'), expired)
    balances(store, '100000', '0', '0')
    assert len(FileStore(path).get()['reservations']) == 2
```

Executable evidence: `gauntlet/known-gaps.mjs`, exercised by
`gauntlet/test/known-gaps.test.mjs`, uses the official fetch SDK with an inert
seller transport that loses both paid responses. This accounting case runs
separately from the scored enforcement scenarios. The package regression
suites preserve the original single-signature expectation as a documented known
limitation; they also verify that no capacity is silently refunded.

## Related guides

Read [options](options.md), [reason codes](reason-codes.md),
[limitations](limitations.md) and [trust boundary](trust-boundary.md).
Executable accounting evidence lives in [gauntlet/known-gaps.mjs](../gauntlet/known-gaps.mjs)
and [gauntlet/test/known-gaps.test.mjs](../gauntlet/test/known-gaps.test.mjs).
