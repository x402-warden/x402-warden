import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { parseArgs, buildMatrix, checkContents, checkWheel, wheelModules, validateTree } from './consumer_install.mjs';
import { checkPack } from '../release/check_pack.mjs';
import { parseWorkflow, validateWorkflow } from '../release/validate_workflows.mjs';

test('argument parsing requires a tree and rejects typos, missing values and duplicates', () => {
  assert.deepEqual(parseArgs(['--tree', '.', '--plan']), { tree: resolve('.'), plan: true });
  assert.deepEqual(parseArgs(['--plan', '--tree', 'a path']), { tree: resolve('a path'), plan: true });
  assert.equal(parseArgs(['--tree', '.']).plan, false);
  assert.deepEqual(parseArgs(['--tree', '.', '--node', '22', '--python', '3.11']), { tree: resolve('.'), plan: false, node: '22', python: '3.11' });
  for (const args of [[], ['--plan'], ['--tree'], ['--tree', '--plan'], ['--tree', '.', '--typo'], ['--tree', '.', '--tree', '.'], ['--tree', '.', '--plan', '--plan']]) assert.throws(() => parseArgs(args));
  for (const flags of [['--node'], ['--node', '23'], ['--node', '22', '--node', 'current'], ['--python'], ['--python', '3.12'], ['--python', '3.11', '--python', '3.13']]) assert.throws(() => parseArgs(['--tree', '.', ...flags]));
});

const workflowSource = readFileSync(new URL('../../.github/workflows/consumer-install.yml', import.meta.url), 'utf8');
const workflow = parseWorkflow(workflowSource);

test('three workflow jobs cover OS/runtime boundaries with seven consumer environments each', () => {
  assert.deepEqual(validateWorkflow(workflowSource), []);
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.equal(workflow.concurrency['cancel-in-progress'], true);
  const job = workflow.jobs['consumer-install'];
  assert.deepEqual(job.strategy.matrix, { include: [
    { os: 'ubuntu-latest', node: '22', python: '3.11' },
    { os: 'macos-latest', node: 'current', python: '3.13' },
    { os: 'windows-latest', node: 'current', python: '3.13' },
  ] });
  for (const cell of job.strategy.matrix.include) {
    const matrix = buildMatrix(cell);
    assert.equal(matrix.length, 7);
    assert.deepEqual(matrix.filter(c => c.kind === 'npm').map(c => [c.runtime, c.sdk]), ['2.23.0', '2.30.0', 'latest'].map(sdk => [cell.node, sdk]));
    assert.deepEqual(matrix.filter(c => c.kind === 'python').map(c => [c.runtime, c.sdk]), ['2.20.0', '2.28.0', null].map(sdk => [cell.python, sdk]));
    assert.deepEqual(matrix.filter(c => c.kind === 'doctor'), [{ kind: 'doctor', runtime: cell.node }]);
  }
  const steps = job.steps;
  assert.equal(steps.find(s => s.uses?.startsWith('actions/setup-node@')).with['node-version'], "${{ matrix.node == 'current' && 'node' || matrix.node }}");
  assert.equal(steps.find(s => s.uses?.startsWith('actions/setup-python@')).with['python-version'], '${{ matrix.python }}');
  for (const step of steps.filter(s => s.run?.startsWith('node tools/ci/consumer_install.mjs'))) {
    assert.ok(step.run.includes("--node '${{ matrix.node }}' --python '${{ matrix.python }}'"));
  }
});

test('audit extracts base and shipped extras, excludes test dependencies, and fails closed', t => {
  const step = workflow.jobs['consumer-install'].steps.find(s => s.name?.startsWith('Audit shipped Python'));
  assert.equal(step.if, "matrix.os == 'ubuntu-latest'");
  assert.equal(step['continue-on-error'], undefined);
  assert.match(step.run, /-m pip_audit --strict -r /);
  assert.doesNotMatch(step.run, /--ignore-vuln|--disable-pip|\|\| true/);
  const block = step.run.match(/<<'PY'\n([\s\S]*?)\n\s*PY\n/)[1];
  const indent = block.match(/^ */)[0].length;
  const script = block.split('\n').map(line => line.slice(indent)).join('\n');
  const dir = mkdtempSync(join(tmpdir(), 'consumer-audit-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const packageDir = join(dir, 'packages/x402-warden-py');
  mkdirSync(packageDir, { recursive: true });
  writeFileSync(join(packageDir, 'pyproject.toml'), `[project]
dependencies = ["base==1"]
[project.optional-dependencies]
sdk = ["sdk[httpx,requests]>=2.20,<3"]
crypto = ["crypto>=0.5"]
test = ["dev-only==1", "x402-warden[sdk]"]
`);
  const output = join(dir, 'requirements.txt');
  const result = spawnSync('python', ['-', dir, output], { input: script, encoding: 'utf8', windowsHide: true });
  if (result.error?.code === 'ENOENT') { t.skip('Python 3.11+ required to exercise workflow TOML extraction'); return; }
  if (result.error?.code === 'EPERM') { t.skip('Sandbox blocks Python subprocess; exercise workflow TOML extraction separately'); return; }
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  assert.deepEqual(readFileSync(output, 'utf8').trim().split(/\r?\n/), ['base==1', 'sdk[httpx,requests]>=2.20,<3', 'crypto>=0.5']);
});

test('matrix covers every SDK/runtime pair and separate doctor environments', () => {
  const matrix = buildMatrix();
  assert.equal(matrix.length, 14);
  assert.equal(new Set(matrix.map(cell => JSON.stringify(cell))).size, 14);
  for (const runtime of ['22', 'current']) {
    assert.deepEqual(matrix.filter(c => c.kind === 'npm' && c.runtime === runtime).map(c => c.sdk), ['2.23.0', '2.30.0', 'latest']);
    assert.equal(matrix.filter(c => c.kind === 'doctor' && c.runtime === runtime).length, 1);
  }
  for (const runtime of ['3.11', '3.13']) assert.deepEqual(matrix.filter(c => c.kind === 'python' && c.runtime === runtime).map(c => c.sdk), ['2.20.0', '2.28.0', null]);
});

test('contents comparison rejects missing, extra, duplicate and unsafe paths', () => {
  assert.equal(checkContents(['b', 'a'], ['a', 'b']), 2);
  for (const files of [['a'], ['a', 'b', 'secret'], ['a', 'b', 'b'], ['/a'], ['../a'], ['a\\b'], [null]]) assert.throws(() => checkContents(files, ['a', 'b']));
});

test('both npm contracts use the release checker, including negative cases', () => {
  const expected = JSON.parse(readFileSync(new URL('../release/expected-files.json', import.meta.url)));
  for (const name of ['x402-warden', 'x402-warden-doctor']) {
    const report = files => [{ name, files: files.map(path => ({ path })) }];
    assert.equal(checkPack(report(expected[name]), name), expected[name].length);
    assert.throws(() => checkPack(report(expected[name].slice(1)), name), /Missing/);
    assert.throws(() => checkPack(report([...expected[name], '.env']), name), /Extra/);
    assert.throws(() => checkPack(report([...expected[name], expected[name][0]]), name), /duplicate/);
  }
});

test('wheel contract checks all modules, license payload and exact metadata', () => {
  const prefix = 'x402_warden-0.9.0.dist-info/';
  const files = [...wheelModules, ...['METADATA', 'WHEEL', 'RECORD', 'top_level.txt', 'licenses/LICENSE', 'licenses/NOTICE'].map(p => prefix + p)];
  assert.equal(checkWheel(files), files.length);
  assert.throws(() => checkWheel(files.slice(1)), /missing/);
  assert.throws(() => checkWheel([...files, 'secret.key']), /extra/);
  assert.throws(() => checkWheel([...files, files[0]]), /duplicate/);
  assert.throws(() => checkWheel(files.filter(p => !p.endsWith('METADATA'))), /metadata/);
  assert.throws(() => checkWheel(files.map(p => p.replace('x402_warden-0.9.0', 'other-0.9.0'))), /metadata/);
});

test('tree validation fails clearly for a nonexistent export', () => {
  assert.throws(() => validateTree(new URL('./missing-tree', import.meta.url).pathname), /Release tree missing/);
});
