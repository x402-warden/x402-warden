import test from 'node:test';
import assert from 'node:assert/strict';

for (const field of ['domain','uri','resources']) test('known gap: auth-only SIWx signs before payment checks: '+field, async()=>{
  const { signInBeforePayment } = await import('../known-gaps.mjs');
  const result = await signInBeforePayment(field);
  assert.equal(result.loginSignatures,1);
  assert.equal(result.paymentSignatures,0);
  assert.equal(result.paymentChecks,0);
  assert.equal(result.reservations,0);
  assert.equal(result.delivered,true);
});
test('accounting: lost response retry retains both holds and resolves without double debit', async()=>{
  const { lostResponseRetry } = await import('../known-gaps.mjs');
  const { before, after, afterDuplicate, authorizationIds, requests } = await lostResponseRetry();
  assert.equal(new Set(authorizationIds).size,2);
  assert.equal(requests,2);
  assert.deepEqual(before,{spent:'0',pending:'200000',unresolved:'0',statuses:['uncertain','uncertain']});
  assert.deepEqual(after,{spent:'100000',pending:'100000',unresolved:'0',statuses:['spent','uncertain']});
  assert.deepEqual(afterDuplicate,after);
});
