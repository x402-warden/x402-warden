import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { scanVersions } from './versions.js';
import { scanSource } from './source.js';
import { scanReview, issueFindings } from './review.js';
import { inspectInstalled } from './installed.js';
import { applySuppressions, ignoreMatcher } from './ignore.js';
import { finding, severityRank, type Finding, type Report, type ScanOptions, type Severity, type SourceFile } from './types.js';
export type { Finding, Report, ScanOptions, Severity, Confidence, SourceFile, Suppression, DependencyIdentity } from './types.js';
export { formatHuman, formatSarif, formatBadge } from './report.js';

const ignored = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'coverage', '.next', '.nuxt', '.cache',
  '.venv', 'venv', '__pycache__', 'vendor', '.tox', '.mypy_cache', 'target']);
const tests = new Set(['test', 'tests', '__tests__', 'fixtures', '__fixtures__']);
const manifests = new Set(['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml',
  'bun.lock', 'go.mod', 'pyproject.toml', 'poetry.lock', 'uv.lock', 'Pipfile', 'Pipfile.lock']);
const source = /\.(?:[cm]?[jt]sx?|py|go)$/i;
const wanted = (name: string) => manifests.has(name) || source.test(name) || /^requirements.*\.(txt|in)$/.test(name) || /^\.env(?:\.|$)/.test(name);

/** Analyze in-memory files, useful for editor integrations. Paths are relative labels. */
export function analyzeFiles(files: SourceFile[]): Report {
  const deps = scanVersions(files);
  const findings = [...deps.findings]; let applicable = deps.applicable;
  for (const f of files) {
    if (!source.test(f.file) && !/^\.env(?:\.|$)/.test(f.file.split('/').at(-1)!)) continue;
    const result = scanSource(f);
    applicable ||= result.applicable;
    findings.push(...result.findings);
  }
  findings.push(...scanReview(files, applicable), ...issueFindings(files, applicable));
  applySuppressions(files, findings);
  return { ...makeReport(findings, applicable, files.length, 0, findings.some(f => f.id === 'SCAN001')), dependencies: deps.dependencies };
}

function makeReport(findings: Finding[], applicable: boolean, filesScanned: number, skippedFiles: number, incomplete: boolean): Report {
  const weights: Record<Severity, number> = { critical: 35, high: 20, medium: 10, low: 4, info: 0 };
  const confidence = { high: 1, medium: 0.65, low: 0.35 };
  const deductions = new Map<string, number>();
  for (const f of findings.filter(f => f.status !== 'pass' && f.status !== 'suppressed'))
    deductions.set(f.id, Math.max(deductions.get(f.id) ?? 0, weights[f.severity] * confidence[f.confidence]));
  const score = applicable ? Math.max(0, Math.round(100 - [...deductions.values()].reduce((a, b) => a + b, 0))) : null;
  findings.sort((a, b) => severityRank[b.severity] - severityRank[a.severity] || a.evidence.file.localeCompare(b.evidence.file)
    || a.evidence.line - b.evidence.line || a.id.localeCompare(b.id));
  return {
    tool: 'x402-warden-doctor', version: '0.9.1', score,
    assessment: 'heuristic review aids; not a security certification',
    grade: score === null ? 'n/a' : score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 70 ? 'C' : score >= 60 ? 'D' : 'F',
    applicable, filesScanned, skippedFiles, incomplete, findings,
    notes: [
      'All output is heuristic review aids; not a security certification. No finding or score certifies runtime safety.',
      'Offline static evidence only: absence findings are heuristics, and a pass is not proof of runtime enforcement.',
      'Patched floors: npm/Go 2.23.0; Python 2.20.0. These are minimum floors, not a claim that every later vulnerability is fixed. npm audit may show no advisory for older versions.',
      'Applicable scans deduct once per rule (largest severity weight times confidence), excluding pass/suppressed findings; grade A>=90, B>=80, C>=70, D>=60, F<60. Non-applicable scans have score null and grade n/a.',
      ...(!applicable ? ['No supported x402 buyer integration was identified; no score or grade is assigned.'] : []),
      ...(incomplete ? ['Scan incomplete: resolve SCAN001 findings before using this grade as a CI gate.'] : []),
    ],
  };
}

/** Read local files only. Never imports or executes the target, follows links, or runs git/package managers. */
export async function scanProject(directory: string, options: ScanOptions = {}): Promise<Report> {
  if (/^(?:\\\\|\/\/|[a-z]+:\/\/)/i.test(directory)) throw new Error('A local project directory is required.');
  const root = await realpath(directory);
  if (!(await stat(root)).isDirectory()) throw new Error('The scan target must be a directory.');
  const files: SourceFile[] = [], issues: Finding[] = [];
  let skipped = 0, bytes = 0, visited = 0, incomplete = false;
  const maxFiles = options.maxFiles ?? 20000, maxFileBytes = options.maxFileBytes ?? 2 * 1024 * 1024;
  if (!Number.isSafeInteger(maxFiles) || maxFiles < 1 || !Number.isSafeInteger(maxFileBytes) || maxFileBytes < 1)
    throw new Error('Scan limits must be positive integers.');
  function issue(file: string, message: string) {
    incomplete = true;
    issues.push(finding('SCAN001', 'low', 'high', file, 1, message,
      'Review the omitted file locally and rerun with appropriate permissions or explicit library scan limits.', 'review'));
  }
  const patterns = [...(options.ignore ?? [])];
  try {
    const ignoreFile = path.join(root, '.x402doctorignore'), metadata = await lstat(ignoreFile);
    if (!metadata.isFile() || metadata.size > maxFileBytes) {
      issue('.x402doctorignore', 'Ignore configuration must be a regular file within the file size limit.');
    } else {
      const text = await readFile(ignoreFile, 'utf8');
      patterns.push(...text.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#')));
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') issue('.x402doctorignore', 'Ignore configuration could not be read.');
  }
  const matchesIgnore = ignoreMatcher(patterns);
  async function walk(dir: string, depth = 0): Promise<void> {
    const label = path.relative(root, dir).split(path.sep).join('/') || '.';
    if (depth > 80) { issue(label, 'Directory depth limit reached.'); return; }
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); }
    catch { issue(label, 'Directory could not be read.'); return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name), relative = path.relative(root, full).split(path.sep).join('/');
      if (entry.isSymbolicLink()) { skipped++; continue; }
      if (matchesIgnore(relative, entry.isDirectory())) { skipped++; continue; }
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules') {
          const installed = await inspectInstalled(root, full, maxFileBytes, Math.max(0, maxFiles - visited), 32 * 1024 * 1024 - bytes, matchesIgnore);
          files.push(...installed.files); issues.push(...installed.findings);
          visited += installed.files.length; bytes += installed.bytes;
          skipped++; continue;
        }
        if (ignored.has(entry.name) || (!options.includeTests && tests.has(entry.name))) { skipped++; continue; }
        await walk(full, depth + 1); continue;
      }
      if (!entry.isFile() || !wanted(entry.name)) continue;
      if (!options.includeTests && /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(entry.name)) { skipped++; continue; }
      if (++visited > maxFiles) { skipped++; if (visited === maxFiles + 1) issue('.', 'File count limit reached.'); continue; }
      try {
        const metadata = await stat(full);
        if (metadata.size > maxFileBytes || bytes + metadata.size > 32 * 1024 * 1024) {
          skipped++; issue(relative, 'File size or total scan byte limit reached.'); continue;
        }
        const text = await readFile(full, 'utf8');
        if (text.includes('\0')) { skipped++; issue(relative, 'Binary content omitted from a supported text file.'); continue; }
        bytes += metadata.size; files.push({ file: relative, text });
      } catch { skipped++; issue(relative, 'File could not be read.'); }
    }
  }
  await walk(root);
  const report = analyzeFiles(files);
  return { ...makeReport([...report.findings, ...issues], report.applicable, files.length, skipped,
    incomplete || [...report.findings, ...issues].some(f => f.id === 'SCAN001')), dependencies: report.dependencies };
}

/** Review findings also participate: --fail-on is a severity threshold, not a confidence filter. */
export function shouldFail(report: Report, threshold: Severity): boolean {
  return report.findings.some(f => f.status !== 'pass' && f.status !== 'suppressed' && severityRank[f.severity] >= severityRank[threshold]);
}
