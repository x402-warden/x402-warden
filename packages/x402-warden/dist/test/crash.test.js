import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, stat, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FileStore, reconcileReservations, resolveReservation, evaluate } from '../index.js';
const targets = ['reserve.temp_synced', 'reserve.renamed', 'sign.temp_synced', 'sign.renamed', 'sign.produced', 'bind.temp_synced', 'bind.renamed', 'resolve.temp_synced', 'resolve.renamed', 'resolve.directory_synced'];
for (const target of targets)
    test('process kill: ' + target, async () => {
        const dir = await mkdtemp(join(tmpdir(), 'warden-kill-')), path = join(dir, 'ledger.json');
        try {
            const result = spawnSync(process.execPath, [fileURLToPath(new URL('./fixtures/crash-child.js', import.meta.url)), path, target], { stdio: 'inherit', timeout: 15000, windowsHide: true });
            assert.ifError(result.error);
            assert.ok(result.signal === 'SIGKILL' || result.status === 1 || result.status === 137, `child termination: ${result.status}/${result.signal}`);
            assert.equal(await readFile(path + '.fault', 'utf8'), target);
            if (target !== 'sign.produced') {
                // A killed lock holder cannot be automatically stolen, regardless of lock age.
                await assert.rejects(new FileStore(path, 0).transaction(() => { }), /lock timeout/);
                assert.ok((await stat(path + '.lock')).isDirectory());
                // Operator recovery only after spawnSync has reaped the terminated writer.
                const lock = resolve(path + '.lock');
                assert.ok(lock.startsWith(resolve(dir) + sep));
                await rm(lock, { recursive: true });
            }
            const store = new FileStore(path, 0);
            const before = await store.get(), r = Object.values(before.reservations ?? {})[0];
            if (target === 'reserve.temp_synced') {
                assert.equal(r, undefined);
                return;
            } // No committed reservation and no signer invocation.
            assert.ok(r);
            assert.equal(r.amount, '100000');
            await reconcileReservations(store, new Date('2026-11-12T14:00:00Z'));
            const state = await store.get();
            const occupied = BigInt(state.pendingAtomic ?? '0') + BigInt(state.unresolvedAtomic ?? '0') + BigInt(state.spentAtomic ?? '0');
            // Only a durably unsigned pre-sign crash may expire without evidence.
            const unsigned = target === 'reserve.renamed' || target === 'sign.temp_synced';
            assert.equal(occupied, unsigned ? 0n : 100000n);
            const req = { scheme: 'exact', network: 'eip155:8453', asset: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', payTo: r.payTo, amount: '1', maxTimeoutSeconds: 60, resource: r.url };
            const decision = await store.reserve('replacement', '1', 60000, { now: 1794492000000, reservation: { quoteId: 'q', url: r.url, payTo: r.payTo }, check: s => evaluate({ maxDailyUsd: '0.1' }, s, req, {}) });
            assert.equal(decision.decision, unsigned ? 'allow' : 'block');
            // Replaying trusted evidence after a kill during resolution never doubles debit.
            if (!unsigned) {
                for (let i = 0; i < 2; i++)
                    await resolveReservation(store, r.key, 'debited', { source: 'operator', note: 'recovered final evidence' }, new Date('2026-11-12T14:00:00Z'));
                assert.equal((await store.get()).spentAtomic, '100000');
            }
        }
        finally {
            const absolute = resolve(dir);
            assert.ok(absolute.includes('warden-kill-'));
            await rm(absolute, { recursive: true, force: true });
        }
    });
