// Core-only lifecycle fixtures have no HTTP transport. Exercise strict defaults in freeze.test.ts.
export * from '../index.js';
export * from '../spec.js';
export { SignedAuditProvider } from './private-provider.js';
import { guard as realGuard, type GuardableClient, type Policy, type Options } from '../index.js';
export function guard<T extends GuardableClient>(client:T, policy:Policy, options:Options = {}):T {
 return realGuard(client,policy,{requireObservedUrl:false,...options});
}
