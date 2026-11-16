import { lex } from './lexer.js';
import type { Finding, SourceFile } from './types.js';

/** Small, platform-independent glob subset. All matching uses root-relative POSIX paths. */
export function ignoreMatcher(patterns: string[]): (file: string, isDirectory?: boolean) => boolean {
  const expressions = patterns.map(raw => {
    let pattern = raw.trim().replace(/\\/g, '/');
    if (!pattern || /[!\[\]{}\x00-\x1f]/.test(pattern) || /^[a-z]:/i.test(pattern)
      || pattern.split('/').includes('..')) throw new Error('Invalid ignore glob.');
    const anchored = pattern.startsWith('/') || pattern.startsWith('./');
    const directoryOnly = pattern.endsWith('/');
    pattern = pattern.replace(/^(?:\.\/|\/)/, '').replace(/\/$/, '');
    if (!pattern) throw new Error('Invalid ignore glob.');
    let expression = anchored || pattern.includes('/') ? '^' : '^(?:.*/)?';
    for (let i = 0; i < pattern.length; i++) {
      const c = pattern[i];
      if (c === '*' && pattern[i + 1] === '*') {
        if ((i !== 0 && pattern[i - 1] !== '/') || (i + 2 < pattern.length && pattern[i + 2] !== '/'))
          throw new Error('Globstar must occupy a whole path segment.');
        i++;
        if (pattern[i + 1] === '/') { expression += '(?:.*/)?'; i++; }
        else expression += '.*';
      } else if (c === '*') expression += '[^/]*';
      else if (c === '?') expression += '[^/]';
      else expression += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    // A matched directory also excludes all of its descendants.
    return new RegExp(expression + (directoryOnly ? '/.*$' : '(?:/.*)?$'));
  });
  return (file, isDirectory = false) => expressions.some(expression => expression.test(file + (isDirectory ? '/' : '')));
}

/** Suppress only the named rule on the comment's line or the immediately following line. */
export function applySuppressions(files: SourceFile[], findings: Finding[]): void {
  const byFile = new Map<string, Finding[]>();
  for (const f of findings) {
    if (f.status === 'pass' || f.id === 'SCAN001') continue;
    const candidates = byFile.get(f.evidence.file) ?? [];
    candidates.push(f); byFile.set(f.evidence.file, candidates);
  }
  for (const file of files) {
    if (!/\.(?:[cm]?[jt]sx?|py|go)$/i.test(file.file)) continue;
    const candidates = byFile.get(file.file);
    if (!candidates) continue;
    const directives: { id: string; reason: string; line: number; nextLine?: number }[] = [];
    lex(file.text, comment => {
      const match = /^\s*x402-warden-doctor-ignore\s+([A-Z]+\d{3}):\s*(\S[^\r\n]*)\s*$/.exec(comment.text);
      if (!match) return; // Missing/empty reasons never suppress a finding.
      const lineStart = file.text.lastIndexOf('\n', comment.start - 1) + 1;
      const lineEnd = file.text.indexOf('\n', comment.end);
      const standalone = !file.text.slice(lineStart, comment.start).trim()
        && !file.text.slice(comment.end, lineEnd < 0 ? file.text.length : lineEnd).trim();
      directives.push({ id: match[1], reason: match[2].trim(), line: comment.line,
        ...(standalone ? { nextLine: comment.endLine + 1 } : {}) });
    });
    for (const f of candidates) {
      const directive = directives.find(d => d.id === f.id && (d.line === f.evidence.line || d.nextLine === f.evidence.line));
      if (!directive) continue;
      f.status = 'suppressed';
      f.suppressions = [{ kind: 'inSource', status: 'accepted', justification: directive.reason }];
    }
  }
}
