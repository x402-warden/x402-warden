import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { sourceDigest } from '../source-digest.mjs';

test('source digest hashes LF and CRLF files identically', () => {
  const lf = Buffer.from('line one\nline two (€)\n');
  const crlf = Buffer.from('line one\r\nline two (€)\r\n');
  const expected = createHash('sha256').update(lf).digest('hex');
  assert.equal(sourceDigest(lf), expected);
  assert.equal(sourceDigest(crlf), expected);
});
