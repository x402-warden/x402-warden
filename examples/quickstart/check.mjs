import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { capture } from './capture.mjs';
import { fileURLToPath } from 'node:url';
import { checkDocExamples } from '../holds/check_doc_examples.mjs';
import { checkPolicyImport } from './check-policy.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
await checkDocExamples();
const expected = new Set(['fetch.mjs', 'axios.mjs', 'python_httpx.py']);
const seen = new Set();
const expectedOutput = [
  'Blocked before signing: max_per_call (quote $0.01, ceiling $0)',
  'Allowed by guard: quote $0.01, ceiling $0.01; reservation reserved (10000 atomic)',
  'After inert scheme stops: reservation released; spent 0 atomic',
  'No wallet used; no chain transaction; range payments: 0',
].join('\n') + '\n';
for (const file of await readdir(new URL('../../docs/', import.meta.url))) {
  if (!/^quickstart-.*\.md$/.test(file)) continue;
  const page = await readFile(new URL('../../docs/' + file, import.meta.url), 'utf8');
  assert(page.replaceAll('\r\n', '\n').includes('```text\n' + expectedOutput + '```'), `stale output ${file}`);
  for (const [, path, body] of page.matchAll(/^```(?:js|python) runnable=(examples\/quickstart\/[^\r\n]+)\r?\n([\s\S]*?)^```\r?$/gm)) {
    assert(!seen.has(path), `duplicate sample ${path}`);
    seen.add(path);
    assert((await readFile(new URL('../../' + path, import.meta.url))).equals(Buffer.from(body)), `stale sample ${path}`);
  }
}
assert.deepEqual(seen, new Set([...expected].map(file => 'examples/quickstart/' + file)));
for (const file of ['fetch.mjs', 'axios.mjs', 'run-python.mjs']) {
  const { status, output } = await capture(process.execPath, ['examples/quickstart/' + file], { cwd: root });
  assert.equal(status, 0, `${file}: ${output}`);
  assert.equal(output.replaceAll('\r\n', '\n'), expectedOutput, file);
  console.log(`${file}:\n${output.trimEnd()}`);
}
await checkPolicyImport();
console.log('Quickstart samples match and run');
