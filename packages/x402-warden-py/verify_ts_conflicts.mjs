// Read-only, in-memory transpilation of current Lane A sources.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const packageDir = resolve(here, '../x402-warden');
const require = createRequire(resolve(packageDir, 'package.json'));
const ts = require('typescript');
function loadTs(filename) {
  const source = readFileSync(filename, 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022
  }}).outputText;
  const localRequire = createRequire(filename);
  const requireSource = name => name.startsWith('.') && name.endsWith('.js')
    ? loadTs(resolve(dirname(filename), name.slice(0, -3) + '.ts')) : localRequire(name);
  const module = { exports: {} };
  new Function('require', 'module', 'exports', compiled)(requireSource, module, module.exports);
  return module.exports;
}
const { guard, MemoryStore, evaluate } = loadTs(resolve(packageDir, 'src/index.ts'));
const { UpstreamHookOrderDouble } = loadTs(resolve(packageDir, 'test/upstream-hook-order-double.ts'));
const req = { scheme: 'exact', network: 'eip155:8453',
  asset: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', payTo: '0x' + '11'.repeat(20),
  amount: '100000', maxTimeoutSeconds: 60, resource: 'https://merchant.example/item' };
const store = new MemoryStore(), diagnostics = [];
const c = guard(new UpstreamHookOrderDouble(), {}, { store, onDiagnostic: d => diagnostics.push(d.code) });
for (let i = 0; i < 2; i++) {
  const payload = await c.create({ selectedRequirements: { ...req }, paymentRequired: {} }, async () => ({ payload: { nonce: i } }));
  const ctx = { requirements: req, paymentPayload: payload, settleResponse: { success: true, transaction: 'same-tx' } };
  await c.response(ctx);
  await c.response({ ...ctx });
}
const result = { duplicateCallbacks: { diagnostics, spent: store.get().spentAtomic },
  invalidAllowlist: evaluate({ allowedNetworks: ['eip155:8453', 'eip155:8453'] }, {}, req, {}) };
const originalMode = new MemoryStore();
await originalMode.reserve('hold', '100000', 60000, { now: Date.now(),
  reservation: { quoteId: 'quote:test', url: req.resource, payTo: req.payTo, tofu: 'off', authorizationId: 'auth:test' },
  check: () => ({ decision: 'allow', reasons: [] }) });
const changed = guard(new UpstreamHookOrderDouble(), { tofu: 'settlement' }, { store: originalMode });
// Use the full payload hash to match the durable reservation across a restart.
const { authorizationId } = loadTs(resolve(packageDir, 'src/index.ts'));
const payload = { nonce: 'restart' };
originalMode.transaction(state => { state.reservations.hold.authorizationId = authorizationId(payload); });
await changed.response({ requirements: req, paymentPayload: payload, settleResponse: { success: true } });
result.responseOriginalTofu = { original: 'off', current: 'settlement', pins: originalMode.get().payToPins };
writeFileSync(new URL('./ts-discrepancies.json', import.meta.url), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result));

