import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
export function version(state) {
    if (state.schemaVersion !== undefined && state.schemaVersion !== 1)
        throw Error('unsupported ledger schemaVersion');
    state.schemaVersion = 1;
    return state;
}
const units = (v = '0') => { if (typeof v !== 'string' || !/^\d+$/.test(v))
    throw Error('invalid ledger amount'); return BigInt(v); };
/** Reconciliation runs under the same lock as reservation/settlement. */
export function reconcile(state, now) {
    version(state);
    if (!Number.isSafeInteger(now) || now < 0)
        throw Error('invalid clock');
    units(state.pendingAtomic);
    units(state.spentAtomic);
    units(state.unresolvedAtomic);
    if (state.reservations !== undefined && (!state.reservations || typeof state.reservations !== 'object' || Array.isArray(state.reservations)))
        throw Error('invalid ledger reservations');
    let held = 0n, unresolved = 0n;
    for (const [key, r] of Object.entries(state.reservations ?? {})) {
        if (!r || r.key !== key || !['reserved', 'uncertain', 'unresolved', 'spent', 'released'].includes(r.status) ||
            !Number.isSafeInteger(r.expiresAt) || r.expiresAt < 0 || typeof r.quoteId !== 'string' || !r.quoteId ||
            typeof r.url !== 'string' || typeof r.payTo !== 'string' ||
            (r.tofu !== undefined && !['settlement', 'allowed', 'off'].includes(r.tofu)) ||
            (r.signatureState !== undefined && !['unsigned', 'possible', 'signed'].includes(r.signatureState)) ||
            (r.releaseUnresolvedAfterExpiry !== undefined && typeof r.releaseUnresolvedAfterExpiry !== 'boolean'))
            throw Error('invalid ledger reservation');
        const cost = units(r.amount);
        if (['reserved', 'uncertain'].includes(r.status))
            held += cost;
        if (r.status === 'unresolved')
            unresolved += cost;
    }
    if (units(state.pendingAtomic) < held)
        throw Error('ledger pending total below active reservations');
    if (units(state.unresolvedAtomic) < unresolved)
        throw Error('ledger unresolved total below unresolved reservations');
    const day = new Date(now).toISOString().slice(0, 10);
    if (state.day !== undefined && (typeof state.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(state.day) ||
        !Number.isFinite(Date.parse(state.day)) || new Date(state.day).toISOString().slice(0, 10) !== state.day || state.day > day))
        throw Error('invalid or backward ledger day');
    const rollover = state.day !== undefined && state.day < day;
    if (rollover)
        state.spentAtomic = '0';
    state.day = day;
    state.spentAtomic ??= '0';
    state.pendingAtomic ??= '0';
    state.unresolvedAtomic ??= '0';
    for (const reservation of Object.values(state.reservations ?? {})) {
        // Legacy reservations keep evidence-based commits regardless of the current guard policy.
        reservation.tofu ??= 'settlement';
        if (!Number.isSafeInteger(reservation.expiresAt))
            throw Error('invalid reservation expiry');
        const pending = ['reserved', 'uncertain'].includes(reservation.status);
        const occupied = pending || reservation.status === 'unresolved';
        const unsigned = reservation.signatureState === 'unsigned' && !reservation.authorizationId;
        const unsafeExpiryRelease = reservation.releaseUnresolvedAfterExpiry === true && !!reservation.authorizationId;
        if (occupied && !reservation.cancelUnknown && !reservation.authorizationError && reservation.expiresAt <= now && (unsigned || unsafeExpiryRelease)) {
            const bucket = pending ? 'pendingAtomic' : 'unresolvedAtomic';
            state[bucket] = (units(state[bucket]) - units(reservation.amount)).toString();
            reservation.status = 'released';
            delete reservation.reason;
        }
        else if (pending && !unsigned && (rollover || reservation.expiresAt <= now)) {
            state.pendingAtomic = (units(state.pendingAtomic) - units(reservation.amount)).toString();
            state.unresolvedAtomic = (units(state.unresolvedAtomic) + units(reservation.amount)).toString();
            reservation.status = 'unresolved';
            reservation.reason = rollover ? 'prior_day_unresolved' : 'authorization_expired_unresolved';
        }
    }
    units(state.pendingAtomic);
    units(state.spentAtomic);
    for (const [nonce, expiry] of Object.entries(state.providerNonces ?? {}))
        if (expiry <= now)
            delete state.providerNonces[nonce];
}
function reserveIn(state, key, amount, ttl, options) {
    const now = typeof options.now === 'function' ? options.now() : options.now ?? Date.now();
    if (!Number.isSafeInteger(ttl) || ttl <= 0 || !Number.isSafeInteger(now + ttl))
        throw Error('invalid TTL');
    units(amount);
    reconcile(state, now);
    state.reservations ??= {};
    if (state.reservations[key])
        return { decision: 'block', reasons: ['reservation_conflict'] };
    const decision = options.check(structuredClone(state));
    if (!decision || !['allow', 'block'].includes(decision.decision) || !Array.isArray(decision.reasons))
        throw Error('invalid reserve check');
    if (decision.decision === 'block')
        return decision;
    options.commit?.(state);
    state.reservations[key] = { ...options.reservation, tofu: options.reservation.tofu ?? 'settlement', key, amount, reservedAt: now, expiresAt: now + ttl, status: 'reserved' };
    state.pendingAtomic = (units(state.pendingAtomic) + units(amount)).toString();
    return { decision: 'allow', reasons: [] };
}
/** Single-process only. Transactions are synchronous and clone on commit. */
export class MemoryStore {
    state = {};
    get() { return version(structuredClone(this.state)); }
    set(state) { this.state = version(structuredClone(state)); }
    transaction(update) {
        const state = this.get(), result = update(state);
        if (result instanceof Promise)
            throw Error('transaction callback must be synchronous');
        this.set(state);
        return result;
    }
    reserve(key, amount, ttl, options) {
        return this.transaction(state => reserveIn(state, key, amount, ttl, options));
    }
}
/** Durable local-filesystem store. Atomic mkdir lock + fsynced temp + rename.
 * All writers must use this protocol. Not suitable for NFS/distributed filesystems.
 * A crashed holder leaves a lock: fail closed; operator recovery is explicit. */
export class FileStore {
    lockTimeoutMs;
    onPersistenceBoundary;
    path;
    constructor(path, lockTimeoutMs = 5000, onPersistenceBoundary) {
        this.lockTimeoutMs = lockTimeoutMs;
        this.onPersistenceBoundary = onPersistenceBoundary;
        this.path = resolve(path);
        if (!Number.isSafeInteger(lockTimeoutMs) || lockTimeoutMs < 0)
            throw Error('invalid lock timeout');
    }
    async get() {
        try {
            const state = JSON.parse(await readFile(this.path, 'utf8'));
            if (!state || typeof state !== 'object' || Array.isArray(state))
                throw Error('invalid ledger');
            return version(state);
        }
        catch (error) {
            if (error.code === 'ENOENT')
                return version({});
            throw error;
        }
    }
    async transaction(update) {
        await mkdir(dirname(this.path), { recursive: true });
        const lock = this.path + '.lock', start = Date.now();
        for (;;) {
            try {
                await mkdir(lock);
                break;
            }
            catch (error) {
                const code = error.code;
                // Windows may deny mkdir while another holder's rmdir is delete-pending.
                // Retry acquisition only; never remove or steal an existing lock.
                if (code !== 'EEXIST' && !(process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES')))
                    throw error;
                if (Date.now() - start >= this.lockTimeoutMs)
                    throw Error('store lock timeout', { cause: error });
                await new Promise(r => setTimeout(r, 10));
            }
        }
        const temp = this.path + '.' + randomUUID() + '.tmp';
        try {
            const state = await this.get(), result = update(state);
            if (result instanceof Promise)
                throw Error('transaction callback must be synchronous');
            const file = await open(temp, 'wx', 0o600);
            try {
                await file.writeFile(JSON.stringify(version(state)));
                await file.sync();
            }
            finally {
                await file.close();
            }
            this.onPersistenceBoundary?.('temp_synced', structuredClone(state));
            await rename(temp, this.path);
            this.onPersistenceBoundary?.('renamed', structuredClone(state));
            // Directory handles/fsync are unsupported on Windows. Do not silently
            // suppress POSIX I/O errors: those leave commit durability uncertain.
            if (process.platform !== 'win32') {
                const directory = await open(dirname(this.path), 'r');
                try {
                    await directory.sync();
                }
                finally {
                    await directory.close();
                }
            }
            this.onPersistenceBoundary?.('directory_synced', structuredClone(state));
            return result;
        }
        finally {
            await rm(temp, { force: true });
            await rm(lock, { recursive: true });
        }
    }
    async set(state) {
        await this.transaction(current => { for (const k of Object.keys(current))
            delete current[k]; Object.assign(current, structuredClone(state)); });
    }
    reserve(key, amount, ttl, options) {
        return this.transaction(state => reserveIn(state, key, amount, ttl, options));
    }
}
