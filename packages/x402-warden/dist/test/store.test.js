import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { FileStore, MemoryStore } from './core-only.js';
const opts = { now: Date.parse('2026-11-11T00:00:00Z'),
    reservation: { quoteId: 'test-quote', url: 'https://merchant.example/', payTo: 'test-payee', signatureState: 'unsigned' },
    check: state => BigInt(state.pendingAtomic ?? '0') + BigInt(state.spentAtomic ?? '0') + 100000n > 100000n
        ? { decision: 'block', reasons: ['max_daily'] } : { decision: 'allow', reasons: [] } };
test('6 durable store: independent instances atomically enforce the same daily budget', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'warden-store-'));
    try {
        const path = join(dir, 'payer.json');
        const stores = Array.from({ length: 12 }, () => new FileStore(path));
        const results = await Promise.all(stores.map((s, i) => s.reserve(String(i), '100000', 60000, opts)));
        assert.equal(results.filter(r => r.decision === 'allow').length, 1);
        const restart = new FileStore(path), state = await restart.get();
        assert.equal(state.pendingAtomic, '100000');
        assert.equal(Object.values(state.reservations ?? {}).length, 1);
        assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), state);
        await assert.rejects(restart.transaction(state => { state.pendingAtomic = '0'; throw Error('rollback'); }));
        assert.equal((await restart.get()).pendingAtomic, '100000');
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});
test('6 durable store: reserves serialize across independent workers', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'warden-process-'));
    try {
        const path = join(dir, 'payer.json'), module = new URL('../index.js', import.meta.url).href;
        const script = `const { parentPort, workerData } = require('node:worker_threads');
      (async () => { const { FileStore } = await import(${JSON.stringify(module)});
      const store = new FileStore(workerData.path);
      const result = await store.reserve(workerData.key, '100000', 60000, {
        now: ${opts.now}, reservation: ${JSON.stringify(opts.reservation)},
        check: s => ({ decision: BigInt(s.pendingAtomic ?? '0') >= 100000n ? 'block' : 'allow', reasons: [] })
      }); parentPort.postMessage(result.decision); })().catch(e => { throw e; });`;
        const child = (i) => new Promise((resolve, reject) => {
            const worker = new Worker(script, { eval: true, workerData: { path, key: String(i) } });
            let out = '';
            worker.on('message', x => { out = x; });
            worker.on('error', reject);
            worker.on('exit', code => code === 0 ? resolve(out) : reject(Error('worker failed ' + code)));
        });
        const results = await Promise.all(Array.from({ length: 8 }, (_, i) => child(i)));
        assert.equal(results.filter(r => r === 'allow').length, 1);
        assert.equal((await new FileStore(path).get()).pendingAtomic, '100000');
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});
test('6 durable store: corruption and abandoned locks fail closed', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'warden-corrupt-'));
    try {
        const path = join(dir, 'payer.json'), store = new FileStore(path, 0);
        await writeFile(path, '{broken');
        await assert.rejects(store.reserve('a', '100000', 60000, opts));
        await writeFile(path, '{}');
        await mkdir(path + '.lock');
        await assert.rejects(store.reserve('a', '100000', 60000, opts), /lock timeout/);
        assert.equal(await readFile(path, 'utf8'), '{}');
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
});
test('atomic reserve contract: rejected checks, thrown commits, duplicate keys and expiry', async () => {
    const store = new MemoryStore();
    assert.throws(() => store.reserve('x', '100000', 60000, { ...opts, commit: state => { state.prices = {}; throw Error('rollback'); } }));
    assert.deepEqual(await store.get(), { schemaVersion: 1 });
    assert.equal((await store.reserve('x', '100000', 60000, opts)).decision, 'allow');
    assert.deepEqual(await store.reserve('x', '100000', 60000, opts), { decision: 'block', reasons: ['reservation_conflict'] });
    assert.equal((await store.reserve('y', '100000', 60000, { ...opts, now: opts.now + 60000 })).decision, 'allow');
    const state = await store.get();
    assert.equal(state.reservations.x.status, 'released');
    assert.equal(state.pendingAtomic, '100000');
});
test('ledger corruption cannot hide active reservations or accept numeric totals', () => {
    const store = new MemoryStore();
    store.reserve('x', '100000', 60000, opts);
    const state = store.get();
    state.pendingAtomic = '0';
    store.set(state);
    assert.throws(() => store.reserve('y', '100000', 60000, opts), /ledger/);
    store.set({ day: '2026-11-11', pendingAtomic: 100000 });
    assert.throws(() => store.reserve('y', '100000', 60000, opts), /ledger/);
});
