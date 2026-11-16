import type { State, Store, ReserveOptions, Decision } from './index.js';
export declare function version(state: State): State;
/** Reconciliation runs under the same lock as reservation/settlement. */
export declare function reconcile(state: State, now: number): void;
/** Single-process only. Transactions are synchronous and clone on commit. */
export declare class MemoryStore implements Store {
    private state;
    get(): State;
    set(state: State): void;
    transaction<R>(update: (state: State) => R): R;
    reserve(key: string, amount: string, ttl: number, options: ReserveOptions): Decision;
}
/** Durable local-filesystem store. Atomic mkdir lock + fsynced temp + rename.
 * All writers must use this protocol. Not suitable for NFS/distributed filesystems.
 * A crashed holder leaves a lock: fail closed; operator recovery is explicit. */
export declare class FileStore implements Store {
    private lockTimeoutMs;
    private onPersistenceBoundary?;
    readonly path: string;
    constructor(path: string, lockTimeoutMs?: number, onPersistenceBoundary?: ((boundary: "temp_synced" | "renamed" | "directory_synced", state: State) => void) | undefined);
    get(): Promise<State>;
    transaction<R>(update: (state: State) => R): Promise<R>;
    set(state: State): Promise<void>;
    reserve(key: string, amount: string, ttl: number, options: ReserveOptions): Promise<Decision>;
}
