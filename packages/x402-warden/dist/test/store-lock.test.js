import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { FileStore } from './core-only.js';
for (const code of ['EPERM', 'EACCES'])
    for (const persistent of [false, true]) {
        test(`Windows lock ${code}: ${persistent ? 'persistent denial fails closed' : 'transient denial retries'}`, async (t) => {
            const directory = await fs.mkdtemp(join(tmpdir(), 'warden-lock-'));
            const path = join(directory, 'ledger.json'), lock = path + '.lock';
            const originalMkdir = fs.mkdir, platform = Object.getOwnPropertyDescriptor(process, 'platform');
            await fs.writeFile(path, '{"spentAtomic":"7"}');
            if (persistent) {
                await fs.mkdir(lock);
                await fs.writeFile(join(lock, 'owner'), 'original owner');
            }
            let attempts = 0, clock = 0, entered = false;
            try {
                Object.defineProperty(process, 'platform', { value: 'win32' });
                t.mock.method(Date, 'now', () => clock);
                t.mock.method(fs, 'mkdir', async (target, options) => {
                    if (target === lock) {
                        attempts++;
                        clock += 10;
                        if (persistent || attempts <= 2)
                            throw Object.assign(Error('injected delete-pending handle'), { code });
                    }
                    return originalMkdir(target, options);
                });
                syncBuiltinESMExports();
                const store = new FileStore(path, 25);
                const transaction = store.transaction(state => { entered = true; state.spentAtomic = '8'; });
                if (persistent) {
                    await assert.rejects(transaction, /store lock timeout/);
                    assert.equal(entered, false);
                    assert.equal(await fs.readFile(join(lock, 'owner'), 'utf8'), 'original owner');
                    assert.equal(await fs.readFile(path, 'utf8'), '{"spentAtomic":"7"}');
                }
                else {
                    await transaction;
                    assert.equal(entered, true);
                    assert.equal(JSON.parse(await fs.readFile(path, 'utf8')).spentAtomic, '8');
                    await assert.rejects(fs.stat(lock), { code: 'ENOENT' });
                }
                assert.equal(attempts, 3);
            }
            finally {
                t.mock.restoreAll();
                syncBuiltinESMExports();
                Object.defineProperty(process, 'platform', platform);
                await fs.rm(directory, { recursive: true, force: true });
            }
        });
    }
for (const [platform, code] of [['linux', 'EPERM'], ['linux', 'EACCES'], ['win32', 'EIO']]) {
    test(`Lock ${code} on ${platform} propagates immediately`, async (t) => {
        const directory = await fs.mkdtemp(join(tmpdir(), 'warden-lock-error-'));
        const path = join(directory, 'ledger.json'), descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
        const originalMkdir = fs.mkdir, failure = Object.assign(Error('injected permanent failure'), { code });
        let attempts = 0;
        try {
            Object.defineProperty(process, 'platform', { value: platform });
            t.mock.method(fs, 'mkdir', async (target, options) => {
                if (target === path + '.lock') {
                    attempts++;
                    throw failure;
                }
                return originalMkdir(target, options);
            });
            syncBuiltinESMExports();
            await assert.rejects(new FileStore(path).transaction(() => assert.fail('must not enter')), error => error === failure);
            assert.equal(attempts, 1);
        }
        finally {
            t.mock.restoreAll();
            syncBuiltinESMExports();
            Object.defineProperty(process, 'platform', descriptor);
            await fs.rm(directory, { recursive: true, force: true });
        }
    });
}
