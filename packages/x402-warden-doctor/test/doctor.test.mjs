import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { main } from '../dist/cli.js';
import { analyzeFiles, scanProject, shouldFail, formatHuman, formatSarif, formatBadge } from '../dist/index.js';
import { versionPosture } from '../dist/versions.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const fixture = name => path.join(root, 'test/fixtures', name);
const scan = name => scanProject(fixture(name), { includeTests: true });
const analyze = (text, file = 'buyer.ts') => analyzeFiles([{ file, text }]);
const failed = (r, id) => r.findings.filter(f => f.id === id && f.status !== 'pass');
// Release trees exclude .env files; materialize the synthetic fixture at runtime.
async function withSecrets(run) {
  const dir = await mkdtemp(path.join(root, 'test/tmp-'));
  try {
    await copyFile(fixture('secrets/buyer.ts'), path.join(dir, 'buyer.ts'));
    await copyFile(fixture('secrets/env.txt'), path.join(dir, '.env'));
    return await run(dir);
  } finally { await rm(dir, { recursive: true, force: true }); }
}
const prelude = `import { x402Client } from '@x402/core/client';
import { wrapFetchWithPayment, wrapFetchWithPaymentFromConfig } from '@x402/fetch';\n`;
const unguarded = prelude + `const client = new x402Client();
const paid = wrapFetchWithPayment(fetch, client);`;
for (const name of ['custom-ts', 'custom-python']) test(`CUSTOM001 detects ${name} and establishes applicability`, async () => {
  const r = await scan(name);
  const matches = failed(r, 'CUSTOM001');
  assert.equal(matches.length, 1);
  assert.equal(r.applicable, true);
  assert.equal(matches[0].severity, 'medium');
  assert.equal(matches[0].confidence, 'medium');
  assert.equal(matches[0].evidence.line, name === 'custom-ts' ? 4 : 6);
  assert.match(matches[0].message, /bypasses SDK hooks.*spend controls.*warden guard.*review limits manually/i);
  assert.match(matches[0].fix, /official SDK client.*guard.*per-call and daily caps before signing/i);
});
test('CUSTOM001 benign fixtures do not report custom signing', async () => {
  assert.equal(failed(await scan('custom-benign'), 'CUSTOM001').length, 0);
});
test('CUSTOM001 recognizes Python typed data and Solana message signing', () => {
  for (const signing of ['account.sign_typed_data(requirement)', 'keypair.sign_message(requirement)']) {
    const r = analyze(`if response.status_code == 402:\n    signature = ${signing}\n    headers["PAYMENT-SIGNATURE"] = signature`, 'buyer.py');
    assert.equal(failed(r, 'CUSTOM001').length, 1);
  }
});
test('CUSTOM001 requires executable handling, signing and a written header in the same supported file', () => {
  const handling = 'if (response.status === 402) { parse(response); }';
  const signing = 'const signature = wallet.signTypedData(requirement);';
  const header = 'headers["X-PAYMENT"] = signature;';
  for (const text of [handling + signing, handling + header, signing + header,
    handling + header + '// wallet.signTypedData(requirement)',
    handling + header + 'const prose = "wallet.signTypedData(requirement)";',
    handling + signing + 'response.headers.get("X-PAYMENT");',
    handling + signing + header + 'client.onBeforePaymentCreation(check);']) {
    assert.equal(failed(analyze(text), 'CUSTOM001').length, 0, text);
  }
  assert.equal(failed(analyzeFiles([{ file: 'a.ts', text: handling + header }, { file: 'b.ts', text: signing }]), 'CUSTOM001').length, 0);
  assert.equal(failed(analyze(handling + signing + header, 'buyer.go'), 'CUSTOM001').length, 0);
});
async function cli(...args) {
  let stdout = '', stderr = '';
  const status = await main(args, { stdout: text => { stdout += text; }, stderr: text => { stderr += text; } });
  return { status, stdout, stderr };
}

test('unsafe fixture covers every buyer posture issue except secrets', async () => {
  const r = await scan('unsafe');
  for (const id of ['DEP001', 'CFG001', 'CFG002', 'HOOK001', 'PIN001', 'BUDGET001', 'LOOP001', 'SIWX001']) assert.ok(failed(r, id).length, id);
  assert.equal(r.grade, 'F');
  assert.ok(r.score >= 0 && r.score < 60);
  for (const f of r.findings) {
    assert.ok(f.evidence.file && f.evidence.line > 0);
    assert.ok(f.fix.length > 20);
    assert.ok(['low', 'medium', 'high'].includes(f.confidence));
  }
  assert.equal(failed(r, 'CFG001')[0].evidence.line, 4);
  assert.equal(failed(r, 'LOOP001')[0].evidence.line, 7);
});
test('configured warden on the same client passes, including a client alias', async () => {
  const r = await scan('safe');
  assert.equal(r.score, 100);
  assert.equal(r.grade, 'A');
  assert.equal(r.findings.filter(f => f.status !== 'pass' && f.category !== 'knowledge').length, 0);
  assert.ok(r.findings.some(f => f.id === 'GUARD001' && f.status === 'pass'));
});
test('hooks on a different client and config convenience wrapper do not count', async () => {
  const r = await scan('wrong-client');
  assert.equal(failed(r, 'HOOK001').length, 2);
  assert.match(failed(r, 'HOOK001')[1].message, /creates its own client/);
});
test('same-instance direct hooks, bounded loop and explicit controls suppress findings', async () => {
  const r = await scan('hooks');
  assert.equal(r.findings.filter(f => f.status !== 'pass' && f.category !== 'knowledge').length, 0);
});
test('comments, prose, placeholders, environment reads and unrelated guard do not trigger', async () => {
  const r = await scan('false-positives');
  assert.equal(r.findings.length, 0);
  assert.equal(r.applicable, false);
});
test('an ordinary project is explicitly marked not applicable', async () => {
  const r = await scan('empty');
  assert.equal(r.applicable, false);
  assert.equal(r.score, null);
  assert.equal(r.grade, 'n/a');
  assert.equal(formatHuman(r).split('\n')[0], 'x402-warden-doctor: n/a (no supported x402 buyer integration found)');
  assert.match(formatBadge(r), /not detected/);
});
test('non-applicable CLI JSON and SARIF have no numeric score or letter grade', async () => {
  const json = JSON.parse((await cli(fixture('empty'), '--json')).stdout);
  assert.equal(json.score, null);
  assert.equal(json.grade, 'n/a');
  const sarif = JSON.parse((await cli(fixture('empty'), '--sarif')).stdout);
  assert.equal(sarif.runs[0].properties.score, null);
  assert.equal(sarif.runs[0].properties.grade, 'n/a');
});
test('Python config spellings are recognized', async () => {
  const r = await scan('python');
  assert.equal(failed(r, 'CFG001').length, 1);
  assert.equal(failed(r, 'CFG002').length, 1);
  assert.equal(failed(r, 'SECRET001').length, 0);
});
test('Go configuration spellings are recognized', async () => {
  const r = await scan('go');
  assert.equal(failed(r, 'CFG001').length, 1);
  assert.equal(failed(r, 'CFG002').length, 1);
});
test('all five npm packages, package locks, Python floors, and Go modules are checked', async () => {
  const r = await scan('versions');
  for (const name of ['core', 'fetch', 'axios', 'extensions', 'svm']) assert.ok(failed(r, 'DEP001').some(f => f.message.includes(`@x402/${name}`)), name);
  for (const name of ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'requirements.txt', 'pyproject.toml', 'poetry.lock', 'uv.lock', 'go.mod'])
    assert.ok(failed(r, 'DEP001').some(f => f.evidence.file === name), name);
  assert.ok(failed(r, 'DEP001').some(f => f.message.includes('2.20.0')));
  assert.ok(failed(r, 'DEP001').some(f => f.fix.includes('npm audit')));
});
test('DEP001 groups by package and file with first-line evidence and distinct matching-line counts', () => {
  const r = analyzeFiles([
    { file: 'pnpm-lock.yaml', text: [
      '"@x402/core@*":',
      '  version: 2.9.0',
      '"@x402/core@2.9.0":',
      '  version: 2.9.0',
      '"@x402/evm@2.9.0":',
      '  version: 2.9.0',
    ].join('\n') },
    { file: 'nested/requirements.txt', text: 'x402\nx402==2.19.0\nx402==2.19.0\n' },
    { file: 'requirements.txt', text: 'x402==2.19.0\n' },
  ]);
  const matches = failed(r, 'DEP001');
  assert.equal(matches.length, 4);
  const core = matches.find(f => f.message.startsWith('@x402/core '));
  assert.deepEqual(core.evidence, { file: 'pnpm-lock.yaml', line: 1, matchingLines: 4 });
  assert.equal(core.severity, 'high');
  assert.equal(core.confidence, 'high');
  assert.equal(core.status, 'fail');
  assert.match(core.message, /below patched floor/);
  const python = matches.find(f => f.evidence.file === 'nested/requirements.txt');
  assert.deepEqual(python.evidence, { file: 'nested/requirements.txt', line: 1, matchingLines: 3 });
  assert.equal(python.severity, 'high');
  assert.equal(matches.find(f => f.evidence.file === 'requirements.txt').evidence.matchingLines, 1);
  assert.match(formatHuman(r), /4 matching lines/);
  const sarif = formatSarif(r).runs[0].results.find(f => f.ruleId === 'DEP001' && f.message.text.startsWith('@x402/core '));
  assert.equal(sarif.properties.matchingLines, 4);
  assert.equal(sarif.locations[0].physicalLocation.region.startLine, 1);
});
for (const [spec, floor, expected] of [
  ['2.22.0', '2.23.0', 'old'], ['^2.22.0', '2.23.0', 'old'], ['~2.22.0', '2.23.0', 'old'],
  ['2.x', '2.23.0', 'old'], ['2.23.0-beta.1', '2.23.0', 'old'], ['*', '2.23.0', 'unverified'],
  ['latest', '2.23.0', 'unverified'], ['<2.23.0', '2.23.0', 'old'], ['file:../core', '2.23.0', 'unverified'],
  ['^2.23.0', '2.23.0', 'safe'], ['>=2.23.0 <3', '2.23.0', 'safe'], ['2.23.0', '2.23.0', 'safe'],
  ['2.30.0', '2.23.0', 'safe'], ['v2.23.0', '2.23.0', 'safe'], ['>=2.20.0,<3', '2.20.0', 'safe'],
  ['==2.19.0', '2.20.0', 'old'], ['>=2.19.0', '2.20.0', 'old'], ['^2.23.0 || ^2.21.0', '2.23.0', 'old'],
]) test(`version lower bound ${spec} / ${floor}: ${expected}`, () => assert.equal(versionPosture(spec, floor), expected));

test('lockfile v1 nested transitive dependencies are inspected', () => {
  const r = analyze(JSON.stringify({ dependencies: { parent: { dependencies: { '@x402/svm': { version: '2.22.0' } } } } }), 'package-lock.json');
  assert.equal(failed(r, 'DEP001').length, 1);
});
test('npm lock does not trust a patched declaration over an old resolved dependency', () => {
  const r = analyze(JSON.stringify({ packages: { '': { dependencies: { '@x402/core': '^2.23.0' } }, 'node_modules/@x402/core': { version: '2.22.0' } } }), 'package-lock.json');
  assert.equal(failed(r, 'DEP001').length, 1);
});
test('unconstrained optional peer is a low-confidence review, not an asserted old install', () => {
  const r = analyze('{"peerDependencies":{"@x402/core":"*"}}', 'package.json');
  assert.equal(failed(r, 'DEP001')[0].status, 'review');
  assert.equal(failed(r, 'DEP001')[0].confidence, 'low');
  assert.equal(shouldFail(r, 'high'), false);
});
test('Python patched floor is 2.20, not npm 2.23', () => {
  assert.equal(failed(analyze('x402==2.20.0\n', 'requirements.txt'), 'DEP001').length, 0);
});
test('version-like text in package description is ignored', () => {
  assert.equal(analyze('{"description":"@x402/core 1.0.0","unrelated":{"@x402/core":"1.0.0"}}', 'package.json').findings.length, 0);
});
test('dependency evidence points at the actual locked version line', async () => {
  const r = await scan('versions');
  assert.equal(r.findings.find(f => f.evidence.file === 'package-lock.json').evidence.line, 4);
});
test('configured fields in a comment or string do not suppress absent policy findings', () => {
  const r = analyze(prelude + `const client = new x402Client();
  // maxCumulativeSpend: '10', expectedPrice: '1', allowedPayees: ['x']
  const prose = "maxCumulativeSpend: 10";
  const paid = wrapFetchWithPayment(fetch, client);`);
  assert.equal(failed(r, 'BUDGET001').length, 1);
  assert.equal(failed(r, 'PIN001').length, 2);
});

test('inline suppression requires a colon and a nonempty reason', () => {
  for (const comment of [
    '// x402-warden-doctor-ignore HOOK001', '// x402-warden-doctor-ignore HOOK001:',
    '// x402-warden-doctor-ignore HOOK001:   ', '/* x402-warden-doctor-ignore HOOK001: */',
    '// x402-warden-doctor-ignore HOOK001 reason without colon',
  ]) {
    const r = analyze(unguarded.replace('const paid', `${comment}\nconst paid`));
    assert.equal(failed(r, 'HOOK001')[0].status, 'fail', comment);
    assert.equal(r.findings.some(f => f.status === 'suppressed'), false);
    assert.equal(shouldFail(r, 'high'), true);
  }
});

test('suppressed findings retain evidence and reasons in human, JSON and SARIF reports', () => {
  const original = analyze(unguarded);
  const r = analyze(unguarded + ' // x402-warden-doctor-ignore HOOK001: Deliberately unguarded local demonstration');
  const f = failed(r, 'HOOK001')[0];
  assert.equal(f.status, 'suppressed');
  assert.equal(f.severity, 'high');
  assert.deepEqual(f.evidence, { file: 'buyer.ts', line: 4 });
  assert.equal(f.message, failed(original, 'HOOK001')[0].message);
  assert.deepEqual(f.suppressions, [{ kind: 'inSource', status: 'accepted', justification: 'Deliberately unguarded local demonstration' }]);
  assert.equal(failed(r, 'BUDGET001')[0].status, 'review');
  assert.equal(r.score, original.score + 13);
  assert.equal(shouldFail(r, 'high'), false);
  assert.equal(shouldFail(r, 'medium'), true);
  assert.match(formatHuman(r), /\[SUPPRESSED\] HOOK001/);
  assert.match(formatHuman(r), /Suppressed: Deliberately unguarded local demonstration/);
  assert.match(formatBadge(r), /1 suppressed/);
  assert.deepEqual(JSON.parse(JSON.stringify(r)).findings.find(f => f.id === 'HOOK001').suppressions, f.suppressions);
  const sarif = formatSarif(r).runs[0].results.find(f => f.ruleId === 'HOOK001');
  assert.equal(sarif.properties.status, 'suppressed');
  assert.deepEqual(sarif.suppressions, f.suppressions);
  assert.equal(sarif.locations[0].physicalLocation.region.startLine, 4);
});

test('suppression comments apply only to the named rule and the adjacent finding line', () => {
  for (const comment of [
    '// x402-warden-doctor-ignore HOOK001: Demonstration',
    '/* x402-warden-doctor-ignore HOOK001: Demonstration */',
  ]) {
    const r = analyze(unguarded.replace('const paid', `${comment}\nconst paid`)
      + '\nconst another = wrapFetchWithPayment(fetch, client);');
    assert.deepEqual(failed(r, 'HOOK001').map(f => f.status), ['suppressed', 'fail']);
    assert.ok(failed(r, 'BUDGET001').every(f => f.status === 'review'));
    assert.equal(shouldFail(r, 'high'), true);
    const separated = analyze(unguarded.replace('const paid', `${comment}\n\nconst paid`));
    assert.equal(failed(separated, 'HOOK001')[0].status, 'fail');
  }
  const trailing = analyze(unguarded + ' // x402-warden-doctor-ignore HOOK001: Demonstration\nconst another = wrapFetchWithPayment(fetch, client);');
  assert.deepEqual(failed(trailing, 'HOOK001').map(f => f.status), ['suppressed', 'fail']);
  const leadingBlock = analyze(unguarded.replace('const paid', '/* x402-warden-doctor-ignore HOOK001: Demonstration */ const paid')
    + '\nconst another = wrapFetchWithPayment(fetch, client);');
  assert.deepEqual(failed(leadingBlock, 'HOOK001').map(f => f.status), ['suppressed', 'fail']);
});

test('suppression-looking strings and prose do not suppress findings', () => {
  for (const text of [
    'const note = "// x402-warden-doctor-ignore HOOK001: pretend";',
    'const note = `\n// x402-warden-doctor-ignore HOOK001: pretend\n`;',
    '// Example: x402-warden-doctor-ignore HOOK001: pretend',
  ]) {
    const r = analyze(unguarded.replace('const paid', `${text}\nconst paid`));
    assert.equal(failed(r, 'HOOK001')[0].status, 'fail');
  }
});

test('Python and Go suppression comments retain redacted secret findings', () => {
  const secret = '0x' + 'ab'.repeat(32);
  for (const [file, text] of [
    ['buyer.py', `# x402-warden-doctor-ignore SECRET001: Synthetic nonfunded test key\nprivate_key = "${secret}"`],
    ['buyer.go', `package buyer\n// x402-warden-doctor-ignore SECRET001: Synthetic nonfunded test key\nvar privateKey = "${secret}"`],
  ]) {
    const r = analyze(text, file);
    assert.equal(failed(r, 'SECRET001')[0].status, 'suppressed');
    assert.equal(r.score, null);
    assert.equal(r.grade, 'n/a');
    assert.equal(shouldFail(r, 'critical'), false);
    for (const output of [formatHuman(r), JSON.stringify(r), JSON.stringify(formatSarif(r)), formatBadge(r)])
      assert.equal(output.includes(secret), false);
  }
});
test('another client budget does not suppress this client warning', () => {
  const r = analyze(prelude + `const other = new x402Client({ maxCumulativeSpend: 10 });
  const client = new x402Client(); const paid = wrapFetchWithPayment(fetch, client);`);
  assert.equal(failed(r, 'BUDGET001').length, 1);
});
test('shadowed client variable does not inherit hooks', () => {
  const r = analyze(prelude + `const client = new x402Client(); client.onBeforePaymentCreation(check);
  { const client = new x402Client(); const paid = wrapFetchWithPayment(fetch, client); }`);
  assert.equal(failed(r, 'HOOK001').length, 1);
});
test('HTTP adapter preserves the core client hook identity', () => {
  const r = analyze(prelude + `import { x402HTTPClient } from '@x402/core/http';
  const core = new x402Client(); core.onBeforePaymentCreation(check);
  const http = new x402HTTPClient(core); const paid = wrapFetchWithPayment(fetch, http);`);
  assert.equal(failed(r, 'HOOK001').length, 0);
});
test('HTTP adapter preserves visible core client budget and pins', () => {
  const r = analyze(prelude + `import { x402HTTPClient } from '@x402/core/http';
  const core = new x402Client({ maxCumulativeSpend: 10, expectedPrice: '0.01', allowedPayees: ['x'] });
  core.onBeforePaymentCreation(check);
  const http = new x402HTTPClient(core); const paid = wrapFetchWithPayment(fetch, http);`);
  assert.equal(failed(r, 'PIN001').length, 0);
  assert.equal(failed(r, 'BUDGET001').length, 0);
});
test('function and arrow parameters do not inherit hooks on an outer client', () => {
  for (const body of [
    'function run(client) { const paid = wrapFetchWithPayment(fetch, client); }',
    'const run = (client) => { const paid = wrapFetchWithPayment(fetch, client); };',
    'const run = client => { const paid = wrapFetchWithPayment(fetch, client); };',
  ]) {
    const r = analyze(prelude + `const client = new x402Client(); client.onBeforePaymentCreation(check);` + body);
    assert.equal(failed(r, 'HOOK001').length, 1);
  }
});
test('an unrelated local guard is not credited when only warden Provider was imported', () => {
  const r = analyze(prelude + `import { Provider } from 'x402-warden';
  function guard(client, policy) { return client; }
  const client = new x402Client(); guard(client, { maxPerCallUsd: '1', maxDailyUsd: '3' });
  const paid = wrapFetchWithPayment(fetch, client);`);
  assert.equal(r.findings.some(f => f.id === 'GUARD001' && f.status === 'pass'), false);
});
test('imported or dynamically supplied client is a low-confidence review', () => {
  const r = analyze(prelude + `import { client } from './configured-client.js'; const paid = wrapFetchWithPayment(fetch, client);`);
  assert.equal(failed(r, 'HOOK001')[0].status, 'review');
  assert.equal(failed(r, 'HOOK001')[0].confidence, 'low');
});
test('pnpm unrelated sibling dependency version is never attributed to x402', () => {
  const r = analyze(`importers:
  .:
    dependencies:
      '@x402/fetch':
        specifier: ^2.23.0
        version: 2.23.0
      unrelated:
        specifier: 1.0.0
        version: 1.0.0
`, 'pnpm-lock.yaml');
  assert.equal(failed(r, 'DEP001').length, 0);
});
test('reassigned client does not inherit hooks', () => {
  const r = analyze(prelude + `let client = new x402Client(); client.onBeforePaymentCreation(check);
  client = new x402Client(); const paid = wrapFetchWithPayment(fetch, client);`);
  assert.equal(failed(r, 'HOOK001').length, 1);
});
test('hooks registered after wrapping are not claimed as verified', () => {
  const r = analyze(prelude + `const client = new x402Client(); const paid = wrapFetchWithPayment(fetch, client);
  client.onBeforePaymentCreation(check);`);
  assert.equal(failed(r, 'HOOK001').length, 1);
});
test('guard imported under an alias returns its configured client', () => {
  const r = analyze(prelude + `import { guard as protect } from 'x402-warden';
  const client = new x402Client();
  const protectedClient = protect(client, { maxPerCallUsd: '1', maxDailyUsd: '3' });
  const paid = wrapFetchWithPayment(fetch, protectedClient);`);
  assert.equal(failed(r, 'HOOK001').length, 0);
  assert.ok(r.findings.some(f => f.id === 'GUARD001' && f.status === 'pass'));
});
test('invalid or empty guard caps do not establish a pass', () => {
  const r = analyze(prelude + `import { guard } from 'x402-warden';
  const client = new x402Client(); guard(client, { maxPerCallUsd: 0, maxDailyUsd: '5' });
  const paid = wrapFetchWithPayment(fetch, client);`);
  assert.equal(failed(r, 'GUARD001').length, 1);
  assert.equal(failed(r, 'HOOK001').length, 1);
});
test('empty and disabled pin/budget properties do not count as configured', () => {
  const r = analyze(prelude + `const client = new x402Client({ expectedPrice: undefined, allowedPayees: [], maxCumulativeSpend: false });
  const paid = wrapFetchWithPayment(fetch, client);`);
  assert.equal(failed(r, 'PIN001').length, 2);
  assert.equal(failed(r, 'BUDGET001').length, 1);
});
test('loop with a numeric bound is not an unbounded signing loop', () => {
  const r = analyze(prelude + `const client = new x402Client(); const paid = wrapFetchWithPayment(fetch, client);
  for (let i=0; i<3; i++) { await paid(url); }`);
  assert.equal(failed(r, 'LOOP001').length, 0);
});
test('retry helper with no visible cap gets a low-confidence review', () => {
  const r = analyze(prelude + `const client = new x402Client(); const paid = wrapFetchWithPayment(fetch, client);
  await retry(() => paid(url));`);
  assert.equal(failed(r, 'LOOP001')[0].confidence, 'low');
});
test('explicitly bounded retry helper is accepted', () => {
  const r = analyze(prelude + `const client = new x402Client(); const paid = wrapFetchWithPayment(fetch, client);
  await retry(() => paid(url), { retries: 3 });`);
  assert.equal(failed(r, 'LOOP001').length, 0);
});
test('unrelated network call inside a loop is not assumed paid', () => {
  const r = analyze(prelude + `while(true) { await fetch(url); }`);
  assert.equal(failed(r, 'LOOP001').length, 0);
});
test('SIWx third response URL argument is required, not a URL anywhere in the file', () => {
  const r = analyze(`import { createSIWxPayload as payload } from '@x402/extensions';
  const url = response.url; payload(challenge, signer, undefined); payload(challenge, signer, response.url);`);
  assert.equal(failed(r, 'SIWX001').length, 1);
});
test('function declarations are not SIWx call sites', () => {
  const r = analyze(`import '@x402/extensions'; function createSIWxPayload(challenge, signer) { return null; }`);
  assert.equal(failed(r, 'SIWX001').length, 0);
});
test('synthetic signing keys and mnemonics report only locations in every output format', async () => withSecrets(async dir => {
  const r = await scanProject(dir, { includeTests: true });
  assert.equal(failed(r, 'SECRET001').length, 4);
  const values = ['0x' + 'ab'.repeat(32), '0x' + 'ef'.repeat(32),
    'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
    'legal winner thank year wave sausage worth useful legal winner thank yellow'];
  for (const output of [formatHuman(r), JSON.stringify(r), JSON.stringify(formatSarif(r)), formatBadge(r)])
    for (const value of values) assert.equal(output.includes(value), false);
  for (const mode of [[], ['--json'], ['--sarif'], ['--badge']]) {
    const p = await cli(dir, ...mode);
    assert.equal(p.status, 1);
    for (const value of values) assert.equal((p.stdout + p.stderr).includes(value), false);
  }
}));
test('secret manager/environment expressions and transaction hashes are not secrets', () => {
  const r = analyze(`const privateKey = process.env.PRIVATE_KEY; const mnemonic = 'REPLACE_ME';
  const transactionHash = '0x${'ac'.repeat(32)}';`);
  assert.equal(failed(r, 'SECRET001').length, 0);
});
test('Solana signing-key byte arrays are reported without emitting any values', () => {
  const text = `const account = Keypair.fromSecretKey(new Uint8Array([${Array.from({ length: 64 }, (_, i) => i + 1).join(',')}]));`;
  const r = analyze(text);
  assert.equal(failed(r, 'SECRET001').length, 1);
  assert.equal(JSON.stringify(r).includes('1,2,3,4,5,6,7,8'), false);
});
test('ordinary byte arrays are not automatically signing secrets', () => {
  const r = analyze(`const packet = [${Array.from({ length: 32 }, (_, i) => i + 1).join(',')}];`);
  assert.equal(failed(r, 'SECRET001').length, 0);
});
test('malformed JSON makes in-memory reports incomplete too', () => {
  assert.equal(analyze('{broken', 'package.json').incomplete, true);
});
test('SARIF contains rule IDs, valid levels, URI paths and source locations without snippets', async () => {
  const r = await scan('unsafe'), s = formatSarif(r);
  assert.equal(s.version, '2.1.0');
  for (const result of s.runs[0].results) {
    assert.ok(s.runs[0].tool.driver.rules.some(rule => rule.id === result.ruleId));
    assert.ok(['error', 'warning', 'note'].includes(result.level));
    assert.ok(result.locations[0].physicalLocation.region.startLine > 0);
    assert.equal(result.locations[0].physicalLocation.region.snippet, undefined);
  }
});
test('badge contains score and grade but no source snippets', async () => {
  assert.match(formatBadge(await scan('safe')), /A 100\/100/);
});
test('score deduplicates repeated findings of the same rule', () => {
  const r = analyze('const privateKey = "0x' + 'ab'.repeat(32) + '";');
  const repeated = analyze('const privateKey = "0x' + 'ab'.repeat(32) + '";\nconst secretKey = "0x' + 'cd'.repeat(32) + '";');
  assert.equal(r.score, repeated.score);
});
test('CLI supports JSON, SARIF, badge, human and threshold exit codes', async () => {
  assert.equal((await cli(fixture('safe'))).status, 0);
  assert.equal((await cli(fixture('unsafe'), '--fail-on', 'high')).status, 1);
  assert.equal((await cli(fixture('unsafe'), '--fail-on', 'critical')).status, 0);
  assert.equal(JSON.parse((await cli(fixture('safe'), '--json')).stdout).score, 100);
  assert.equal(JSON.parse((await cli(fixture('unsafe'), '--sarif')).stdout).version, '2.1.0');
  assert.match((await cli(fixture('safe'), '--badge')).stdout, /^<svg/);
});
test('CLI usage, invalid options and paths return deterministic exit codes', async () => {
  assert.equal((await cli('--help')).status, 0);
  assert.equal((await cli('--version')).stdout.trim(), '0.1.0');
  for (const args of [['--wat'], ['--fail-on'], ['--output'], ['--ignore'], ['--ignore='], ['--ignore', '--json'], ['--ignore', '!buyer.ts'], ['--fail-on', 'bogus'], ['--json', '--sarif'], ['a', 'b'], ['missing-directory']])
    assert.equal((await cli(...args)).status, 2, args.join(' '));
});
test('CLI writes UTF-8 JSON and badge files without relying on shell encoding', async () => withSecrets(async secrets => {
  const dir = await mkdtemp(path.join(root, 'test/tmp-'));
  try {
    const out = path.join(dir, 'report.json');
    const r = await cli(secrets, '--json', '--output', out);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    const text = await readFile(out, 'utf8');
    assert.equal(JSON.parse(text).findings.filter(f => f.id === 'SECRET001').length, 4);
    assert.equal(text.includes('0x' + 'ab'.repeat(32)), false);
    const svg = path.join(dir, 'badge.svg');
    assert.equal((await cli(fixture('safe'), '--badge', '--output', svg)).status, 0);
    assert.match(await readFile(svg, 'utf8'), /^<svg/);
  } finally { await rm(dir, { recursive: true, force: true }); }
}));
test('warden package can explicitly exclude verification demonstrations without triggering fixture/test secrets', async () => {
  const r = await scanProject(fixture('warden'), { ignore: ['verification/**'] });
  assert.equal(r.incomplete, false);
  assert.equal(failed(r, 'SECRET001').length, 0);
  assert.equal(failed(r, 'HOOK001').length, 0);
});

test('warden stock verification script is still flagged without exclusions or suppression', async () => {
  const r = await scanProject(fixture('warden'));
  assert.equal(r.incomplete, false);
  assert.equal(failed(r, 'SECRET001').length, 0);
  for (const id of ['HOOK001', 'BUDGET001']) {
    const f = failed(r, id).find(f => f.evidence.file === 'verification/stock-timeout.mjs');
    assert.ok(f, id);
    assert.notEqual(f.status, 'suppressed');
    assert.equal(f.suppressions, undefined);
  }
  assert.equal(shouldFail(r, 'high'), true);
});

test('glob ignores match root and nested files and do not change detection of other files', async () => {
  const dir = await mkdtemp(path.join(root, 'test/tmp-'));
  try {
    await mkdir(path.join(dir, 'src'));
    for (const file of ['demo1.ts', 'src/demo2.ts', 'src/demo12.ts', 'src/keep.ts'])
      await writeFile(path.join(dir, file), unguarded);
    const original = await scanProject(dir);
    assert.equal(failed(original, 'HOOK001').length, 4);
    const r = await scanProject(dir, { ignore: ['**/demo?.ts'] });
    assert.equal(r.filesScanned, 2);
    assert.equal(r.skippedFiles, 2);
    assert.equal(r.incomplete, false);
    assert.deepEqual(failed(r, 'HOOK001').map(f => f.evidence.file), ['src/demo12.ts', 'src/keep.ts']);
    assert.equal(shouldFail(r, 'high'), true);
    assert.equal((await scanProject(dir, { ignore: ['*.ts'] })).filesScanned, 0);
    assert.equal((await scanProject(dir, { ignore: ['/demo*.ts'] })).filesScanned, 3);
    assert.equal((await scanProject(dir, { ignore: ['src/'] })).filesScanned, 1);
    assert.equal((await scanProject(dir, { ignore: ['demo1.ts/'] })).filesScanned, 4);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('root ignore file and repeatable CLI glob options combine before reading source files', async () => {
  const dir = await mkdtemp(path.join(root, 'test/tmp-'));
  try {
    await mkdir(path.join(dir, 'verification'));
    for (const file of ['verification/demo.mjs', 'buyer.ts', 'other.ts']) await writeFile(path.join(dir, file), unguarded);
    await writeFile(path.join(dir, '.x402doctorignore'), '\ufeff# Local demonstrations\r\n\r\nverification/\r\n');
    const r = await scanProject(dir);
    assert.equal(r.filesScanned, 2);
    assert.equal(r.skippedFiles, 1);
    assert.equal(failed(r, 'HOOK001').length, 2);
    const json = await cli(dir, '--ignore', 'buyer.ts', '--ignore=other.ts', '--json');
    assert.equal(json.status, 0);
    assert.equal(JSON.parse(json.stdout).filesScanned, 0);
    assert.equal(JSON.parse(json.stdout).skippedFiles, 3);
    assert.equal((await scanProject(dir, { ignore: ['*.ts'], maxFileBytes: 100 })).incomplete, false);
    await writeFile(path.join(dir, '.x402doctorignore'), '[unsupported]\n');
    assert.equal((await cli(dir)).status, 2);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('CLI preserves suppression details and uses active findings for its exit status', async () => {
  const dir = await mkdtemp(path.join(root, 'test/tmp-'));
  try {
    await writeFile(path.join(dir, 'buyer.ts'), unguarded + ' // x402-warden-doctor-ignore HOOK001: Intentional test case');
    const json = await cli(dir, '--json');
    assert.equal(json.status, 0);
    const f = JSON.parse(json.stdout).findings.find(f => f.id === 'HOOK001');
    assert.equal(f.status, 'suppressed');
    assert.equal(f.suppressions[0].justification, 'Intentional test case');
    const sarif = await cli(dir, '--sarif');
    assert.equal(sarif.status, 0);
    assert.deepEqual(JSON.parse(sarif.stdout).runs[0].results.find(f => f.ruleId === 'HOOK001').suppressions, f.suppressions);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('scanner skips generated/dependency/test directories and never executes scanned code', async () => {
  const dir = await mkdtemp(path.join(root, 'test/tmp-'));
  try {
    const secret = `const privateKey='0x${'ab'.repeat(32)}';`;
    for (const name of ['node_modules', '.git', 'dist', 'build', 'test']) {
      await mkdir(path.join(dir, name)); await writeFile(path.join(dir, name, 'buyer.ts'), secret);
    }
    await writeFile(path.join(dir, 'buyer.js'), `require('node:fs').writeFileSync('EXECUTED', 'bad');`);
    const r = await scanProject(dir);
    assert.equal(r.findings.length, 0);
    assert.equal(r.filesScanned, 1);
    assert.equal(failed(await scanProject(dir, { includeTests: true }), 'SECRET001').length, 1);
    await assert.rejects(readFile(path.join(dir, 'EXECUTED')));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('unreadable/oversized or malformed files produce an incomplete report and CLI exit 2', async () => {
  const dir = await mkdtemp(path.join(root, 'test/tmp-'));
  try {
    await writeFile(path.join(dir, 'buyer.ts'), 'x'.repeat(100));
    assert.equal((await scanProject(dir, { maxFileBytes: 10 })).incomplete, true);
    await writeFile(path.join(dir, 'package.json'), '{broken');
    assert.equal((await cli(dir)).status, 2);
    assert.match((await cli(dir, '--badge')).stdout, /incomplete/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('directory symlinks/junctions are never followed', async () => {
  const dir = await mkdtemp(path.join(root, 'test/tmp-'));
  try {
    await symlink(fixture('secrets'), path.join(dir, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    const r = await scanProject(dir);
    assert.equal(r.filesScanned, 0);
    assert.ok(r.skippedFiles > 0);
  } finally { await rm(dir, { recursive: true, force: true }); }
});


test('auth-only SIWx fixture triggers existing SIWX001 origin rule', async()=>{
  const result = await scan('siwx-auth-only');
  assert.ok(failed(result,'SIWX001').length);
});
