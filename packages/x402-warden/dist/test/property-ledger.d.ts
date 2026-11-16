import { type Store, type State } from '../index.js';
export interface Sequence {
    amount: string;
    unsafeExpiry: boolean;
    events: {
        op: string;
        slot: number;
    }[];
}
export declare const start = 1794527990000;
export declare const evidence: {
    source: "operator";
    note: string;
};
export declare const occupied: (s: State) => bigint;
export declare function ledger(sequence: Sequence, initial?: Store, reopen?: () => Store): Promise<unknown[]>;
