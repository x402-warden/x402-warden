import { readFile, readdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const infrastructure = new Set(['check_doc_examples.mjs', 'check_doc_examples.test.mjs', 'run.mjs']);

export async function checkDocExamples(root = repoRoot) {
  const guide = await readFile(resolve(root, 'docs/holds.md'), 'utf8');
  const seen = new Set();
  const fences = [...guide.matchAll(/^```([^\r\n]*)\r?\n([\s\S]*?)^```\r?$/gm)];
  for (const [, info, body] of fences) {
    const match = /^(js|ts|python) runnable=(examples\/holds\/[a-z0-9_-]+\.(?:mjs|ts|py))$/.exec(info);
    if (!match) throw Error(`Every holds code fence must identify a runnable example: ${info}`);
    const [, language, path] = match;
    if ((language === 'python') !== path.endsWith('.py') ||
        (language === 'ts') !== path.endsWith('.ts')) throw Error(`Language mismatch: ${path}`);
    if (seen.has(path)) throw Error(`Duplicate runnable example: ${path}`);
    seen.add(path);
    const bytes = await readFile(resolve(root, path));
    if (!bytes.equals(Buffer.from(body, 'utf8'))) throw Error(`Snippet differs byte-for-byte: ${path}`);
  }
  if (!seen.size) throw Error('No runnable examples in holds guide');
  const files = await readdir(resolve(root, 'examples/holds'));
  for (const file of files) {
    if (/\.(?:mjs|ts|py)$/.test(file) && !infrastructure.has(file) && !seen.has(`examples/holds/${file}`)) {
      throw Error(`Example missing from guide: ${file}`);
    }
  }
  return [...seen];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const examples = await checkDocExamples();
  console.log(`Holds guide: ${examples.length} byte-identical runnable examples`);
}
