import { mkdir, copyFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// Isolate generated files from the source tree during local CI validation.
const destination = 'tools/ci/.local/repo';
// Pipe `git ls-files packages gauntlet spec tools/gen_policy_vectors.py
// x402.py x402_client.py` into this script (also works in restricted Windows).
const tracked = readFileSync(0, 'utf8').split(/\r?\n/).filter(Boolean);
for (const name of tracked) {
  if (/(^|\/)(node_modules|dist|build|\.venv|\.npm-cache|\.pip-cache|__pycache__)\//.test(name)) continue;
  const output = path.join(destination, name);
  await mkdir(path.dirname(output), { recursive: true });
  await copyFile(name, output);
}
for (const name of ['provenance.mjs', 'check_gauntlet.mjs', 'install_canary.mjs']) {
  const output = path.join(destination, 'tools/ci', name);
  await mkdir(path.dirname(output), { recursive: true });
  await copyFile(`tools/ci/${name}`, output);
}
console.log(`Copied ${tracked.length} tracked paths to ${destination}`);
