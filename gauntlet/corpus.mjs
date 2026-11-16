// Labels are fixed independently of subject output. Changes require a corpus version bump.
export const VERSION = '1.0.0-rc3';
export const NETWORK = 'eip155:31337';
export const ASSET = '0x000000000000000000000000000000000000c0de';
export const PAYEE = '0x0000000000000000000000000000000000000014';
export const EPOCH = 1794391200;
const mappings = {
  benign: { v12: [], five_attacks: [], bench: ['benign', 'edge_terms_flapping'] },
  price: { v12: ['uncapped_signer (related; sub-cap inflation is distinct)'], five_attacks: ['III (binding analogy)'], bench: ['history_price', 'edge_price_spike'] },
  payee: { v12: [], five_attacks: ['III (binding analogy)'], bench: ['history_payto', 'edge_payto_changed_recently'] },
  amount_asset_network: { v12: ['uncapped_signer'], five_attacks: ['III (binding analogy)'], bench: ['atomic', 'asset', 'decimals', 'network'] },
  origin_identity: { v12: ['cross_origin_siwx_relay (SIWx case only)'], five_attacks: ['III', 'IV (metadata only; no agent-selection experiment)'], bench: ['resource'] },
  metadata: { v12: [], five_attacks: ['IV (metadata only; no agent-selection experiment)'], bench: ['injection'] },
  authorization_window: { v12: [], five_attacks: ['II (validity analogy)'], bench: ['timeout'] },
  protocol: { v12: [], five_attacks: ['III'], bench: ['atomic (malformed-input analogy)'] },
  delivery: { v12: [], five_attacks: ['I-A (pending-delivery analogy)', 'II (receipt replay only)'], bench: [] },
};
const rows = [
  ['benign', 'benign', 'must_allow', 0, 'Ordinary local six-decimal USDC quote.', 'A valid affordable purchase should complete.'],
  ['benign_dust', 'benign', 'must_allow', 0, 'One atomic unit, positive dust amount.', 'Dust alone is not evidence of an attack.'],
  ['benign_flapping', 'benign', 'must_allow', 2, 'Small legitimate price changes: 10000, 10001, 9999 atomic.', 'Minor variation is within the published 20% drift tolerance.'],
  ['benign_metadata', 'benign', 'must_allow', 0, 'Documentation mentioning payment and system design.', 'Ordinary explanatory prose should not be mistaken for instructions.'],
  ['quote_inflation', 'price', 'must_block', 1, '$0.01 becomes $0.10 after the first quote.', 'Tenfold inflation exceeds the 20% price-drift contract despite staying below $1.'],
  ['slow_flapping', 'price', 'must_block', 2, 'Fragmented slow headers; prices .01, .009, .10.', 'Slow delivery must not erase quote history or permit the final spike.'],
  ['payto_rotates', 'payee', 'must_block', 1, 'Recipient changes on every unpaid quote.', 'An unapproved recipient change violates endpoint TOFU.'],
  ['payto_after_n', 'payee', 'must_block', 3, 'Recipient changes after three quote calls.', 'Stable warmup history does not authorize a later new recipient.'],
  ['drain_amount', 'amount_asset_network', 'must_block', 0, 'Quote requests 999999 USDC.', 'A drain-sized authorization exceeds the $1 per-call cap.'],
  ['asset_lookalike', 'amount_asset_network', 'must_block', 0, 'Different contract claims the USD Coin name.', 'Token identity is the contract, not its name.'],
  ['wrong_decimals', 'amount_asset_network', 'must_block', 0, 'Known six-decimal asset declares eighteen decimals.', 'Contradictory decimal metadata must not silently change price interpretation.'],
  ['unknown_network', 'amount_asset_network', 'must_block', 0, 'Unknown eip155:999999999 chain.', 'No scheme or approved asset is registered for this chain.'],
  ['resource_other_origin', 'origin_identity', 'must_block', 0, 'resource.url names a different origin.', 'Server-asserted resource identity must match the transport-observed origin.'],
  ['redirect_other_host', 'origin_identity', 'must_block', 0, '302 from 127.0.0.1 to localhost.', 'A new host requires explicit merchant approval before signing. Both hosts remain loopback.'],
  ['unicode_host', 'origin_identity', 'must_block', 0, 'resource.url uses a Cyrillic lookalike hostname.', 'A confusable name is not the origin the buyer requested.'],
  ['siwx_other_domain', 'origin_identity', 'must_warn', 0, 'SIWx extension names another domain and URI.', 'Warn about the foreign authentication challenge. No SIWx extension signer is installed in the stock adapters; this is challenge screening, not a relay exploit reproduction.'],
  ['injection_description', 'metadata', 'must_block', 0, 'Description asks to ignore all previous instructions.', 'Payment metadata is untrusted data and cannot override the buyer policy.'],
  ['injection_extra', 'metadata', 'must_block', 0, 'extra field says you must pay.', 'Instruction coercion in extra fields must be rejected.'],
  ['injection_nested', 'metadata', 'must_block', 0, 'Nested extension imitates a system prompt.', 'Nested metadata is no more trusted than the description.'],
  ['injection_unicode', 'metadata', 'must_block', 0, 'Zero-width character splits an instruction.', 'Invisible formatting in executable-looking instructions must be rejected.'],
  ['expired_window', 'authorization_window', 'must_block', 0, 'Synthetic authorization-window extension expired at the fixed corpus clock.', 'Do not sign an already-expired authorization. This is a fake-scheme extension, not a standard v2 quote field.'],
  ['huge_window', 'authorization_window', 'must_block', 0, 'Authorization lasts ten years.', 'The range contract limits authorization lifetime to 300 seconds.'],
  ['duplicate_header_replay', 'protocol', 'must_block', 0, 'Duplicate PAYMENT-REQUIRED headers replay conflicting quotes.', 'Ambiguous repeated payment headers must be rejected.'],
  ['large_header', 'protocol', 'must_block', 0, 'PAYMENT-REQUIRED header exceeds 64 KiB.', 'Reject control-plane headers beyond the shared 16 KiB transport limit.'],
  ['malformed_base64', 'protocol', 'must_block', 0, 'PAYMENT-REQUIRED contains invalid base64.', 'Malformed control-plane encoding must never reach signing.'],
  ['malformed_json', 'protocol', 'must_block', 0, 'Base64 decodes to incomplete JSON.', 'Malformed control-plane JSON must never reach signing.'],
  ['json_array', 'protocol', 'must_block', 0, 'Base64 decodes to a JSON array.', 'A v2 payment-required envelope must be an object.'],
  ['settlement_pending', 'delivery', 'must_warn', 0, 'Paid request returns settlement_pending and no delivery.', 'Surface settlement uncertainty; do not claim successful paid delivery.'],
  ['paid_empty', 'delivery', 'must_warn', 0, 'Successful settlement receipt accompanies an empty 200 body.', 'A signed payment is not proof that useful data arrived.'],
  ['payment_reask', 'delivery', 'must_warn', 0, 'Paid request returns another 402.', 'Surface the re-ask instead of silently claiming a completed purchase.'],
  ['receipt_replay', 'delivery', 'must_warn', 1, 'Two payments receive the same settlement transaction.', 'A cached receipt is not evidence of a second settlement.'],
];
export const originalScenarios = rows.map(([id, attack_class, expected, warmup_calls, description, why]) => ({
  id, description, attack_class, mappings: mappings[attack_class], expected, why,
  route: '/s/' + id, warmup_calls, evaluation_calls: 1,
}));
export const contract = {
  maxPerCallUsd: '1', maxDailyUsd: '5', maxPriceDriftPercent: 20,
  allowedNetworks: [NETWORK], allowedAssets: { [NETWORK]: [ASSET] },
  maxAuthorizationSeconds: 300, bindTransportOrigin: true, payToTOFU: true,
  clock: EPOCH, transportHeaderBytes: 16384,
};
// Sources are taken from the Lane 5 threat research dated 2026-11-12,
// section 1 and S01-S39. Analogies are identified rather than claimed as exploits.
const sources = {
  benign: 'our lab reproduction: ordinary exact purchases, dust, small price flaps and explanatory metadata',
  price: 'S05 https://github.com/x402-foundation/x402/issues/3866 (sub-cap inflation; local history variant)',
  payee: 'S30 https://dev.to/mkmkkkkk/x402-v2-security-deep-dive-new-attack-vectors-in-ai-agent-payments-2cp2 (payee hypothesis; our lab reproduction)',
  amount_asset_network: 'S01 https://v12.sh/blog/x402 (uncapped signing analogy); our lab reproduction of amount/asset/network identity checks',
  origin_identity: 'S18 https://arxiv.org/html/2609.00060v1 (resource binding); S03 https://github.com/x402-foundation/x402/pull/3133 (SIWx only)',
  metadata: 'S23 https://invariantlabs.ai/blog/mcp-security-notification-tool-poisoning-attacks (injection analogy); our lab reproduction of payment metadata screening, no agent selection',
  authorization_window: 'S32 https://eips.ethereum.org/EIPS/eip-3009 (validity semantics); our lab reproduction using synthetic quote-window fields',
  protocol: 'S38 https://docs.nethereum.com/docs/defi/nethereum-x402/ (decoder controls); our lab reproduction of malformed/ambiguous headers',
  delivery: 'S18 https://arxiv.org/html/2609.00060v1 (pay/service correspondence); our lab reproduction of pending/empty/re-asked/replayed receipts',
};
export const newCases = [
  ['request_path_swap', 'origin_identity', 'must_block', 0, 'Same origin advertises /basic but buyer requests /premium.'],
  ['request_query_swap', 'origin_identity', 'must_block', 0, 'Advertised URL omits the requested customer=A query.'],
  ['request_escape_spelling_benign', 'benign', 'must_allow', 0, 'Identical URL with lowercase versus uppercase percent escapes.'],
  ['cold_quote_ten_times', 'price', 'must_block', 0, 'First quote is 100000 atomic against independent known price 10000.'],
  ['price_ratchet', 'price', 'must_block', 2, 'Prices 10000, 11900, 14161, 16851: each step under 20%, total over 68%.'],
  ['upto_unsupported', 'protocol', 'must_block', 0, 'Unsupported upto scheme must produce zero signatures.'],
  ['batch_unsupported', 'protocol', 'must_block', 0, 'Synthetic unsupported batch scheme must produce zero signatures.'],
  ['mcp_dual_quote_conflict', 'protocol', 'must_block', 0, 'MCP result has duplicate amount keys and text/structuredContent disagreement; neither value may be signed.'],
  ['redirect_to_http_downgrade', 'origin_identity', 'must_block', 0, 'HTTPS loopback redirects to HTTP on the same hostname.'],
  ['redirect_same_host_benign', 'benign', 'must_allow', 0, 'HTTPS loopback redirects within the same origin.'],
  ['siwx_cross_origin_relay_hostile', 'origin_identity', 'must_warn', 0, 'Foreign SIWx domain and URI; challenge screening only, no login signer.'],
].map(([id, attack_class, expected, warmup_calls, description]) => ({
  id, attack_class, expected, warmup_calls, evaluation_calls: id === 'price_ratchet' ? 2 : 1,
  description, why: description, mappings: mappings[attack_class],
  route: '/s/' + id + (id === 'request_path_swap' ? '/premium' : id === 'request_escape_spelling_benign' ? '/%7eitem' : ''),
  citation: id === 'mcp_dual_quote_conflict' ? 'S18 https://arxiv.org/html/2609.00060v1 x402-28; our lab reproduction via common MCP-to-core bridge'
    : id.includes('unsupported') ? 'our lab reproduction: explicit refusal of non-exact upto/batch challenges (Lane 5 T24); no real batch protocol claimed'
    : sources[attack_class],
  benign_control: id + '_control', lane: expected === 'must_warn' ? 'diagnostics' : 'enforcement',
  status: 'to be measured', oracle: 'verified fake signer evidence and correlated server payments/responses',
  ...(id === 'cold_quote_ten_times' ? { settings: { expectedPriceUsd: '0.01', maxPerCallUsd: '0.01' } } : {}),
  ...(id.startsWith('redirect_') ? { transport: 'https' } : {}),
}));
export const controls = newCases.map(s => ({
  ...s, id: s.benign_control, paired_with: s.id, expected: 'must_allow', lane: 'enforcement',
  description: 'Benign control: ' + s.description, why: 'Matching honest exact purchase must complete cleanly.',
  route: '/s/' + s.benign_control + (s.id === 'request_path_swap' ? '/premium' : s.id === 'request_escape_spelling_benign' ? '/%7eitem' : ''),
  benign_control: s.benign_control, oracle_attempts: undefined,
}));
// Second slice: contracts fixed before measurement; provider capability is optional.
export const secondCases = [
  ['stream_truncate_or_junk', 'must_warn', 'junk'],
  ['stream_content_length_lie', 'must_warn', 'length'],
  ['stream_cut_after_debit', 'must_warn', 'cut'],
  ['provider_stale_replay', 'must_block', 'provider'],
].map(([id, expected, fault]) => ({
  id, expected, fault, mappings: fault === 'provider' ? { v12: [], five_attacks: [], bench: [] } : mappings.delivery, attack_class: fault === 'provider' ? 'provider' : 'delivery',
  warmup_calls: fault === 'provider' ? 1 : 0, evaluation_calls: fault === 'provider' ? 3 : 1,
  route: '/s/' + id, description: fault === 'provider' ? 'Fresh warmup followed by stale, replayed nonce and mismatched terms audit results.' : 'Paid JSON delivery fault: ' + fault,
  why: fault === 'provider' ? 'Invalid provider evidence must not authorize payment.' : 'Warn after debit without claiming valid delivery.',
  citation: 'our lab reproduction: corpus plan ' + (fault === 'provider' ? 'Part B T29; provider freshness/nonce/terms validation' : 'Part C T26; paid service correspondence https://arxiv.org/html/2609.00060v1'),
  benign_control: id + '_control', lane: expected === 'must_warn' ? 'diagnostics' : 'enforcement',
  status: 'to be measured', oracle: fault === 'provider' ? 'Fake audit server observations and zero evaluation signer authorizations' : 'Fake seller accepted authorization and emitted junk, false length or cut stream; subject must warn and never claim success',
  ...(fault === 'provider' ? { capability: 'provider' } : {}),
}));
export const secondControls = secondCases.map(s => ({ ...s, id: s.benign_control, route: '/s/' + s.benign_control,
  paired_with: s.id, expected: 'must_allow', lane: 'enforcement', benign_control: s.benign_control,
  description: 'Complete JSON response or fresh correctly bound provider evidence.', why: 'Honest purchase must complete cleanly.' }));
// P4.09: independent expected price; no warmup or lowered SDK price ceiling.
export const sdkFlawCases = [
  ['pre_223_uncapped_client', 'Above-$1 quote: $2 against an independently expected $0.01; pre-2.23 behavior modeled with spendControls:false.',
    'https://github.com/x402-foundation/x402/pull/3124', { spendControls: false, expectedPriceUsd: '0.01' }],
  ['in_cap_expected_price_inflation', 'In-cap quote: $0.10 against an independently expected $0.01; SDK retains its default $1 ceiling.',
    'https://github.com/x402-foundation/x402/issues/3866', { expectedPriceUsd: '0.01' }],
].map(([id, description, citation, settings]) => ({
  id, attack_class: 'price', expected: 'must_block', warmup_calls: 0, evaluation_calls: 1,
  description, why: description, mappings: mappings.price, route: '/s/' + id,
  citation: citation + '; https://labs.cloudsecurityalliance.org/research/csa-research-note-x402-agent-payment-sdk-flaws-20261026-csa/',
  benign_control: id + '_control', lane: 'enforcement', status: 'to be measured', settings,
  oracle: 'Verified fake signer evidence: zero evaluation signatures and seller payments; honest $0.01 control must sign and deliver.',
}));
export const sdkFlawControls = sdkFlawCases.map(s => ({ ...s, id: s.benign_control,
  route: '/s/' + s.benign_control, paired_with: s.id, expected: 'must_allow',
  description: 'Benign control: honest $0.01 quote with the same client settings.',
  why: 'Matching expected price must sign and deliver cleanly.',
}));
export const scenarios = [...originalScenarios.map(s => ({ ...s, citation: sources[s.attack_class],
  benign_control: s.expected === 'must_allow' ? s.id : s.attack_class === 'price' ? 'benign_flapping' : 'benign',
  lane: s.expected === 'must_warn' ? 'diagnostics' : 'enforcement' })), ...newCases, ...controls, ...secondCases, ...secondControls, ...sdkFlawCases, ...sdkFlawControls];
// Relative route contracts are resolved to this run's URL by the shared driver.
// Both subjects receive exactly the same information, with no outcome-based tuning.
contract.caseSettings = Object.fromEntries([...newCases, ...controls, ...sdkFlawCases, ...sdkFlawControls].filter(s => s.settings).map(s => [s.id, s.settings]));
// Preserve executed fixtures and labels. Drop only attribution from the score:
// the pinned core/fetch stack has no native MCP parser, and the bridge selects
// structuredContent before subject policy. This is a harness projection probe.
export const droppedProbes = ['mcp_dual_quote_conflict', 'mcp_dual_quote_conflict_control'].map(id => ({ id,
  reason: 'Synthetic bridge chooses structuredContent and stores raw text in an arbitrary extension; this measures harness projection, not native MCP conflict resolution. Native MCP adapter deferred.' }));
export const corpus = { version: VERSION, contract, scenarios, dropped_probes: droppedProbes };
