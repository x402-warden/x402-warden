import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../../', import.meta.url));

export async function capture(command, args, options = {}) {
  const parent = resolve(root, 'verification/release');
  await mkdir(parent, { recursive: true });
  const temp = await mkdtemp(resolve(parent, 'quickstart-output-'));
  const path = resolve(temp, 'output.log');
  const descriptor = openSync(path, 'w');
  try {
    // File descriptors also work in Windows environments that reject pipes.
    const child = spawn(command, args, { cwd: root, ...options,
      stdio: ['ignore', descriptor, descriptor] });
    const status = await new Promise((accept, reject) => {
      child.on('error', reject);
      child.on('exit', accept);
    });
    return { status, output: await readFile(path, 'utf8') };
  } finally {
    closeSync(descriptor);
    assert(temp.startsWith(parent + sep));
    await rm(temp, { recursive: true, force: true });
  }
}
