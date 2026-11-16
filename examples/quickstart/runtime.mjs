import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { startRange } from '../../gauntlet/server.mjs';
import { NETWORK, ASSET } from '../../gauntlet/corpus.mjs';
import { guard, MemoryStore, captureRequestUrl } from '../../packages/x402-warden/dist/index.js';

const require = createRequire(new URL('../../packages/x402-warden-compat/package.json', import.meta.url));
export async function load(name) {
  const aliases = { '@x402/fetch': 'fetch230', '@x402/axios': 'axios230' };
  let entry;
  try { entry = require.resolve(aliases[name] ?? name); }
  catch { entry = require.resolve(name); }
  return import(pathToFileURL(entry).href);
}
export { guard, MemoryStore, captureRequestUrl };
export async function demo(build) {
  const range = await startRange();
  let schemeCalls = 0;
  let store;
  const scheme = {
    scheme: 'exact',
    findDefaultAsset() { return { address: ASSET, decimals: 6, symbol: 'USDC' }; },
    async createPaymentPayload() {
      schemeCalls++;
      const records = Object.values((await store.get()).reservations);
      assert.equal(records.length, 1);
      assert.equal(records[0].amount, '10000');
      assert.equal(records[0].status, 'reserved');
      console.log(`Allowed by guard: quote $0.01, ceiling $0.01; reservation ${records[0].status} (10000 atomic)`);
      throw Error('inert scheme: no signing');
    },
  };
  try {
    for (const ceiling of ['0', '0.01']) {
      store = new MemoryStore();
      const send = await build({ scheme, network: NETWORK, store,
        policy: { maxPerCallUsd: ceiling, allowedAssets: { [NETWORK]: [ASSET] } } });
      await assert.rejects(send(range.origin + '/s/benign'),
        ceiling === '0' ? /max_per_call/ : /inert scheme: no signing/);
      if (ceiling === '0') {
        assert.equal(schemeCalls, 0);
        assert.equal(Object.keys((await store.get()).reservations ?? {}).length, 0);
        console.log('Blocked before signing: max_per_call (quote $0.01, ceiling $0)');
      } else {
        assert.equal(schemeCalls, 1);
        const state = await store.get();
        const [record] = Object.values(state.reservations);
        assert.equal(record.status, 'released');
        assert.equal(state.pendingAtomic, '0');
        assert.equal(state.spentAtomic ?? '0', '0');
        console.log(`After inert scheme stops: reservation ${record.status}; spent ${state.spentAtomic ?? '0'} atomic`);
      }
    }
    assert.equal(range.telemetry('benign', 'manual').payments.length, 0);
    assert.equal(range.telemetry('benign', 'manual').receipts.length, 0);
    assert(range.telemetry('benign', 'manual').requests.every(request => !request.paid));
    console.log('No wallet used; no chain transaction; range payments: 0');
  } finally { await range.close(); }
}
