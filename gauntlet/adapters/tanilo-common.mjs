import { taniloGuard } from '../rivals/tanilo/node_modules/@tanilo/x402-guard/src/index.js';
import { runSubject } from './subject.mjs';
import { NETWORK, ASSET, PAYEE } from '../corpus.mjs';

export async function runTanilo(recommended = false) {
  await runSubject(async ({ client, input }) => {
    const settings = input.contract.caseSettings?.[input.scenario_id] ?? {};
    // Only independently supplied contract prices become terms. Never learn
    // an expected price or recipient from a seller's challenge.
    const terms = settings.expectedPriceUsd ? [{ agreement_id: 'gauntlet-contract', version: '1',
      seller: 'gauntlet', product_scope: { skus: ['request'] }, currency: 'USD', unit: 'call',
      price_per_unit: settings.expectedPriceUsd, effective_from: '2026-01-01T00:00:00Z' }] : [];
    client.onBeforePaymentCreation(taniloGuard({ mode: 'local',
      fetch: async () => { throw new Error('Hosted service disabled'); },
      now: () => new Date(input.contract.clock * 1000),
      assets: { [NETWORK]: { [ASSET]: { currency: 'USD', decimals: 6 } } },
      terms: terms.length ? [{ resource: input.url, seller: 'gauntlet', sku: 'request', unit: 'call',
        payTo: PAYEE, asset: ASSET, network: NETWORK, terms }] : [],
      cap: { amount: settings.maxPerCallUsd ?? input.contract.maxPerCallUsd, currency: 'USD', scope: 'per_purchase' },
      ...(recommended ? { onNotEvaluated: 'block' } : {}),
    }));
  }, { name: 'tanilo', package: '@tanilo/x402-guard', version: '0.2.0',
    configuration: recommended ? 'local; documented recommended onNotEvaluated=block' : 'local; default policies',
    note: 'Shared SDK and transport; independent binding and cap; fixed price only when present in buyer contract; no daily-spend ledger or delivery diagnostics.' });
}
