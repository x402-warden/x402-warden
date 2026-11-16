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
