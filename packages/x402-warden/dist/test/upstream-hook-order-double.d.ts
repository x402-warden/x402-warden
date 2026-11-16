import type { CreationContext, GuardableClient, ResponseContext } from './core-only.js';
/** Thin ordering model of TS 2.30 core + HTTP/fetch. Lane B tests real SDKs.
 * Before hooks are OUTSIDE creation's catch; recovery short circuits; paid fetch
 * rejection and v1 processing do not dispatch the v2 response callbacks. */
export declare class UpstreamHookOrderDouble implements GuardableClient {
    private befores;
    private afters;
    private failures;
    private responses;
    failureCalls: number;
    responseCalls: number;
    onBeforePaymentCreation(h: typeof this.befores[number]): this;
    onAfterPaymentCreation(h: typeof this.afters[number]): this;
    onPaymentCreationFailure(h: typeof this.failures[number]): this;
    onPaymentResponse(h: typeof this.responses[number]): this;
    before(c: CreationContext): Promise<{
        abort: true;
        reason: string;
    } | undefined>;
    after(c: CreationContext & {
        paymentPayload: unknown;
    }): Promise<void>;
    failure(c: CreationContext & {
        error: unknown;
    }): Promise<(object & Record<"recovered", unknown>) | undefined>;
    response(c: ResponseContext): Promise<{
        recovered: true;
    } | undefined>;
    create(c: CreationContext, sign?: () => Promise<unknown>): Promise<unknown>;
    paidFetch(c: CreationContext, transport: () => Promise<ResponseContext>, version?: number, sign?: () => Promise<unknown>): Promise<void>;
}
