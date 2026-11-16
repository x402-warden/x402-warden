import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { finding, type Finding, type SourceFile } from './types.js';
import { advisoryData } from './knowledge.js';

/** Inspect known package metadata only. Never import packages or follow symlinks. */
export async function inspectInstalled(root: string, modules: string, maxBytes: number, maxFiles: number, totalBytes: number,
  excluded: (file: string, isDirectory?: boolean) => boolean): Promise<{ files: SourceFile[]; findings: Finding[]; bytes: number }> {
  const files: SourceFile[] = [], findings: Finding[] = [];
  let bytes = 0;
  const targets: string[] = advisoryData.legacyNpm.map(name => path.join(modules, name));
  const label = (p: string) => path.relative(root, p).split(path.sep).join('/');
  const issue = (p: string) => findings.push(finding('SCAN001', 'low', 'high', label(p), 1,
    'Installed declaration metadata could not be inspected within local scan bounds.', 'Review package metadata permissions, links and size; rerun the scan.', 'review'));
  for (const scopeName of ['@x402', '@coinbase']) {
    const scope = path.join(modules, scopeName);
    if (excluded(label(scope), true)) continue;
    try {
      const metadata = await lstat(scope);
      if (metadata.isSymbolicLink()) { issue(scope); continue; }
      if (!metadata.isDirectory()) continue;
      const entries = await readdir(scope, { withFileTypes: true });
      const candidates = entries.filter(entry => scopeName === '@x402' || /^x402(?:$|-)/.test(entry.name));
      targets.push(...candidates.slice(0, 100).map(entry => path.join(scope, entry.name)));
      if (candidates.length > 100) issue(scope);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') issue(scope); }
  }
  for (const dir of targets) {
    const manifest = path.join(dir, 'package.json');
    if (excluded(label(dir), true) || excluded(label(manifest))) continue;
    try {
      const dirMetadata = await lstat(dir);
      if (dirMetadata.isSymbolicLink()) { issue(dir); continue; }
      if (!dirMetadata.isDirectory()) continue;
      try {
        const metadata = await lstat(manifest);
        if (files.length >= maxFiles || bytes + metadata.size > totalBytes) { issue(manifest); break; }
        if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > maxBytes) { issue(manifest); continue; }
        const text = await readFile(manifest, 'utf8');
        const pkg = JSON.parse(text);
        files.push({ file: label(manifest), text });
        bytes += metadata.size;
        const name = path.basename(dir);
        if (path.basename(path.dirname(dir)) !== '@x402'
          || !['core', 'fetch', 'axios', 'express', 'hono', 'next', 'http'].includes(name) && !name.includes('http')) continue;
        let exists = false;
        if (typeof pkg.types === 'string' && pkg.types && !path.isAbsolute(pkg.types)
          && !pkg.types.includes('\\') && !pkg.types.includes(':')) {
          const target = path.resolve(dir, pkg.types), relative = path.relative(dir, target);
          if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
            let current = dir; exists = true;
            for (const segment of relative.split(path.sep)) {
              current = path.join(current, segment);
              try {
                const metadata = await lstat(current);
                if (metadata.isSymbolicLink() || (current === target ? !metadata.isFile() : !metadata.isDirectory())) { exists = false; break; }
              } catch { exists = false; break; }
            }
          }
        }
        if (!exists) findings.push({ ...finding('TYPES001', 'medium', 'high', label(manifest), 1,
          'Installed @x402 HTTP package has no existing local top-level types target; classic node TypeScript resolution may break. #4191 / PR #4192 open as of 2026-11-12; fix not established in the installed release.',
          'Inspect the published declarations; use exports-aware node16/nodenext/bundler resolution if appropriate, or a verified artifact with a valid top-level types path. Do not assume PR #4192 shipped.', 'review'),
          category: 'compatibility', references: ['https://github.com/x402-foundation/x402/issues/4191', 'https://github.com/x402-foundation/x402/pull/4192'] });
      } catch { issue(manifest); }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') issue(dir); }
  }
  return { files, findings, bytes };
}
