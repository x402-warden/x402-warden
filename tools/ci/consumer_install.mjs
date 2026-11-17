#!/usr/bin/env node
// Consumer environments and builds never use checkout packages or PYTHONPATH.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, basename, join, relative, resolve, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';

export function parseArgs(args) {
  const result = { plan: false };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--plan' && !result.plan) result.plan = true;
    else if (args[i] === '--tree' && !result.tree && args[i + 1] && !args[i + 1].startsWith('--')) result.tree = resolve(args[++i]);
    else if (args[i] === '--node' && !result.node && ['22', 'current'].includes(args[i + 1])) result.node = args[++i];
    else if (args[i] === '--python' && !result.python && ['3.11', '3.13'].includes(args[i + 1])) result.python = args[++i];
    else throw Error(`Unknown, duplicate or incomplete argument: ${args[i]}`);
  }
  if (!result.tree) throw Error('Usage: node tools/ci/consumer_install.mjs --tree DIR [--node 22|current] [--python 3.11|3.13] [--plan]');
  return result;
}

export function buildMatrix({ node, python } = {}) {
  return [
    ...['22', 'current'].flatMap(runtime => ['2.23.0', '2.30.0', 'latest'].map(sdk => ({ kind: 'npm', runtime, sdk }))),
    ...['3.11', '3.13'].flatMap(runtime => ['2.20.0', '2.28.0', null].map(sdk => ({ kind: 'python', runtime, sdk }))),
    ...['22', 'current'].map(runtime => ({ kind: 'doctor', runtime })),
  ].filter(cell => cell.kind === 'python' ? !python || cell.runtime === python : !node || cell.runtime === node);
}

export function checkContents(actual, expected, label = 'artifact') {
  if (!Array.isArray(actual) || actual.some(p => typeof p !== 'string' || p.startsWith('/') || p.includes('\\') || p.split('/').includes('..')) || new Set(actual).size !== actual.length) throw Error(`${label}: invalid or duplicate paths`);
  const missing = expected.filter(p => !actual.includes(p));
  const extra = actual.filter(p => !expected.includes(p));
  if (missing.length || extra.length) throw Error(`${label}: missing [${missing}], extra [${extra}]`);
  return actual.length;
}

// expected-files.json currently specifies npm only. Keep an explicit wheel
// contract here rather than accepting arbitrary files from the build input.
export const wheelModules = ['__init__.py', '_freeze.py', 'guard.py', 'policy.py', 'provider.py', 'py.typed', 'reasons.py', 'spec.py', 'store.py', 'transport.py', 'types.py', 'vectors.py'].map(p => `x402_warden/${p}`);
export function checkWheel(files) {
  const metadata = files.filter(p => /^[^/]+\.dist-info\/METADATA$/.test(p));
  if (metadata.length !== 1 || !/^x402_warden-[^/]+\.dist-info\/METADATA$/.test(metadata[0])) throw Error('wheel: invalid metadata directory');
  const prefix = dirname(metadata[0]).replaceAll('\\', '/');
  return checkContents(files, [...wheelModules, ...['METADATA', 'WHEEL', 'RECORD', 'top_level.txt', 'licenses/LICENSE', 'licenses/NOTICE'].map(p => `${prefix}/${p}`)], 'wheel');
}

export function validateTree(tree) {
  for (const p of ['tools/release/check_pack.mjs', 'tools/release/expected-files.json', 'packages/x402-warden/package.json', 'packages/x402-warden-doctor/package.json', 'packages/x402-warden-py/pyproject.toml', 'examples/quickstart/fetch.mjs', 'examples/quickstart/axios.mjs', 'examples/quickstart/runtime.mjs', 'examples/quickstart/python_httpx.py', 'gauntlet/server.mjs']) {
    if (!existsSync(join(tree, p))) throw Error(`Release tree missing ${p}`);
  }
}

function outside(tree, dir) {
  const rel = relative(realpathSync(tree), realpathSync(dir));
  if (!rel || (!rel.startsWith('..') && !isAbsolute(rel))) throw Error(`Temporary directory is inside release tree: ${dir}`);
}

export async function main(args = process.argv.slice(2)) {
  const options = parseArgs(args);
  validateTree(options.tree);
  const report = { tree: options.tree, matrix: buildMatrix(options), steps: [], skipped: [], environments: [], notes: [
    'npm provenance requires a public repository and is deferred to P6.08; no --provenance flag is used.',
    'PyPI Trusted Publishing requires registry identity/publication and is deferred to P6.08; twine check validates distributions only.',
    'Wheel contents use an explicit contract in consumer_install.mjs because expected-files.json currently lists npm packages only.',
  ] };
  if (options.plan) { console.log(JSON.stringify({ ...report, plan: true }, null, 2)); return 0; }
  const reportPath = resolve(process.env.CONSUMER_INSTALL_REPORT || 'verification/release/consumer-install.json');
  const work = mkdtempSync(join(tmpdir(), 'warden-consumer-'));
  report.work = work;
  const env = { ...process.env, PYTHONPATH: '', PYTHONHOME: '', NODE_PATH: '', PYTHONNOUSERSITE: '1', PYTHONOPTIMIZE: '', PYTHONDONTWRITEBYTECODE: '1', npm_config_cache: join(work, 'npm-cache'), npm_config_provenance: 'false' };
  async function run(label, command, argv, cwd = work, extraEnv = {}, optional = false) {
    console.log(`${label}: ${command} ${argv.join(' ')}`);
    const step = { label, command, args: argv, cwd };
    report.steps.push(step);
    const result = await new Promise(accept => {
      let stdout = '', stderr = '', settled = false;
      const child = spawn(command, argv, { cwd, env: { ...env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      const finish = (code, error) => { if (settled) return; settled = true; clearTimeout(timer); accept({ code, stdout, stderr, error }); };
      const timer = setTimeout(() => { child.kill(); finish(1, 'Timed out after 10 minutes'); }, 600_000);
      child.stdout.on('data', data => { stdout = (stdout + data).slice(-2_000_000); });
      child.stderr.on('data', data => { stderr = (stderr + data).slice(-2_000_000); });
      child.on('error', error => finish(1, error.message));
      child.on('close', (code, signal) => finish(code ?? 1, signal));
    });
    Object.assign(step, { exitCode: result.code, outputTail: (result.stdout + '\n' + result.stderr).slice(-8000), ...(result.error ? { error: result.error } : {}), optional });
    if (result.code && !optional) throw Error(`${label} failed (${result.code}): ${step.outputTail} ${result.error || ''}`);
    return result;
  }
  const json = async (...params) => JSON.parse((await run(...params)).stdout);
  const recordCheck = (label, check) => {
    const step = { label, exitCode: 0, outputTail: '' }; report.steps.push(step);
    try { step.outputTail = String(check()); } catch (error) { step.exitCode = 1; step.outputTail = error.message; throw error; }
  };
  let failed = false;
  try {
    outside(options.tree, work);
    const source = join(work, 'build-source'); mkdirSync(source);
    // Copy only build inputs; do not inherit virtualenvs, installed packages or dist.
    for (const p of ['packages/x402-warden', 'packages/x402-warden-doctor', 'packages/x402-warden-py']) cpSync(join(options.tree, p), join(source, p), { recursive: true,
      filter: path => !relative(join(options.tree, p), path).split(/[\\/]/).some(part => ['node_modules', '.venv', 'dist', 'build', '__pycache__', '.git'].includes(part) || part.endsWith('.egg-info')) });
    const npmCli = [process.env.npm_execpath, join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'), join(dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js')].find(p => p && /npm-cli\.js$/.test(p) && existsSync(p));
    if (!npmCli) throw Error('Cannot locate npm-cli.js; run this script via npm exec -- node (or set npm_execpath).');
    const npm = (label, argv, cwd, node = process.execPath) => run(label, node, [npmCli, ...argv], cwd);
    const artifacts = join(work, 'artifacts'); mkdirSync(artifacts);
    const { checkPack } = await import(pathToFileURL(join(options.tree, 'tools/release/check_pack.mjs')).href);
    const tarballs = {};
    for (const name of ['x402-warden', 'x402-warden-doctor']) {
      const cwd = join(source, 'packages', name);
      await npm(`build dependencies ${name}`, ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], cwd);
      // npm pack defaults lifecycle scripts to foreground even with --json.
      // Suppress their stdout banners so the pack report remains valid JSON.
      const packed = JSON.parse((await npm(`pack ${name}`, ['pack', '--json', '--foreground-scripts=false', '--pack-destination', artifacts], cwd)).stdout);
      recordCheck(`contents ${name}`, () => checkPack(packed, name));
      const packReport = join(work, `${name}-pack.json`); writeFileSync(packReport, JSON.stringify(packed));
      await run(`check_pack CLI ${name}`, process.execPath, [join(options.tree, 'tools/release/check_pack.mjs'), '--package', name, '--input', packReport]);
      tarballs[name] = join(artifacts, basename(packed[0].filename));
      await npm(`publish dry-run ${name}`, ['publish', '--dry-run', '--json', tarballs[name]], work);
    }
    const nodes = { current: process.execPath };
    if (!options.node || options.node === '22') {
      const node22 = process.env.CONSUMER_NODE_22 || (process.versions.node.startsWith('22.') ? process.execPath : 'node22');
      const probe22 = await run('probe Node 22', node22, ['--version'], work, {}, true);
      if (probe22.code === 0 && /^v22\./.test(probe22.stdout.trim())) nodes['22'] = node22;
      else if (options.node) throw Error('Required Node 22 unavailable; set CONSUMER_NODE_22 to the Node 22 executable.');
      else report.skipped.push({ runtime: 'Node 22', reason: 'Unavailable; set CONSUMER_NODE_22 to the Node 22 executable.' });
    }
    const pythons = {};
    for (const version of options.python ? [options.python] : ['3.11', '3.13']) {
      const candidates = [[process.env[`CONSUMER_PYTHON_${version.replace('.', '')}`]], [`python${version}`], ...(process.platform === 'win32' ? [['py', `-${version}`]] : []), ['python']].filter(c => c[0]);
      for (const [cmd, ...prefix] of candidates) {
        const probe = await run(`probe Python ${version}`, cmd, [...prefix, '-c', 'import sys; print("%s.%s" % sys.version_info[:2]); print(sys.executable)'], work, {}, true);
        if (!probe.code && probe.stdout.trim().split(/\r?\n/)[0] === version) { pythons[version] = probe.stdout.trim().split(/\r?\n/)[1]; break; }
      }
      if (!pythons[version]) {
        if (options.python) throw Error(`Required Python ${version} unavailable on this runner.`);
        report.skipped.push({ runtime: `Python ${version}`, reason: 'Interpreter unavailable on this runner.' });
      }
    }
    // The build interpreter need not be a matrix interpreter. Missing matrix
    // versions are skipped, while the runner's Python can still build artifacts.
    const builder = Object.values(pythons)[0] || process.env.PYTHON || 'python';
    await run('Python build version', builder, ['--version']);
    const venvPython = dir => join(dir, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    const buildEnv = join(work, 'python-build');
    await run('create Python build venv', builder, ['-m', 'venv', buildEnv]);
    const buildPython = venvPython(buildEnv);
    await run('install build and twine', buildPython, ['-m', 'pip', 'install', 'build', 'twine']);
    await run('build wheel and sdist', buildPython, ['-m', 'build', '--outdir', artifacts, join(source, 'packages/x402-warden-py')]);
    const wheels = readdirSync(artifacts).filter(p => p.endsWith('.whl'));
    const sdists = readdirSync(artifacts).filter(p => p.endsWith('.tar.gz'));
    if (wheels.length !== 1 || sdists.length !== 1) throw Error('Expected one wheel and one sdist');
    const wheel = join(artifacts, wheels[0]);
    const files = await json('list wheel contents', buildPython, ['-c', 'import json,sys,zipfile; print(json.dumps(zipfile.ZipFile(sys.argv[1]).namelist()))', wheel]);
    recordCheck('wheel contents', () => checkWheel(files));
    await run('twine check', buildPython, ['-m', 'twine', 'check', wheel, join(artifacts, sdists[0])]);
    const examples = dir => {
      cpSync(join(options.tree, 'examples/quickstart'), join(dir, 'examples/quickstart'), { recursive: true });
      cpSync(join(options.tree, 'gauntlet'), join(dir, 'gauntlet'), { recursive: true, filter: p => !p.split(/[\\/]/).includes('node_modules') });
      const runtime = join(dir, 'examples/quickstart/runtime.mjs');
      let text = readFileSync(runtime, 'utf8');
      if (!text.includes("'../../packages/x402-warden/dist/index.js'") || !text.includes('const require = createRequire(')) throw Error('Quickstart helper changed; review consumer adaptation');
      text = text.replace("'../../packages/x402-warden/dist/index.js'", "'x402-warden'");
      const start = text.indexOf('const require = createRequire(');
      const end = text.indexOf('export { guard', start);
      if (end < 0) throw Error('Quickstart helper export missing');
      text = text.slice(0, start) + 'export async function load(name) { return import(name); }\n' + text.slice(end);
      writeFileSync(runtime, text);
    };
    for (const cell of report.matrix) {
      const runtime = cell.kind === 'python' ? pythons[cell.runtime] : nodes[cell.runtime];
      if (!runtime) continue;
      const id = `${cell.kind}-${cell.runtime}-${cell.sdk ?? 'no-sdk'}`;
      try {
        const dir = mkdtempSync(join(work, `${id}-`)); outside(options.tree, dir);
        const entry = { ...cell, directory: dir }; report.environments.push(entry);
        if (cell.kind === 'python') {
          await run(`${id} venv`, runtime, ['-m', 'venv', join(dir, 'venv')]);
          const python = venvPython(join(dir, 'venv'));
          entry.runtimeVersion = (await run(`${id} version`, python, ['--version'], dir)).stdout.trim();
          await run(`${id} install`, python, ['-m', 'pip', 'install', wheel, ...(cell.sdk ? [`x402[httpx,requests]==${cell.sdk}`] : [])], dir);
          entry.installed = await json(`${id} versions`, python, ['-m', 'pip', 'list', '--format=json'], dir);
          await run(`${id} dependencies`, python, ['-m', 'pip', 'check'], dir);
          if (!cell.sdk) await run(`${id} pure policy`, python, ['-I', '-c', "import importlib.util,sys; assert importlib.util.find_spec('x402') is None; import x402_warden.policy as p; assert callable(p.evaluate); assert 'x402' not in sys.modules; print(p.__file__)"], dir);
          else {
            examples(dir);
            const { startRange } = await import(pathToFileURL(join(dir, 'gauntlet/server.mjs')).href);
            const range = await startRange();
            try {
              await run(`${id} httpx quickstart`, python, ['-B', 'examples/quickstart/python_httpx.py'], dir, { RANGE_URL: range.origin });
              recordCheck(`${id} no payments`, () => { if (range.telemetry('benign', 'manual').payments.length) throw Error('Unexpected payment'); return 'No payments'; });
            } finally { await range.close(); }
          }
        } else {
          writeFileSync(join(dir, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
          entry.runtimeVersion = (await run(`${id} version`, runtime, ['--version'], dir)).stdout.trim();
          await npm(`${id} install`, ['install', '--ignore-scripts', '--no-audit', '--no-fund', tarballs[cell.kind === 'doctor' ? 'x402-warden-doctor' : 'x402-warden'], ...(cell.kind === 'npm' ? ['@x402/core', '@x402/fetch', '@x402/axios', '@x402/evm'].map(p => `${p}@${cell.sdk}`).concat('axios') : [])], dir, runtime);
          entry.installed = JSON.parse((await npm(`${id} versions`, ['ls', '--json', '--depth=0'], dir, runtime)).stdout);
          if (cell.kind === 'doctor') {
            // Execute the installed bin target directly, avoiding platform shell shims.
            const bin = join(dir, 'node_modules/x402-warden-doctor/bin/x402-warden-doctor.mjs');
            await run(`${id} help`, runtime, [bin, '--help'], dir);
            const fixture = join(dir, 'tiny'); mkdirSync(fixture);
            writeFileSync(join(fixture, 'package.json'), '{"name":"consumer-fixture","version":"1.0.0","private":true}');
            writeFileSync(join(fixture, 'index.js'), 'export const answer = 42;\n');
            await run(`${id} scan`, runtime, [bin, fixture, '--json'], dir);
          } else {
            examples(dir);
            for (const file of ['fetch.mjs', 'axios.mjs']) await run(`${id} ${file}`, runtime, [`examples/quickstart/${file}`], dir);
          }
        }
      } catch (error) { failed = true; report.steps.push({ label: id, exitCode: 1, outputTail: error.message }); }
    }
  } catch (error) { failed = true; report.error = error.message; console.error(error.message); }
  finally {
    for (const skip of report.skipped) console.log(`SKIP ${skip.runtime}: ${skip.reason}`);
    report.ok = !failed;
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
    console.log(`${report.ok ? 'PASS' : 'FAIL'}: report ${reportPath}; temporary evidence retained at ${work}`);
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(code => { process.exitCode = code; }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
