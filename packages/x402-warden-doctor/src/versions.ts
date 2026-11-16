import { finding, severityRank, type DependencyIdentity, type Finding, type SourceFile } from './types.js';
import { advisoryData } from './knowledge.js';
const npmIdentity = (name: string) => name.startsWith('@x402/') || (advisoryData.legacyNpm as readonly string[]).includes(name)
  || /^@coinbase\/x402(?:$|-)/.test(name);
type Version = [number, number, number, boolean];
function version(s: string): Version | undefined {
  const m = s.match(/^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(-[\w.-]+)?/);
  return m ? [+m[1], +(m[2] ?? 0), +(m[3] ?? 0), !!m[4]] : undefined;
}
function compare(a: Version, b: Version): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || Number(b[3]) - Number(a[3]);
}
/** Deliberately conservative common semver/PEP 440 lower-bound handling. */
export function versionPosture(spec: string, floor: string): 'old' | 'safe' | 'unverified' {
  spec = spec.trim().replace(/^npm:[^@]+@/, '').replace(/^workspace:/, '');
  if (/^(?:https?:|git|file:|link:)/.test(spec)) return 'unverified';
  const f = version(floor)!;
  const branches = spec.split('||');
  let uncertain = false;
  for (const branch of branches) {
    const s = branch.trim();
    const uppers = [...s.matchAll(/(?:^|[\s,])(<|<=)\s*(v?\d+(?:\.\d+){0,2}(?:-[\w.-]+)?)/g)];
    if (uppers.some(m => { const v = version(m[2])!; return compare(v, f) < 0 || (m[1] === '<' && compare(v, f) === 0); })) return 'old';
    // Exact versions, caret, tilde and >= lower bounds. A later exact floor
    // in a conjunction supersedes an earlier lower bound.
    const bounds = [...s.matchAll(/(?:^|[\s,])(?:>=|>|==|=|\^|~=?|)?\s*(v?\d+(?:\.(?:\d+|[xX*]))?(?:\.(?:\d+|[xX*]))?(?:-[\w.-]+)?)/g)];
    const lowers = bounds.map(m => version(m[1])).filter((v): v is Version => !!v);
    if (!lowers.length) { uncertain = true; continue; }
    const lower = lowers.reduce((a, b) => compare(a, b) > 0 ? a : b);
    if (compare(lower, f) < 0) return 'old';
    // Exclusions alone, tags and complex expressions are not proof of safety.
    if (/!=|===|\bor\b/.test(s)) uncertain = true;
  }
  return uncertain ? 'unverified' : 'safe';
}
export function scanVersions(files: SourceFile[]): { findings: Finding[]; applicable: boolean; dependencies: DependencyIdentity[] } {
  const findings: Finding[] = []; let applicable = false;
  const dependencies: DependencyIdentity[] = [];
  const depGroups = new Map<string, { result: Finding; lines: Set<number> }>();
  const seen = new Set<string>();
  function check(f: SourceFile, name: string, spec: string, line: number, resolved = false, ecosystem: DependencyIdentity['ecosystem'] = 'npm') {
    applicable = true;
    const key = `${f.file}:${line}:${name}:${spec}:${resolved}`;
    if (seen.has(key)) return;
    seen.add(key);
    const identity = ecosystem === 'pypi' ? 'python' : ecosystem === 'go' ? 'go'
      : /^@coinbase\//.test(name) || /(?:github(?:\.com)?[:/])coinbase\/x402/i.test(spec) ? 'coinbase-fork'
        : name.startsWith('@x402/') ? 'scoped' : 'legacy';
    const floor = ecosystem === 'pypi' ? advisoryData.pythonPatch.floor
      : ecosystem === 'go' || (advisoryData.npmFloorPackages as readonly string[]).includes(name) ? advisoryData.defaultUsdCap.typescriptFloor : undefined;
    const mapped = !!floor && !['legacy', 'coinbase-fork'].includes(identity) && !!spec.match(/(?:^|[~^>=\s])v?2\./);
    // Never expose arbitrary dependency URLs/tags, which can contain credentials.
    const displayVersion = /^\s*[v\d<>=!~^*., |xX+-]+\s*$/.test(spec) ? spec.trim() : 'unresolved/redacted';
    dependencies.push({ name, ecosystem, identity, version: displayVersion, resolved, file: f.file, line,
      ...(floor ? { floor } : {}), coverage: mapped ? 'minimum floor only' : 'coverage unknown', checkedAt: advisoryData.checkedAt });
    if (!mapped) {
      findings.push(finding('DEP002', 'info', 'low', f.file, line,
        `${name} (${identity}), version ${displayVersion}: coverage unknown; no advisory mapping covers this identity/version.`,
        'Confirm the package publisher and installed artifact; review the dated advisory sources and migrate legacy/fork packages using the upstream migration guide.', 'review'));
      // Preserve DEP001 for unconstrained known packages, without asserting an installed old version.
      if (!floor || ['legacy', 'coinbase-fork'].includes(identity) || /^v?[3-9]\d*\./.test(spec)) return;
    }
    const state = versionPosture(spec, floor!);
    if (state === 'safe') return;
    const exact = /^v?\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(spec.trim()) || resolved;
    const result = finding('DEP001', state === 'old' ? 'high' : 'medium',
      state === 'old' ? (exact ? 'high' : 'medium') : 'low', f.file, line,
      state === 'old' ? `${name} resolves to or permits a version below patched floor ${floor}.`
        : `${name} has no statically verified patched lower bound (${floor}).`,
      ecosystem === 'pypi' ? 'Require x402>=2.20.0 in Python dependencies and regenerate the lockfile offline with your approved tooling.'
        : name.startsWith('github.com') ? 'Require github.com/x402-foundation/x402/go/v2 v2.23.0 or newer in go.mod; update go.sum using your approved tooling.'
          : `Set ${name} to >=2.23.0 (for example ^2.23.0) and regenerate the lockfile with your approved tooling. npm audit may show no advisory for older versions.`,
      state === 'old' ? 'fail' : 'review');
    const groupKey = JSON.stringify([f.file, name]);
    const group = depGroups.get(groupKey);
    if (!group) depGroups.set(groupKey, { result, lines: new Set([line]) });
    else {
      group.lines.add(line);
      const confidenceRank = { low: 0, medium: 1, high: 2 };
      if (severityRank[result.severity] > severityRank[group.result.severity]
        || (result.severity === group.result.severity && confidenceRank[result.confidence] > confidenceRank[group.result.confidence]))
        group.result = result;
    }
  }
  for (const f of files) {
    const base = f.file.split('/').at(-1)!;
    const lines = f.text.split(/\r?\n/);
    const lineAt = (offset: number) => f.text.slice(0, offset).split('\n').length;
    if (['package.json', 'package-lock.json', 'npm-shrinkwrap.json'].includes(base)) {
      let data: unknown;
      try { data = JSON.parse(f.text); } catch {
        findings.push(finding('SCAN001', 'low', 'high', f.file, 1, 'Dependency JSON could not be parsed.',
          'Repair the JSON and rerun the scan.', 'review')); continue;
      }
      // Parse dependency objects, including npm v1 dependencies and v2/v3 packages.
      const locate = (name: string, spec: string) => {
        const at = f.text.indexOf(JSON.stringify(spec), Math.max(0, f.text.indexOf(name)));
        return lineAt(Math.max(0, at));
      };
      function walk(node: unknown, parent = ''): void {
        if (!node || typeof node !== 'object') return;
        for (const [key, value] of Object.entries(node)) {
          const candidate = key.split('node_modules/').at(-1)!;
          const alias = typeof value === 'string' ? value.match(/^npm:((?:@[^/]+\/)?[^@]+)@(.+)$/) : undefined;
          const name = alias && npmIdentity(alias[1]) ? alias[1] : npmIdentity(candidate) ? candidate : undefined;
          if (name) {
            if (typeof value === 'string') check(f, name, alias ? alias[2] : value, locate(key, value));
            else if (value && typeof value === 'object' && 'version' in value && typeof value.version === 'string')
              check(f, name, value.version, locate(key, value.version), true);
          }
          if (base === 'package.json') {
            if (['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'overrides', 'resolutions'].includes(key)
              || parent) walk(value, key);
          } else walk(value, key);
        }
      }
      walk(data);
      if (data && typeof data === 'object' && 'name' in data && 'version' in data
        && typeof data.name === 'string' && typeof data.version === 'string' && npmIdentity(data.name))
        check(f, data.name, data.version, locate(data.name, data.version), true);
    } else if (['yarn.lock', 'pnpm-lock.yaml', 'bun.lock'].includes(base)) {
      let activeName: string | undefined, activeIndent = -1;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const indent = line.search(/\S/);
        if (indent >= 0 && indent <= activeIndent && !/^\s*#/.test(line) && !line.includes('@x402/')) activeName = undefined;
        for (const name of new Set([...line.matchAll(/@(?:x402\/[\w-]+|coinbase\/x402[\w-]*)|\bx402(?:-(?:fetch|axios|express|hono|next))?\b/g)].map(m => m[0]))) {
          if (!line.includes(name)) continue;
          activeName = name;
          activeIndent = indent;
          // pnpm snapshots and Yarn selectors often carry the resolved version.
          const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const matches = [...line.matchAll(new RegExp(escaped + '(?:@|/)([~^<>=v\\d*][^\\s"\'():,]*)', 'g'))];
          for (const match of matches) check(f, name, match[1], i + 1, /^v?\d/.test(match[1]));
        }
        const v = line.match(/^\s+(?:version|specifier):?\s*["']?([^\s"']+)/);
        if (activeName && v) check(f, activeName, v[1], i + 1, /^v?\d/.test(v[1]));
      }
    } else if (base === 'go.mod') {
      for (let i = 0; i < lines.length; i++) {
        const code = lines[i].replace(/\/\/.*$/, '');
        const m = code.match(/(?:^|\s)(github\.com\/x402-foundation\/x402\/go\/v2)\s+(v\d+\.\d+\.\d+[^\s]*)/);
        if (m) check(f, m[1], m[2], i + 1, true, 'go');
      }
    } else if (/^requirements.*\.(?:txt|in)$/.test(base) || ['pyproject.toml', 'poetry.lock', 'uv.lock', 'Pipfile', 'Pipfile.lock'].includes(base)) {
      let block = false;
      for (let i = 0; i < lines.length; i++) {
        const code = lines[i].replace(/\s+#.*$/, '');
        if (/^\s*#/.test(code)) continue;
        if (/^\s*\[/.test(code)) block = false;
        if (/\bname\s*=\s*["']x402["']/.test(code)) { block = true; applicable = true; }
        const lock = block && code.match(/^\s*version\s*=\s*["']([^"']+)/);
        if (lock) { check(f, 'x402', lock[1], i + 1, true, 'pypi'); block = false; }
        const req = code.match(/(?:^\s*|["'])x402(?:\[[^\]]*\])?\s*([<>=!~^*\d][^"';\]\n]*)/i);
        const toml = code.match(/^\s*x402\s*=\s*["']([^"']+)/);
        const table = code.match(/^\s*x402\s*=\s*\{[^}]*version\s*=\s*["']([^"']+)/);
        if (table || toml || req) check(f, 'x402', (table || toml || req)![1].trim(), i + 1, false, 'pypi');
        else if (/^\s*x402\s*(?:;.*)?$/.test(code) || /["']x402["']\s*,?\s*$/.test(code)) check(f, 'x402', '*', i + 1, false, 'pypi');
      }
    }
  }
  for (const { result, lines } of depGroups.values()) {
    result.evidence = { ...result.evidence, line: Math.min(...lines), matchingLines: lines.size };
    findings.push(result);
  }
  return { findings, applicable, dependencies };
}
