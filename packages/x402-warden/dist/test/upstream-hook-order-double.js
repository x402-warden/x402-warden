/** Thin ordering model of TS 2.30 core + HTTP/fetch. Lane B tests real SDKs.
 * Before hooks are OUTSIDE creation's catch; recovery short circuits; paid fetch
 * rejection and v1 processing do not dispatch the v2 response callbacks. */
export class UpstreamHookOrderDouble {
    befores = [];
    afters = [];
    failures = [];
    responses = [];
    failureCalls = 0;
    responseCalls = 0;
    onBeforePaymentCreation(h) { this.befores.push(h); return this; }
    onAfterPaymentCreation(h) { this.afters.push(h); return this; }
    onPaymentCreationFailure(h) { this.failures.push(h); return this; }
    onPaymentResponse(h) { this.responses.push(h); return this; }
    async before(c) {
        for (const h of this.befores) {
            const result = await h(c);
            if (result?.abort)
                return result;
        }
    }
    async after(c) { for (const h of this.afters)
        await h(c); }
    async failure(c) {
        this.failureCalls++;
        for (const h of this.failures) {
            const result = await h(c);
            if (result && typeof result === 'object' && 'recovered' in result)
                return result;
        }
    }
    async response(c) {
        this.responseCalls++;
        for (const h of this.responses) {
            const result = await h(c);
            if (result?.recovered)
                return result;
        }
    }
    async create(c, sign = async () => ({ nonce: 'one' })) {
        const abort = await this.before(c); // throws fail closed; deliberately outside try
        if (abort)
            throw Error(abort.reason);
        try {
            const paymentPayload = await sign();
            await this.after({ ...c, paymentPayload });
            return paymentPayload;
        }
        catch (error) {
            const recovered = await this.failure({ ...c, error });
            if (recovered && 'payload' in recovered)
                return recovered.payload;
            throw error;
        }
    }
    async paidFetch(c, transport, version = 2, sign) {
        const payload = await this.create(c, sign);
        const response = await transport(); // rejection bypasses processPaymentResult
        if (version !== 1)
            await this.response({ ...response, paymentPayload: payload });
    }
}
