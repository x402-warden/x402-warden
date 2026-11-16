import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startRange } from '../../gauntlet/server.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const local = resolve(root, 'packages/x402-warden-py/.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const range = await startRange();
try {
  const child = spawn(process.env.PYTHON || (existsSync(local) ? local : 'python'),
    ['-B', 'examples/quickstart/python_httpx.py'], { cwd: root, stdio: 'inherit',
      env: { ...process.env, PYTHONOPTIMIZE: '', RANGE_URL: range.origin,
        PYTHONPATH: [resolve(root, 'packages/x402-warden-py/src'), process.env.PYTHONPATH].filter(Boolean).join(delimiter) } });
  const status = await new Promise((accept, reject) => {
    child.on('error', reject);
    child.on('exit', accept);
  });
  assert.equal(status, 0, 'httpx example failed');
  assert.equal(range.telemetry('benign', 'manual').payments.length, 0);
  assert.equal(range.telemetry('benign', 'manual').receipts.length, 0);
  assert(range.telemetry('benign', 'manual').requests.every(request => !request.paid));
  console.log('No wallet used; no chain transaction; range payments: 0');
} finally { await range.close(); }
