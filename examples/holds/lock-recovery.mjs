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
