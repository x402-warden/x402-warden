import { createHash } from 'node:crypto';

export function sourceDigest(bytes) {
  // Latin-1 maps each byte directly, so only CRLF sequences change.
  return createHash('sha256').update(bytes.toString('latin1').replaceAll('\r\n', '\n'), 'latin1').digest('hex');
}
