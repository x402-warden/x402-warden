import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs, buildMatrix, checkContents, checkWheel, wheelModules, validateTree } from './consumer_install.mjs';
import { checkPack } from '../release/check_pack.mjs';

test('argument parsing requires a tree and rejects typos, missing values and duplicates', () => {
  assert.deepEqual(parseArgs(['--tree', '.', '--plan']), { tree: resolve('.'), plan: true });
  assert.deepEqual(parseArgs(['--plan', '--tree', 'a path']), { tree: resolve('a path'), plan: true });
  assert.equal(parseArgs(['--tree', '.']).plan, false);
  for (const args of [[], ['--plan'], ['--tree'], ['--tree', '--plan'], ['--tree', '.', '--typo'], ['--tree', '.', '--tree', '.'], ['--tree', '.', '--plan', '--plan']]) assert.throws(() => parseArgs(args));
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
