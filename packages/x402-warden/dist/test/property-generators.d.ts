import fc from 'fast-check';
export declare const seed = 402;
export declare const counts: {
    G1: number;
    G2: number;
    G3: number;
    G4: number;
    G5: number;
    G6: number;
};
export declare const req: {
    scheme: string;
    network: string;
    asset: string;
    payTo: string;
    amount: string;
    maxTimeoutSeconds: number;
    resource: string;
};
export declare const amounts: fc.Arbitrary<string>;
export declare const requirements: fc.Arbitrary<{
    scheme: string | null;
    network: string | null;
    asset: string | null;
    payTo: string | null;
    amount: string;
    maxTimeoutSeconds: ((string | number | boolean | fc.JsonValue[] | {
        [x: string]: fc.JsonValue | undefined;
    } | undefined) & (string | number | boolean | fc.JsonValue[] | {
        [x: string]: fc.JsonValue | undefined;
    })) | null;
    extra: ((string | number | boolean | fc.JsonValue[] | {
        [x: string]: fc.JsonValue | undefined;
    } | {
        decimals: number;
    } | {
        paymentFlow: "authorization" | "permit2" | "transfer" | null;
    } | {
        validAfter: string;
        validBefore: string;
    } | undefined) & (string | number | boolean | fc.JsonValue[] | {
        [x: string]: fc.JsonValue | undefined;
    } | {
        decimals: number;
    } | {
        paymentFlow: "authorization" | "permit2" | "transfer" | null;
    } | {
        validAfter: string;
        validBefore: string;
    })) | null;
    resource: string;
}>;
export declare const urls: fc.Arbitrary<string>;
export declare const wires: fc.Arbitrary<string>;
export declare const policyFields: string[];
export declare const policies: fc.Arbitrary<{
    [x: string]: readonly [string] | fc.JsonValue | {
        readonly [req.network]: [string];
    } | {
        readonly "https://merchant.example": string;
    };
}>;
export declare const events: readonly ["reserve", "sign", "success", "failure", "missing", "cancel_ok", "cancel_fail", "debited", "not_debited", "repeat", "restart", "midnight", "expire"];
export declare const sequences: fc.Arbitrary<{
    events: ({
        op: string;
        slot: number;
        amount: string;
    } | {
        op: string;
        slot: number;
        amount: string;
        safe: boolean;
    } | {
        op: string;
        slot: number;
        amount?: undefined;
        safe?: undefined;
    })[];
    amount: string;
    dailyCapAtomic: string;
    unsafeExpiry: boolean;
}>;
export declare const generators: {
    G1: fc.Arbitrary<string>;
    G2: fc.Arbitrary<{
        requirements: {
            scheme: string | null;
            network: string | null;
            asset: string | null;
            payTo: string | null;
            amount: string;
            maxTimeoutSeconds: ((string | number | boolean | fc.JsonValue[] | {
                [x: string]: fc.JsonValue | undefined;
            } | undefined) & (string | number | boolean | fc.JsonValue[] | {
                [x: string]: fc.JsonValue | undefined;
            })) | null;
            extra: ((string | number | boolean | fc.JsonValue[] | {
                [x: string]: fc.JsonValue | undefined;
            } | {
                decimals: number;
            } | {
                paymentFlow: "authorization" | "permit2" | "transfer" | null;
            } | {
                validAfter: string;
                validBefore: string;
            } | undefined) & (string | number | boolean | fc.JsonValue[] | {
                [x: string]: fc.JsonValue | undefined;
            } | {
                decimals: number;
            } | {
                paymentFlow: "authorization" | "permit2" | "transfer" | null;
            } | {
                validAfter: string;
                validBefore: string;
            })) | null;
            resource: string;
        };
        accepts: {
            scheme: string | null;
            network: string | null;
            asset: string | null;
            payTo: string | null;
            amount: string;
            maxTimeoutSeconds: ((string | number | boolean | fc.JsonValue[] | {
                [x: string]: fc.JsonValue | undefined;
            } | undefined) & (string | number | boolean | fc.JsonValue[] | {
                [x: string]: fc.JsonValue | undefined;
            })) | null;
            extra: ((string | number | boolean | fc.JsonValue[] | {
                [x: string]: fc.JsonValue | undefined;
            } | {
                decimals: number;
            } | {
                paymentFlow: "authorization" | "permit2" | "transfer" | null;
            } | {
                validAfter: string;
                validBefore: string;
            } | undefined) & (string | number | boolean | fc.JsonValue[] | {
                [x: string]: fc.JsonValue | undefined;
            } | {
                decimals: number;
            } | {
                paymentFlow: "authorization" | "permit2" | "transfer" | null;
            } | {
                validAfter: string;
                validBefore: string;
            })) | null;
            resource: string;
        }[];
    }>;
    G3: fc.Arbitrary<string>;
    G4: fc.Arbitrary<string>;
    G5: fc.Arbitrary<{
        policy: {
            [x: string]: readonly [string] | fc.JsonValue | {
                readonly [req.network]: [string];
            } | {
                readonly "https://merchant.example": string;
            };
        };
        binding: "origin" | "path" | "exact" | "bad" | null;
    }>;
    G6: fc.Arbitrary<{
        events: ({
            op: string;
            slot: number;
            amount: string;
        } | {
            op: string;
            slot: number;
            amount: string;
            safe: boolean;
        } | {
            op: string;
            slot: number;
            amount?: undefined;
            safe?: undefined;
        })[];
        amount: string;
        dailyCapAtomic: string;
        unsafeExpiry: boolean;
    }>;
};
