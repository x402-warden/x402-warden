import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

test('warden adapter reports the version of the selected module package', { timeout: 10000 }, async () => {
  const root = fileURLToPath(new URL('../.tmp/', import.meta.url));
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(path.join(root, 'warden-version-'));
  const dist = path.join(directory, 'dist');
  const module = path.join(dist, 'index.mjs');
  const adapter = new URL('../adapters/warden.mjs', import.meta.url);
  try {
    await mkdir(dist);
    await writeFile(path.join(directory, 'package.json'), '{"version":"0.8.7"}');
    await writeFile(module, 'export function guard() {}\n');
    async function reportedVersion() {
      const worker = new Worker(adapter, {
        env: { ...process.env, GAUNTLET_WARDEN_MODULE: module },
        workerData: { gauntletInput: {
          protocol: 'x402-gauntlet/1', url: 'http://127.0.0.1/s/version',
          warmup_calls: 0, evaluation_calls: 0, contract: {},
        } },
      });
      try {
        const [result] = await once(worker, 'message');
        return result.subject.version;
      } finally {
        await worker.terminate();
      }
    }
    assert.equal(await reportedVersion(), '0.8.7');
    await writeFile(path.join(dist, 'package.json'), '{"private":true}');
    assert.equal(await reportedVersion(), 'unknown');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
