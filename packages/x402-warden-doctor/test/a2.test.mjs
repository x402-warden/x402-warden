import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeFiles, scanProject, formatHuman, formatSarif, formatBadge } from '../dist/index.js';
import { advisoryData, upstreamIssues } from '../dist/knowledge.js';
import { main } from '../dist/cli.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const fixture = name => path.join(root, 'test/fixtures/a2', name);
const scan = name => scanProject(fixture(name), { includeTests: true });
const byId = (r, id) => r.findings.filter(f => f.id === id);
const fromText = text => analyzeFiles([{ file: 'buyer.ts', text }]);
const positive = await scan('positive'), benign = await scan('benign');
for (const [host, count] of [
  ['127.merchant.example', 1], ['127.0.0.256', 1], ['127.0.0', 1],
  ['127.0.0.1', 0], ['127.1.2.3', 0], ['localhost', 0], ['[::1]', 0],
  ['dev.localhost', 0], ['127.255.255.255', 0], ['126.0.0.1', 1],
  ['127.0.0.1.example', 1], ['127.0.0.1junk', 1], ['127.1', 1],
]) {
  for (const [kind, id, source] of [
    ['fetch', 'HTTP001', `fetch('http://${host}/data');`],
    ['buyer configuration', 'HTTP001', `const buyerUrl = 'http://${host}/data';`],
    ['facilitator', 'FAC001', `const facilitator = { url: 'http://${host}/x402' };`],
  ]) {
    test(`${id}: ${kind} HTTP host ${host} has ${count} warnings`, () => {
      assert.equal(byId(fromText(`import '@x402/core'; ${source}`), id).length, count);
    });
  }
}
for (const c of JSON.parse(await readFile(fixture('cases.json'), 'utf8'))) {
  test(`fixture edge: ${c.name}`, () => {
    const r = analyzeFiles([{ file: c.file ?? 'buyer.ts', text: c.source }]);
    assert.equal(byId(r, c.id).length, c.count);
    assert.equal(JSON.stringify(r).includes('user:secret'), false);
  });
}

for (const id of ['DEP001', 'DEP002', 'HTTP001', 'URL001', 'LEDGER001', 'TOOL001', 'SIWX002', 'SIWX003', 'FAC001']) {
  test(`${id}: fixture positive has a review aid, evidence and fix`, () => {
    assert.ok(byId(positive, id).length, id);
    for (const f of byId(positive, id)) {
      assert.equal(f.assessment, 'heuristic review aid');
      assert.ok(f.message.length > 20 && f.fix.length > 20);
      assert.ok(f.evidence.file && f.evidence.line > 0);
    }
  });
  test(`${id}: benign fixture has no finding`, () => assert.equal(byId(benign, id).length, 0));
}

test('identity inventory distinguishes npm legacy, scoped, Coinbase fork and PyPI, with dated floors', () => {
  assert.deepEqual(new Set(positive.dependencies.map(d => d.identity)), new Set(['scoped', 'legacy', 'coinbase-fork', 'python']));
  assert.ok(positive.dependencies.some(d => d.name === 'x402' && d.ecosystem === 'npm' && d.coverage === 'coverage unknown' && !d.floor));
  assert.ok(positive.dependencies.some(d => d.name === 'x402' && d.ecosystem === 'pypi' && d.floor === '2.20.0' && d.version === '==2.19.0'));
  assert.equal(advisoryData.pythonPatch.publishedAt, '2026-08-18');
  assert.equal(advisoryData.csa.publishedAt, '2026-10-26');
  assert.equal(advisoryData.defaultUsdCap.amount, '1');
});
test('unmapped versions/packages produce coverage unknown, never pass', async () => {
  const r = await scan('unknown');
  assert.equal(byId(r, 'DEP002').length, 2);
  assert.ok(r.dependencies.every(d => d.coverage === 'coverage unknown'));
  assert.equal(r.findings.some(f => f.status === 'pass'), false);
});
test('UPSTREAM001: x402 fixture reports all five dated open items without invented fixed versions', () => {
  assert.equal(byId(positive, 'UPSTREAM001').length, 5);
  for (const f of byId(positive, 'UPSTREAM001')) assert.match(f.message, /open as of 2026-11-12; fix not established in the installed release/);
  for (const n of [3840, 4094, 4208, 3920, 4198]) assert.ok(upstreamIssues.some(i => i.number === n && i.checkedAt === '2026-11-12' && i.status === 'open'));
});
test('UPSTREAM001: ordinary fixture has no issue finding', async () => assert.equal(byId(await scan('ordinary'), 'UPSTREAM001').length, 0));

async function installed(name, run) {
  const dir = await mkdtemp(path.join(root, 'test/tmp-'));
  try {
    const target = path.join(dir, 'node_modules/@x402/fetch');
    await mkdir(path.dirname(target), { recursive: true });
    await cp(fixture(`artifacts/${name}`), target, { recursive: true });
    await run(dir, target);
  } finally { await rm(dir, { recursive: true, force: true }); }
}
test('TYPES001: broken installed top-level types is reported even with an exports declaration', async () => installed('broken', async dir => {
  const r = await scanProject(dir);
  assert.equal(byId(r, 'TYPES001').length, 1);
  assert.match(byId(r, 'TYPES001')[0].message, /classic node.*#4191.*#4192.*fix not established/);
  assert.equal(r.incomplete, false);
  assert.ok(r.dependencies.some(d => d.name === '@x402/fetch' && d.resolved));
}));
test('TYPES001: existing installed top-level declaration has no finding', async () => installed('present', async dir => {
  assert.equal(byId(await scanProject(dir), 'TYPES001').length, 0);
}));
test('installed declaration paths cannot escape the package or use network paths', async () => installed('present', async (dir, target) => {
  for (const types of ['../../outside.d.ts', '//server/share/a.d.ts', 'https://remote.example/types.d.ts']) {
    await writeFile(path.join(target, 'package.json'), JSON.stringify({ name: '@x402/fetch', version: '2.30.0', types }));
    assert.equal(byId(await scanProject(dir), 'TYPES001').length, 1);
  }
}));
test('installed metadata respects size/count limits and explicit ignores', async () => installed('broken', async dir => {
  assert.equal(byId(await scanProject(dir, {ignore:['node_modules/@x402/fetch/']}), 'TYPES001').length, 0);
  assert.equal((await scanProject(dir, {maxFileBytes:10})).incomplete, true);
  await writeFile(path.join(dir, 'a.ts'), 'const ignored = 1;');
  assert.equal((await scanProject(dir, {maxFiles:1})).incomplete, true);
}));
test('installed package links are not followed and produce an incomplete scan', async () => {
  const dir = await mkdtemp(path.join(root, 'test/tmp-'));
  try {
    await mkdir(path.join(dir, 'node_modules/@x402'), {recursive:true});
    await symlink(fixture('artifacts/broken'), path.join(dir, 'node_modules/@x402/fetch'), process.platform === 'win32' ? 'junction' : 'dir');
    const r = await scanProject(dir);
    assert.equal(r.incomplete, true);
    assert.equal(byId(r, 'TYPES001').length, 0);
    assert.equal(r.dependencies.length, 0);
  } finally { await rm(dir, {recursive:true,force:true}); }
});
test('SIWx schema compatibility and authentication safety are independent', () => {
  const text = `import '@x402/extensions'; createSIWxHandler({ origin: 'https://example.com', resource: '/login', accepts: [] });`;
  const r = fromText(text);
  assert.equal(byId(r, 'SIWX002').length, 0);
  assert.equal(byId(r, 'SIWX003')[0].category, 'compatibility');
});
test('multiple ledgers are detected across files and distinct payers are benign', async () => {
  const text = await readFile(fixture('positive/buyer.ts'), 'utf8');
  const one = text.split('\n').filter(l => !l.startsWith('guard(makeClient')).join('\n');
  assert.equal(byId(analyzeFiles([{file:'a.ts',text:one},{file:'b.ts',text:one}]), 'LEDGER001').length, 1);
  assert.equal(byId(analyzeFiles([{file:'a.ts',text:one},{file:'b.ts',text:one.replace('test-wallet', 'other-wallet')}]), 'LEDGER001').length, 0);
});
test('all formats label heuristic review aids without certification claims', () => {
  for (const output of [formatHuman(benign), JSON.stringify(benign), JSON.stringify(formatSarif(benign)), formatBadge(benign)]) {
    assert.match(output, /heuristic review aid/);
    assert.match(output, /not a security certification/);
    assert.doesNotMatch(output, /\bsecure\b/i);
  }
});
test('facilitator checks are offline, never fetch/DNS/verification/settlement calls', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('Network forbidden'); };
  try {
    let stdout = '';
    const status = await main([fixture('positive'), '--json'], {stdout:t=>{stdout+=t;},stderr:()=>{}});
    assert.equal(status, 1);
    assert.equal(byId(JSON.parse(stdout), 'FAC001').length, 1);
    assert.equal(await main([fixture('benign'), '--online'], {stdout:()=>{},stderr:()=>{}}), 2);
  } finally { globalThis.fetch = originalFetch; }
});
