import { mkdir, mkdtemp, readdir, copyFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from './run.mjs';
import { project, readRun, diff } from './projection.mjs';

const results = fileURLToPath(new URL('results/', import.meta.url));
const args = process.argv.slice(2);
if (args.some(arg => arg !== '--write')) throw new Error('Usage: npm run all [-- --write]');
const root = fileURLToPath(new URL('.tmp/', import.meta.url));
await mkdir(root, { recursive: true });
const temporary = await mkdtemp(path.join(root, 'all-'));
try {
  const outputs = await run(['baseline', 'warden'].map(id => ({ id, module: `adapters/${id}.mjs` })), { out: temporary });
  if (outputs.some(s => s.score.overall.errors || s.score.lanes.accounting.errors)) throw new Error('Harness integration errors; results were not published');
  const differences = diff(project(await readRun(results)), project(await readRun(temporary)));
  if (differences.length) console.log('Gauntlet projection differs:\n' + differences.join('\n'));
  else console.log('OK: gauntlet projection matches results/');
  if (args.includes('--write')) {
    // Preserve the frozen historical references used by the CI regression checker.
    for (const name of await readdir(results))
      if (!name.endsWith('-reference.json')) await rm(path.join(results, name), { recursive: true });
    for (const name of await readdir(temporary))
      await copyFile(path.join(temporary, name), name === 'corpus.json' ? fileURLToPath(new URL('corpus.json', import.meta.url)) : path.join(results, name));
    console.log('Wrote results/ (frozen references preserved)');
  } else if (differences.length) process.exitCode = 1;
} finally {
  await rm(temporary, { recursive: true, force: true });
}
