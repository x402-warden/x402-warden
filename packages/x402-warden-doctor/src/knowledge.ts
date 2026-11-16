/** Dated research snapshot, not a complete advisory database. No release is certified. */
export const advisoryData = {
  checkedAt: '2026-11-12',
  pythonPatch: { floor: '2.20.0', publishedAt: '2026-08-18', source: 'https://pypi.org/project/x402/2.20.0/' },
  csa: { publishedAt: '2026-10-26', source: 'https://labs.cloudsecurityalliance.org/research/csa-research-note-x402-agent-payment-sdk-flaws-20261026-csa/' },
  defaultUsdCap: {
    amount: '1', typescriptFloor: '2.23.0', goFloor: '2.23.0', pythonFloor: '2.20.0',
    scope: 'Default cap only; does not establish protection for every asset, configuration or later issue.',
    source: 'https://github.com/x402-foundation/x402/pull/3124',
  },
  npmFloorPackages: ['@x402/core', '@x402/evm', '@x402/fetch', '@x402/axios', '@x402/extensions', '@x402/svm'],
  legacyNpm: ['x402', 'x402-fetch', 'x402-axios', 'x402-express', 'x402-hono', 'x402-next'],
  coverage: 'Only the recorded minimum cap floors in major version 2 are mapped; other packages/major versions have coverage unknown.',
} as const;

export const upstreamIssues = [
  { number: 3840, kind: 'pull', topic: 'SIWx entitlement', status: 'open' },
  { number: 4094, kind: 'pull', topic: 'hold/reconcile', status: 'open' },
  { number: 4208, kind: 'pull', topic: 'SIWx empty accepts', status: 'open' },
  { number: 3920, kind: 'pull', topic: 'expected price', status: 'open' },
  { number: 4198, kind: 'issues', topic: 'concurrent idempotency', status: 'open' },
  { number: 4191, kind: 'issues', topic: 'classic TypeScript declaration resolution', status: 'open' },
  { number: 4192, kind: 'pull', topic: 'declaration path patch', status: 'open' },
].map(issue => ({ ...issue, checkedAt: '2026-11-12',
  source: `https://github.com/x402-foundation/x402/${issue.kind}/${issue.number}`,
  releaseEvidence: 'fix not established in the installed release',
}));
