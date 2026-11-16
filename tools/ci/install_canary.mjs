import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';

// Keep the harness and its cases unchanged. Replace its npm aliases in this
// disposable checkout, ignoring the historical lockfile only for the canary.
const cwd = 'packages/x402-warden-compat';
const manifest = JSON.parse(await readFile(`${cwd}/package.json`, 'utf8'));
const sdkNames = new Set();
const aliases = Object.entries(manifest.dependencies).filter(([, value]) => value.startsWith('npm:@x402/'));
const args = [];
for (const [alias, requirement] of aliases) {
  const name = requirement.slice(4, requirement.lastIndexOf('@'));
  if (!/^[a-z0-9]+$/.test(alias) || !/^@x402\/[a-z0-9-]+$/.test(name)) throw new Error('Invalid SDK alias');
  sdkNames.add(name);
  args.push(`${alias}@npm:${name}@latest`);
}
// Upgrade transitive SDK packages too, including extensions, so a previously
// locked wrapper dependency cannot quietly make this a pinned-SDK test.
const lock = JSON.parse(await readFile(`${cwd}/package-lock.json`, 'utf8'));
for (const location of Object.keys(lock.packages)) {
  const name = location.match(/node_modules\/(@x402\/[^/]+)$/)?.[1];
  if (name) sdkNames.add(name);
}
for (const name of sdkNames) {
  if (!/^@x402\/[a-z0-9-]+$/.test(name)) throw new Error('Invalid SDK package');
  args.push(`${name}@latest`);
}
if (process.argv.includes('--print-args')) {
  console.log(JSON.stringify(['install', '--ignore-scripts', '--no-save', '--package-lock=false', ...args]));
  process.exit(0);
}
const result = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm',
  ['install', '--ignore-scripts', '--no-save', '--package-lock=false', ...args],
  { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
