import { severityRank, type Report } from './types.js';

const displayPath = (s: string) => s.replace(/[\x00-\x1f\x7f-\x9f]/g, '?');
export function formatHuman(report: Report): string {
  const lines = [report.applicable ? `x402-warden-doctor: ${report.score}/100 (${report.grade})`
    : 'x402-warden-doctor: n/a (no supported x402 buyer integration found)',
    `${report.filesScanned} files scanned; ${report.skippedFiles} files/directories skipped${report.incomplete ? '; INCOMPLETE' : ''}.`,
    ...(!report.applicable ? ['No supported x402 buyer integration identified.'] : [])];
  if (!report.findings.length) lines.push('No supported posture problems found.');
  for (const dep of report.dependencies ?? []) lines.push(
    `${dep.ecosystem} ${dep.name} (${dep.identity}) ${dep.version}; floor ${dep.floor ?? 'unmapped'}; ${dep.coverage} (checked ${dep.checkedAt}).`);
  for (const f of report.findings) {
    lines.push('', `[${f.status.toUpperCase()}] ${f.id} ${f.severity} (confidence: ${f.confidence}) ${displayPath(f.evidence.file)}:${f.evidence.line}`
      + (f.evidence.matchingLines !== undefined ? ` (${f.evidence.matchingLines} matching lines)` : ''),
      `  ${f.message}`, `  Fix: ${f.fix}`);
    for (const suppression of f.suppressions ?? []) lines.push(`  Suppressed: ${displayPath(suppression.justification)}`);
  }
  lines.push('', ...report.notes);
  return lines.join('\n') + '\n';
}
export function formatSarif(report: Report): object {
  const rules = [...new Set(report.findings.map(f => f.id))].sort();
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json', version: '2.1.0',
    runs: [{
      tool: { driver: { name: report.tool, version: report.version, rules: rules.map(id => ({ id,
        shortDescription: { text: ({ DEP001: 'Patched SDK floor', CFG001: 'Spend controls disabled', CFG002: 'Uncapped assets',
          HOOK001: 'Client lifecycle wiring', PIN001: 'Expected-price/payee pinning', BUDGET001: 'Cumulative budget',
          LOOP001: 'Payment retry bounds', SECRET001: 'Embedded signing secret', SIWX001: 'SIWx origin binding',
          GUARD001: 'Warden configuration', CUSTOM001: 'Custom payment signing bypasses SDK hooks', SCAN001: 'Scan completeness' } as Record<string, string>)[id] ?? id },
      })) } },
      invocations: [{ executionSuccessful: !report.incomplete }],
      properties: { score: report.score, grade: report.grade, applicable: report.applicable, incomplete: report.incomplete, assessment: report.assessment },
      results: report.findings.filter(f => f.status !== 'pass').map(f => ({
        ruleId: f.id, ruleIndex: rules.indexOf(f.id),
        level: severityRank[f.severity] >= 3 ? 'error' : severityRank[f.severity] >= 1 ? 'warning' : 'note',
        message: { text: `${f.message} Fix: ${f.fix}` },
        ...(f.suppressions ? { suppressions: f.suppressions } : {}),
        locations: [{ physicalLocation: {
          artifactLocation: { uri: f.evidence.file.split('/').map(encodeURIComponent).join('/'), uriBaseId: '%SRCROOT%' },
          region: { startLine: f.evidence.line },
        } }],
        properties: { confidence: f.confidence, severity: f.severity, status: f.status,
          ...(f.evidence.matchingLines !== undefined ? { matchingLines: f.evidence.matchingLines } : {}),
          'security-severity': ({ critical: '9.0', high: '7.0', medium: '4.0', low: '1.0', info: '0.0' })[f.severity] },
      })),
    }],
  };
}
export function formatBadge(report: Report): string {
  const suppressed = report.findings.filter(f => f.status === 'suppressed').length;
  const label = (report.incomplete ? 'incomplete' : report.applicable ? `${report.grade} ${report.score}/100` : 'not detected')
    + (suppressed ? `; ${suppressed} suppressed` : '');
  const rightWidth = suppressed ? Math.max(200, label.length * 8 + 16) : 112;
  const color = report.incomplete || !report.applicable || report.score === null ? '#6b7280' : report.score >= 90 ? '#16843c' : report.score >= 70 ? '#a66c00' : '#c33';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${124 + rightWidth}" height="24" role="img" aria-label="x402-warden-doctor heuristic review aid: ${label}"><title>x402-warden-doctor heuristic review aid; not a security certification: ${label}</title><rect width="124" height="24" fill="#333"/><rect x="124" width="${rightWidth}" height="24" fill="${color}"/><g fill="#fff" font-family="Verdana,sans-serif" font-size="12" text-anchor="middle"><text x="62" y="16">x402-warden-doctor</text><text x="${124 + rightWidth / 2}" y="16">${label}</text></g></svg>\n`;
}
