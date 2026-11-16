export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type Confidence = 'high' | 'medium' | 'low';
export interface Suppression { kind: 'inSource'; status: 'accepted'; justification: string }
export interface Finding {
  assessment?: 'heuristic review aid';
  category?: 'safety' | 'compatibility' | 'knowledge';
  references?: string[];
  id: string;
  severity: Severity;
  confidence: Confidence;
  status: 'fail' | 'review' | 'pass' | 'suppressed';
  message: string;
  evidence: { file: string; line: number; matchingLines?: number };
  fix: string;
  suppressions?: Suppression[];
}
export interface ScanOptions { includeTests?: boolean; maxFileBytes?: number; maxFiles?: number; ignore?: string[] }
export interface Report {
  assessment?: 'heuristic review aids; not a security certification';
  dependencies?: DependencyIdentity[];
  tool: 'x402-warden-doctor';
  version: '0.1.0';
  score: number | null;
  grade: 'A' | 'B' | 'C' | 'D' | 'F' | 'n/a';
  applicable: boolean;
  filesScanned: number;
  skippedFiles: number;
  incomplete: boolean;
  findings: Finding[];
  notes: string[];
}
export interface SourceFile { file: string; text: string }
export interface DependencyIdentity {
  name: string; ecosystem: 'npm' | 'pypi' | 'go'; identity: 'scoped' | 'legacy' | 'coinbase-fork' | 'python' | 'go';
  version: string; resolved: boolean; file: string; line: number;
  floor?: string; coverage: 'minimum floor only' | 'coverage unknown'; checkedAt: string;
}
export const severityRank: Record<Severity, number> = { info: 0, low: 1, medium: 2, high: 3, critical: 4 };
export function finding(id: string, severity: Severity, confidence: Confidence,
  file: string, line: number, message: string, fix: string, status: Finding['status'] = 'fail'): Finding {
  return { id, severity, confidence, status, evidence: { file, line }, message, fix, assessment: 'heuristic review aid' };
}
