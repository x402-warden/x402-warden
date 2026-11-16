// Reproducible, read-only CLI smoke scans. Findings are expected on demonstration code.
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { main } from '../dist/cli.js';
const root = fileURLToPath(new URL('../', import.meta.url));
const targets = ['../x402-warden', '../x402-warden-compat', '../x402-warden-go', '../x402-warden-py', '.',
  '../x402-warden/verification', 'test/fixtures/safe'];
async function scan(target, extra = []) {
  let stdout = '', stderr = '';
  const exit = await main([path.resolve(root, target), '--json', ...extra], {
    stdout: value => { stdout += value; }, stderr: value => { stderr += value; },
  });
  if (stderr || !stdout) throw new Error('Smoke invocation failed');
  const r = JSON.parse(stdout);
  console.log(JSON.stringify({target, options:extra, files:r.filesScanned, findings:r.findings.length,
    ids:[...new Set(r.findings.map(f=>f.id))], incomplete:r.incomplete, exit}));
}
for (const target of targets) await scan(target);
await scan('../x402-warden-py', ['--ignore', '.tmp/']);
