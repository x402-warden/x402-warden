// Prefer installed dev dependencies; reuse the adjacent repo toolchain offline.
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
const root = fileURLToPath(new URL('../', import.meta.url));
let compiler;
for (const base of [root, path.resolve(root, '../x402-warden')]) {
  const require = createRequire(path.join(base, 'package.json'));
  try {
    const pkg = require.resolve('typescript/package.json');
    const types = path.join(path.dirname(path.dirname(pkg)), '@types');
    if (existsSync(path.join(types, 'node'))) { compiler = { pkg, types }; break; }
  } catch { /* try next local toolchain; never install or access the network */ }
}
if (!compiler) {
  console.error('TypeScript and @types/node dev dependencies are required to build.');
  process.exit(2);
}
const result = spawnSync(process.execPath, [path.join(path.dirname(compiler.pkg), 'bin/tsc'),
  '-p', path.join(root, 'tsconfig.json'), '--typeRoots', compiler.types], { cwd: root, stdio: 'inherit' });
process.exit(result.status ?? 2);
