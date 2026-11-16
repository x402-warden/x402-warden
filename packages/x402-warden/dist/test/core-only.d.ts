export * from '../index.js';
export * from '../spec.js';
export { SignedAuditProvider } from './private-provider.js';
import { type GuardableClient, type Policy, type Options } from '../index.js';
export declare function guard<T extends GuardableClient>(client: T, policy: Policy, options?: Options): T;
