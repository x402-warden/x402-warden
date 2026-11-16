import assert from 'node:assert/strict';
import { capture } from './capture.mjs';
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const local = resolve(root, 'packages/x402-warden-py/.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const python = process.env.PYTHON || (existsSync(local) ? local : 'python');

async function run(command, args, cwd = root) {
  return capture(command, args, { cwd, env: { ...process.env,
    PYTHONPATH: '', PYTHONDONTWRITEBYTECODE: '1', PYTHONOPTIMIZE: '',
    TEMP: cwd, TMP: cwd, PIP_DISABLE_PIP_VERSION_CHECK: '1' } });
}

export async function checkPolicyImport() {
  const network = await run(python, ['-I', '-c',
    'import urllib.request; urllib.request.urlopen("https://pypi.org/simple/setuptools/", timeout=10).close()']);
  if (network.status !== 0) {
    console.log('SKIP policy import venv: package index unavailable (network probe failed)');
    return;
  }
  const parent = resolve(root, 'verification/release');
  await mkdir(parent, { recursive: true });
  const temp = await mkdtemp(resolve(parent, 'quickstart-policy-'));
  try {
    // Build from a copy so package metadata stays within the verification directory.
    const source = resolve(root, 'packages/x402-warden-py');
    const copy = resolve(temp, 'package');
    await mkdir(copy);
    for (const name of ['pyproject.toml', 'README.md', 'LICENSE', 'NOTICE', 'src']) {
      await cp(resolve(source, name), resolve(copy, name), { recursive: true });
    }
    const venv = resolve(temp, 'venv');
    let result = await run(python, ['-m', 'venv', venv], temp);
    assert.equal(result.status, 0, result.output);
    const executable = resolve(venv, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    result = await run(executable, ['-m', 'pip', 'install', '--no-cache-dir', '--retries', '0', '--timeout', '15', copy], temp);
    if (result.status !== 0 && /connection|timed out|network|proxy|name resolution|unreachable/i.test(result.output)) {
      console.log('SKIP policy import venv: package download unavailable');
      return;
    }
    assert.equal(result.status, 0, result.output);
    result = await run(executable, ['-I', '-c',
      'import x402_warden.policy; import importlib.util; assert importlib.util.find_spec("x402") is None'], temp);
    assert.equal(result.status, 0, result.output);
    console.log('Policy import venv: PASS (base package installed; x402 SDK absent)');
  } finally {
    assert(temp.startsWith(parent + sep));
    await rm(temp, { recursive: true, force: true });
  }
}
