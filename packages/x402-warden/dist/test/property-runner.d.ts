import { MemoryStore } from '../index.js';
export declare const now: number;
export declare const total: (s: any) => bigint;
export declare class Hooks {
    before: any;
    after: any;
    response: any;
    failure: any;
    handlePaymentResponse(ctx: any): any;
    onBeforePaymentCreation(h: any): void;
    onAfterPaymentCreation(h: any): void;
    onPaymentResponse(h: any): void;
    onPaymentCreationFailure(h: any): void;
}
export declare function wireCase(wire: any): Promise<{
    decision: {
        decision: string;
        reasons: string[];
    };
    diagnostics: any[];
    state: import("../index.js").State;
}>;
export declare function sequenceCase(input: any, store: MemoryStore | undefined, restart: any): Promise<{
    decision: {
        decision: string;
        reasons: never[];
    };
    diagnostics: never[];
    state: import("../index.js").State;
}[]>;
export declare function runCase(group: any, input: any): Promise<{
    decision: {
        decision: string;
        reasons: string[];
    };
    diagnostics: any[];
    state: import("../index.js").State;
} | {
    decision: {
        decision: string;
        reasons: never[];
    };
    diagnostics: never[];
    state: import("../index.js").State;
}[]>;
