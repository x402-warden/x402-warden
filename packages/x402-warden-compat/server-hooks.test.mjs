import {test} from 'node:test';
import assert from 'node:assert/strict';
// Replay the same server-hook assertions on 2.30 and 2.31.
for (const tag of ['230', '231']) {
const version = `2.${tag.slice(1)}.0`;
const {x402ResourceServer,AfterSettleAbortError,isAfterSettleAborted} = await import(`core${tag}/server`);

const requirements = {scheme:'exact',network:'eip155:31337',asset:'0x'+'11'.repeat(20),payTo:'0x'+'22'.repeat(20),amount:'100000',maxTimeoutSeconds:60};
const payload = {x402Version:2,accepted:requirements,payload:{signature:'inert'}};
function server() {
  const calls = {verify:0,settle:0};
  const facilitator = {
    async verify() {calls.verify++; return {isValid:true};},
    async settle() {calls.settle++; return {success:true,transaction:'tx',network:requirements.network};},
  };
  const instance = new x402ResourceServer(facilitator);
  instance.register(requirements.network,{scheme:'exact'});
  return {instance,calls};
}
test(`${version} beforeVerify throw returns invalidReason and skips facilitator`, async () => {
  const {instance,calls} = server();
  instance.onBeforeVerify(async () => {throw Error('fault');});
  const result = await instance.verifyPayment(payload,requirements);
  assert.equal(result.isValid,false);
  assert.equal(result.invalidReason,'before_verify_hook_error');
  assert.equal(calls.verify,0);
});
test(`${version} beforeSettle throw is SettleError(400) with empty transaction`, async () => {
  const {instance,calls} = server();
  instance.onBeforeSettle(async () => {throw Error('fault');});
  await assert.rejects(instance.settlePayment(payload,requirements), error => {
    assert.equal(error.name,'SettleError'); assert.equal(error.statusCode,400);
    assert.equal(error.errorReason,'before_settle_hook_error'); assert.equal(error.transaction,'');
    return true;
  });
  assert.equal(calls.settle,0);
});
test(`${version} advisory afterSettle throw preserves successful result`, async () => {
  const {instance,calls} = server();
  instance.onAfterSettle(async () => {throw Error('advisory');});
  const result = await instance.settlePayment(payload,requirements);
  assert.equal(result.success,true); assert.equal(result.transaction,'tx');
  assert.equal(calls.settle,1);
});

// Real server semantics, complemented by cross-version wire replay in harness.
test(`${version} AfterSettleAbortError preserves transaction and stops later hooks`, async () => {
  const {instance,calls}=server(); let later=0;
  instance.onAfterSettle(async()=>{throw new AfterSettleAbortError('compat_after_settle_abort');});
  instance.onAfterSettle(async()=>{later++;});
  const result=await instance.settlePayment(payload,requirements);
  assert.equal(result.success,false);assert.equal(result.transaction,'tx');
  assert.equal(result.errorReason,'compat_after_settle_abort');
  assert.equal(isAfterSettleAborted(result),true);
  assert.equal(calls.settle,1);assert.equal(later,0);
});
test(`${version} preflight cancellation reports settlement_preflight_failed and skips facilitator`, async () => {
  const {instance,calls}=server();const cancellations=[];
  instance.onVerifiedPaymentCanceled(async ctx=>{cancellations.push(ctx);});
  instance.onBeforeSettle(async()=>{throw Error('preflight fault');});
  await assert.rejects(instance.settlePayment(payload,requirements,{},undefined,undefined,'before-handler'),e=>e.errorReason==='before_settle_hook_error');
  assert.equal(calls.settle,0);assert.equal(cancellations.length,1);
  assert.equal(cancellations[0].reason,'settlement_preflight_failed');
});

}
