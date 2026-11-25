#!/usr/bin/env node
// Run from any directory. Optional: --package NAME --input npm-pack.json
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { checkDoctorVersion } from './check_versions.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const expected = JSON.parse(readFileSync(join(here, 'expected-files.json'), 'utf8'));

function readReport(path) {
  const bytes = readFileSync(path);
  // Windows PowerShell's > redirection writes UTF-16LE; npm itself writes UTF-8.
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf16le' : 'utf8';
  return JSON.parse(bytes.toString(encoding).replace(/^\uFEFF/, ''));
}

export function checkPack(report, name) {
  if (!Object.hasOwn(expected, name)) throw new Error(`Unknown package: ${name}`);
  if (!Array.isArray(report) || report.length !== 1 || report[0]?.name !== name || !Array.isArray(report[0]?.files)) {
    throw new Error(`Expected one npm pack report for ${name}`);
  }
  const files = report[0].files.map(file => file.path);
  if (files.some(file => typeof file !== 'string') || new Set(files).size !== files.length) {
    throw new Error(`${name}: invalid or duplicate file paths`);
  }
  const missing = expected[name].filter(file => !files.includes(file));
  const extra = files.filter(file => !expected[name].includes(file));
  if (missing.length || extra.length) {
    throw new Error(`${name}: pack mismatch\nMissing: ${missing.join(', ') || '(none)'}\nExtra: ${extra.join(', ') || '(none)'}`);
  }
  return files.length;
}

function pack(name) {
  const args = ['pack', '--dry-run', '--json', '--cache', join(tmpdir(), 'x402-warden-release-npm-cache')];
  // Invoke npm's JS entry directly on Windows, without shell quoting or .cmd execution.
  const cli = [process.env.npm_execpath, join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')]
    .find(path => path && /npm-cli\.js$/.test(path) && existsSync(path));
  if (process.platform === 'win32' && !cli) throw new Error('Cannot locate npm-cli.js; run via npm exec or use --input');
  const result = spawnSync(cli ? process.execPath : 'npm', cli ? [cli, ...args] : args,
    { cwd: join(root, 'packages', name), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${name}: npm pack failed\n${result.stderr}\n${result.stdout}`);
  return JSON.parse(result.stdout);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    let name, input;
    for (let i = 2; i < process.argv.length; i++) {
      const option = process.argv[i];
      if (!['--package', '--input'].includes(option) || !process.argv[i + 1]) throw new Error('Usage: node check_pack.mjs [--package NAME [--input FILE]]');
      if (option === '--package') name = process.argv[++i];
      else input = process.argv[++i];
    }
    if (input && !name) throw new Error('--input requires --package');
    if (name && !Object.hasOwn(expected, name)) throw new Error(`Unknown package: ${name}`);
    for (const pkg of name ? [name] : Object.keys(expected)) {
      const report = input ? readReport(resolve(input)) : pack(pkg);
      const files = checkPack(report, pkg);
      const packageDir = join(root, 'packages', pkg);
      const { version } = readReport(join(packageDir, 'package.json'));
      if (pkg === 'x402-warden-doctor') checkDoctorVersion(version);
      const lock = readReport(join(packageDir, 'package-lock.json'));
      if ([report[0].version, lock.version, lock.packages[''].version].some(actual => actual !== version)) {
        throw new Error(`${pkg}: package manifest, lockfile and archive must all use version ${version}`);
      }
      console.log(`${pkg}@${version}: ${files} expected files; no extra or missing files`);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
