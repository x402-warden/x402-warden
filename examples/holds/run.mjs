import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { checkDocExamples, repoRoot } from './check_doc_examples.mjs';

const localPython = join(repoRoot, 'packages/x402-warden-py/.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const python = process.env.PYTHON || (existsSync(localPython) ? localPython : 'python');
const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
env.PYTHONPATH = [join(repoRoot, 'packages/x402-warden-py/src'), env.PYTHONPATH].filter(Boolean).join(delimiter);
delete env.PYTHONOPTIMIZE; // These examples must execute Python assertions.
function run(command, args) {
  const result = spawnSync(command, args, { cwd: repoRoot, env, stdio: 'inherit', timeout: 60_000 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(`${command} ${args.join(' ')} failed (${result.status})`);
}
const examples = await checkDocExamples();
run(process.execPath, ['--test', '--test-isolation=none', 'examples/holds/check_doc_examples.test.mjs']);
for (const path of examples) {
  console.log(`Running ${path}`);
  run(path.endsWith('.py') ? python : process.execPath, path.endsWith('.py') ? ['-B', path] : [path]);
}
console.log(`Passed ${examples.length} offline temporary-FileStore examples (JavaScript and Python)`);
