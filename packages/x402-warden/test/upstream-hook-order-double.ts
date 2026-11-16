import type { CreationContext, GuardableClient, ResponseContext } from './core-only.js';

/** Thin ordering model of TS 2.30 core + HTTP/fetch. Lane B tests real SDKs.
 * Before hooks are OUTSIDE creation's catch; recovery short circuits; paid fetch
 * rejection and v1 processing do not dispatch the v2 response callbacks. */
export class UpstreamHookOrderDouble implements GuardableClient {
  private befores: Parameters<GuardableClient['onBeforePaymentCreation']>[0][] = [];
  private afters: Parameters<GuardableClient['onAfterPaymentCreation']>[0][] = [];
  private failures: ((ctx: CreationContext & { error: unknown }) => Promise<void | { recovered: true; payload: unknown }>)[] = [];
  private responses: Parameters<GuardableClient['onPaymentResponse']>[0][] = [];
  failureCalls = 0;
  responseCalls = 0;
  onBeforePaymentCreation(h: typeof this.befores[number]) { this.befores.push(h); return this; }
  onAfterPaymentCreation(h: typeof this.afters[number]) { this.afters.push(h); return this; }
  onPaymentCreationFailure(h: typeof this.failures[number]) { this.failures.push(h); return this; }
  onPaymentResponse(h: typeof this.responses[number]) { this.responses.push(h); return this; }
  async before(c: CreationContext) {
    for (const h of this.befores) { const result = await h(c); if (result?.abort) return result; }
  }
  async after(c: CreationContext & { paymentPayload: unknown }) { for (const h of this.afters) await h(c); }
  async failure(c: CreationContext & { error: unknown }) {
    this.failureCalls++;
    for (const h of this.failures) {
      const result: unknown = await h(c);
      if (result && typeof result === 'object' && 'recovered' in result) return result;
    }
  }
  async response(c: ResponseContext) {
    this.responseCalls++;
    for (const h of this.responses) { const result = await h(c); if (result?.recovered) return result; }
  }
  async create(c: CreationContext, sign: () => Promise<unknown> = async () => ({ nonce: 'one' })) {
    const abort = await this.before(c); // throws fail closed; deliberately outside try
    if (abort) throw Error(abort.reason);
    try {
      const paymentPayload = await sign();
      await this.after({ ...c, paymentPayload });
      return paymentPayload;
    } catch (error) {
      const recovered = await this.failure({ ...c, error });
      if (recovered && 'payload' in recovered) return recovered.payload;
      throw error;
    }
  }
  async paidFetch(c: CreationContext, transport: () => Promise<ResponseContext>, version = 2, sign?: () => Promise<unknown>) {
    const payload = await this.create(c, sign);
    const response = await transport(); // rejection bypasses processPaymentResult
    if (version !== 1) await this.response({ ...response, paymentPayload: payload });
  }
}
