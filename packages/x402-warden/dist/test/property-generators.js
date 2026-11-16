import fc from 'fast-check';
export const seed = 402;
export const counts = { G1: 2000, G2: 2000, G3: 2000, G4: 1000, G5: 1000, G6: 1000 };
export const req = { scheme: 'exact', network: 'eip155:8453', asset: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', payTo: '0x' + '11'.repeat(20), amount: '100000', maxTimeoutSeconds: 60, resource: 'https://merchant.example/item' };
export const amounts = fc.oneof(fc.bigInt({ min: 0n, max: 2n ** 256n }).map(String), fc.tuple(fc.integer({ min: 0, max: 18 }), fc.bigInt({ min: 0n, max: 2n ** 256n })).map(([n, x]) => '0'.repeat(n) + x), fc.constantFrom('', '-1', '1e6', ' 1', '1 ', '1.0', 'NaN', '0x10', '9'.repeat(1000)));
const value = fc.oneof(fc.jsonValue({ maxDepth: 3 }), fc.constantFrom(null, true, false, '', -1, 0, 6, 60));
const extras = fc.oneof(value, fc.record({ decimals: fc.integer({ min: 0, max: 18 }) }), fc.record({ paymentFlow: fc.constantFrom('authorization', 'permit2', 'transfer', null) }), fc.record({ validAfter: amounts, validBefore: amounts }));
export const requirements = fc.record({
    scheme: fc.oneof(fc.constantFrom('exact', 'upto', '', null), fc.string()),
    network: fc.constantFrom(req.network, 'eip155:1', 'eip155:84532', 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'unknown:1', 'eip155:', null),
    asset: fc.constantFrom(req.asset, req.asset.toUpperCase().replace('0X', '0x'), 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', '', null),
    payTo: fc.constantFrom(req.payTo, '0x' + 'AB'.repeat(20), '1'.repeat(32), 'bad', '', null),
    amount: amounts, maxTimeoutSeconds: fc.oneof(fc.integer({ min: -1, max: 1000 }), value), extra: extras,
}).map(r => ({ ...req, ...r }));
export const urls = fc.tuple(fc.constantFrom('https://', 'http://', ''), fc.constantFrom('merchant.example', 'MERCHANT.example:443', 'bücher.example', 'xn--bcher-kva.example', '例え.テスト', 'user:pass@merchant.example', '127.0.0.1:80', '[::1]:8080', 'bad host', ''), fc.constantFrom('/item', '/a/../item', '/%2e/item', '/%2E/item', '/a%2fb/', '/a%2Fb', '/', '/item/', '/é'), fc.oneof(fc.constantFrom('', '?a=1', '?a=2#x', '#fragment', '?x=%2f'), fc.nat().map(n => `?case=${n}`))).map(p => p.join(''));
export const wires = fc.oneof(fc.string(), fc.jsonValue({ maxDepth: 5 }).map(x => Buffer.from(JSON.stringify(x)).toString('base64')), fc.record({ success: fc.boolean(), transaction: fc.oneof(fc.string(), fc.constant(null)), errorReason: fc.constantFrom('settlement_pending', 'before_verify_hook_error', 'before_settle_hook_error', '') }).map(x => Buffer.from(JSON.stringify(x)).toString('base64')), fc.constantFrom('!!!!', 'eyJ', 'e30=', Buffer.from('{"success":true,"success":false}').toString('base64'), Buffer.from('['.repeat(200) + ']'.repeat(200)).toString('base64')));
export const policyFields = ['maxPerCallUsd', 'maxDailyUsd', 'allowedNetworks', 'allowedAssets', 'payToPins', 'maxPriceDriftPercent', 'expectedPriceUsd', 'maxPriceDriftMultiple', 'maxAuthorizationSeconds', 'authorizationClockSkewSeconds', 'releaseUnresolvedAfterExpiry', 'tofu', 'sanctionedAddresses', 'unknown'];
export const policies = fc.tuple(fc.constantFrom(...policyFields), fc.oneof(value, amounts, fc.constantFrom('settlement', 'allowed', 'off', '0.1'), fc.constant([req.network]), fc.constant({ [req.network]: [req.asset] }), fc.constant({ ['https://merchant.example']: req.payTo }))).map(([k, v]) => ({ [k]: v }));
export const events = ['reserve', 'sign', 'success', 'failure', 'missing', 'cancel_ok', 'cancel_fail', 'debited', 'not_debited', 'repeat', 'restart', 'midnight', 'expire'];
const randomEvents = fc.array(fc.record({ op: fc.constantFrom(...events), slot: fc.integer({ min: 0, max: 15 }) }), { minLength: 1, maxLength: 12 });
export const sequences = fc.record({ amount: fc.integer({ min: 1, max: 1000000 }).map(String), dailyCapAtomic: fc.integer({ min: 5, max: 500000 }).map(String), unsafeExpiry: fc.boolean(), events: randomEvents, boundary: fc.boolean() }).map(({ boundary, ...input }) => boundary ? { ...input, events: [
        { op: 'reserve', slot: 0, amount: String(BigInt(input.dailyCapAtomic) / 5n), safe: true },
        { op: 'sign', slot: 0 }, { op: 'midnight', slot: 0 }, { op: 'restart', slot: 0 },
        ...[1, 2, 3].map(slot => ({ op: 'reserve', slot, amount: String(BigInt(input.dailyCapAtomic) / 5n) })),
        { op: 'reserve', slot: 4, amount: String(BigInt(input.dailyCapAtomic) - 4n * (BigInt(input.dailyCapAtomic) / 5n)) },
        { op: 'reserve', slot: 5, amount: '1' }, { op: 'restart', slot: 0 }, { op: 'reserve', slot: 6, amount: '1' },
    ] } : input);
export const generators = { G1: amounts, G2: fc.record({ requirements, accepts: fc.array(requirements, { maxLength: 5 }) }), G3: urls, G4: wires, G5: fc.record({ policy: policies, binding: fc.constantFrom('origin', 'path', 'exact', 'bad', null) }), G6: sequences };
