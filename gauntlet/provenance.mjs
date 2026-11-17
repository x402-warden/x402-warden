import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { digest } from './fake-network.mjs';
import { sourceDigest } from './source-digest.mjs';
import { wardenUrl } from './adapters/accounting.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
async function tree(directory, suffix, hash = digest) {
  const files = {};
  async function visit(dir, prefix = '') {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) await visit(path.join(dir, entry.name), prefix + entry.name + '/');
      else if (entry.name.endsWith(suffix)) files[prefix + entry.name] = hash(await readFile(path.join(dir, entry.name)));
    }
  }
  await visit(directory);
  return Object.fromEntries(Object.entries(files).sort());
}
export async function accountingProvenance() {
  const packageDir = path.join(repo, 'packages/x402-warden');
  const build = process.env.GAUNTLET_WARDEN_MODULE
    ? { [path.relative(repo, fileURLToPath(wardenUrl)).replaceAll('\\', '/')]: digest(await readFile(wardenUrl)) }
    : Object.fromEntries(Object.entries({
      'index.js': digest(await readFile(wardenUrl)),
      ...Object.fromEntries(Object.entries(await tree(path.join(packageDir, 'dist/src'), '.js')).map(([file, hash]) => ['src/' + file, hash])),
    }).sort());
  const sources = await tree(path.join(packageDir, 'src'), '.ts', sourceDigest);
  const vectors = await tree(path.join(repo, 'spec/policy/vectors'), '.json', sourceDigest);
  const sdk = {};
  for (const name of ['core', 'fetch']) {
    const directory = fileURLToPath(new URL('node_modules/@x402/' + name + '/', import.meta.url));
    const pkg = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'));
    sdk[name] = { version: pkg.version, files: await tree(path.join(directory, 'dist/esm'), '.mjs') };
  }
  let commit = null, commit_error;
  try {
    const head = (await readFile(path.join(repo, '.git/HEAD'), 'utf8')).trim();
    if (!head.startsWith('ref: ')) commit = head;
    else {
      const ref = head.slice(5);
      try { commit = (await readFile(path.join(repo, '.git', ref), 'utf8')).trim(); }
      catch {
        const packed = await readFile(path.join(repo, '.git/packed-refs'), 'utf8');
        commit = packed.split(/\r?\n/).find(line => line.endsWith(' ' + ref))?.split(' ')[0] ?? null;
      }
    }
  } catch (error) { commit_error = error.message; }
  return { commit, ...(commit_error ? { commit_error } : {}),
    note: 'Working tree source and vector hashes normalize CRLF to LF. Build and SDK hashes use raw bytes. Source may differ from the build.',
    warden_module: path.relative(repo, fileURLToPath(wardenUrl)).replaceAll('\\', '/'), build_files: build, artifact_sha256: digest(JSON.stringify(build)),
    source_files: sources, source_sha256: digest(JSON.stringify(sources)),
    vector_files: vectors, vector_set_sha256: digest(JSON.stringify(vectors)), sdk };
}
