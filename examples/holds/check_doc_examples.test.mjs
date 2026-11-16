import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkDocExamples } from './check_doc_examples.mjs';

async function fixture(t, guide, files = { 'sample.mjs': 'console.log(1);\n' }) {
  const root = await mkdtemp(join(tmpdir(), 'holds-checker-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'docs'));
  await mkdir(join(root, 'examples/holds'), { recursive: true });
  await writeFile(join(root, 'docs/holds.md'), guide);
  for (const [name, body] of Object.entries(files)) await writeFile(join(root, 'examples/holds', name), body);
  return root;
}
const fence = (body = 'console.log(1);\n', info = 'js runnable=examples/holds/sample.mjs') => `\u0060\u0060\u0060${info}\n${body}\u0060\u0060\u0060\n`;

test('accepts exact bytes and both languages', async t => {
  const root = await fixture(t, fence() + fence('assert True\n', 'python runnable=examples/holds/sample.py'), {
    'sample.mjs': 'console.log(1);\n', 'sample.py': 'assert True\n',
  });
  assert.equal((await checkDocExamples(root)).length, 2);
});
for (const [name, guide, files, error] of [
  ['edited doc', fence('console.log(2);\n'), undefined, /differs byte-for-byte/],
  ['edited file', fence(), { 'sample.mjs': 'console.log(2);\n' }, /differs byte-for-byte/],
  ['line endings differ', fence(), { 'sample.mjs': 'console.log(1);\r\n' }, /differs byte-for-byte/],
  ['missing example', fence(), {}, /ENOENT/],
  ['orphan example', fence(), { 'sample.mjs': 'console.log(1);\n', 'orphan.py': 'assert True\n' }, /missing from guide/],
  ['duplicate reference', fence() + fence(), undefined, /Duplicate/],
  ['unmarked fence', fence('', 'ts'), undefined, /must identify/],
  ['escaping path', fence('', 'js runnable=../sample.mjs'), undefined, /must identify/],
  ['wrong language', fence('', 'python runnable=examples/holds/sample.mjs'), undefined, /Language mismatch/],
  ['no examples', 'Guide with no examples\n', undefined, /No runnable/],
]) test(`rejects ${name}`, async t => {
  const root = await fixture(t, guide, files);
  await assert.rejects(checkDocExamples(root), error);
});
test('repository holds guide matches every example', async () => {
  assert.equal((await checkDocExamples()).length, 8);
});
