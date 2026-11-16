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
