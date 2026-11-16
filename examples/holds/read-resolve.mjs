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
