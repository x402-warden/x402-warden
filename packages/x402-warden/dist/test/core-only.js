// Core-only lifecycle fixtures have no HTTP transport. Exercise strict defaults in freeze.test.ts.
export * from '../index.js';
export * from '../spec.js';
export { SignedAuditProvider } from './private-provider.js';
import { guard as realGuard } from '../index.js';
export function guard(client, policy, options = {}) {
    return realGuard(client, policy, { requireObservedUrl: false, ...options });
}
