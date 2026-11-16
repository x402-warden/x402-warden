// Local signed provider protocol, not a production audit signature format.
import { createHash, verify } from 'node:crypto';
const canonical = x => x === null || typeof x !== 'object' ? JSON.stringify(x)
  : Array.isArray(x) ? '[' + x.map(canonical).join(',') + ']'
  : '{' + Object.keys(x).sort().map(k => JSON.stringify(k) + ':' + canonical(x[k])).join(',') + '}';
export function fixtureTermsDigest(req) {
  const fields = {};
  for (const k of ['scheme', 'network', 'asset', 'payTo', 'resource', 'maxTimeoutSeconds', 'extra']) fields[k] = req[k] ?? null;
  fields.amount = String(req.amount ?? req.maxAmountRequired ?? '');
  return 'v2:' + createHash('sha256').update(canonical(fields)).digest('hex');
}
export function verifyAudit(envelope, publicKey) {
  if (!verify('sha256', Buffer.from(JSON.stringify(envelope.audit)), publicKey, Buffer.from(envelope.signature, 'base64')))
    throw Error('Invalid local provider signature');
  return envelope.audit;
}
