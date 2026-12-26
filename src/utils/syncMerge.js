import {isSecretKey} from '../../shared/access-policy.js';
import {pinExchangeHistory} from '../../shared/gold-balance.js';
import {CLAIMS_KEY,pinClaimHistory} from '../../shared/gold-claims.js';
import {DELETED_TASKS, mergeTaskDeletions, taskDeletionWrites} from '../../shared/task-deletions.js';
import {mergeEarlyBird, mergeWeekend} from '../../shared/checkin-streaks.js';
// Baselines belong to the snapshot actually read; wall clocks never pick a winner.
export const protectedSnapshot = snapshot => {
    try{return JSON.parse(snapshot?.app_authorized_parents_v1||'null')?.securityVersion===1;}catch{return false;}
};
const missing = Symbol('missing');
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
export const stableStringify = v => JSON.stringify(v, (_, x) => object(x)
    ? Object.fromEntries(Object.keys(x).sort().map(k => [k, x[k]])) : x);
const equal = (a, b) => a === missing || b === missing ? a === b : stableStringify(a) === stableStringify(b);
const own = (v, k) => Object.prototype.hasOwnProperty.call(v, k) ? v[k] : missing;
const decode = v => { if (v === missing) return v; try { return JSON.parse(v); } catch { return v; } };
const identity = item => {
    if (!object(item)) return null;
    for (const k of ['id', 'deviceId', 't']) if (typeof item[k] === 'string' || typeof item[k] === 'number') return `${k}:${item[k]}`;
    return null;
};
const localKeys = new Set(['app_sync_code','app_sync_last_time','app_test_mode']);
export const syncValues = (snapshot = {}) => Object.fromEntries(Object.entries(snapshot).filter(([k]) => k.startsWith('app_') && !localKeys.has(k)));

export function mergeSyncSnapshots(base, local, remote, { resolve = {}, mergeKey } = {}) {
    // Remove the same IDs from all three views before comparing rows. An
    // offline edit to a deleted task cannot turn into an addition or conflict.
    const prior = mergeTaskDeletions(base, local);
    const deleted = mergeTaskDeletions(prior ? { ...local, [DELETED_TASKS]:JSON.stringify(prior) } : local, remote);
    if (deleted) {
        const clean = snapshot => ({ ...snapshot, ...taskDeletionWrites(snapshot || {}, deleted) });
        base = clean(base);
        local = clean(local);
        remote = clean(remote);
    }
    const protectedRemote=protectedSnapshot(remote);
    const conflicts = [];
    const merge = (b, l, r, path) => {
        if (path[0] === 'app_achievements_v1' && path.length === 3 &&
            ['early_bird','weekend_warrior'].includes(path[2]) && l !== missing && r !== missing) return r;
        if (equal(l, b)) return r;
        if (equal(r, b) || equal(l, r)) return l;
        if (object(l) && object(r) && (object(b) || b === missing)) {
            // Resolve dated streak fields as one unit. Unrelated statistics
            // still use the ordinary three-way conflict rules.
            const result = path[0] === 'app_stats_v1' && path.length === 2
                ? { ...mergeEarlyBird(l,r), ...mergeWeekend(l,r) } : {};
            for (const k of new Set([...Object.keys(b === missing ? {} : b), ...Object.keys(l), ...Object.keys(r)])) {
                if (Object.prototype.hasOwnProperty.call(result,k)) continue;
                const v = merge(b === missing ? missing : own(b, k), own(l, k), own(r, k), [...path, k]);
                if (v !== missing) Object.defineProperty(result, k, { value: v, enumerable: true, writable: true, configurable: true });
            }
            return result;
        }
        if (Array.isArray(l) && Array.isArray(r) && (Array.isArray(b) || b === missing)) {
            const lists = [b === missing ? [] : b, l, r];
            const maps = lists.map(items => new Map(items.map(item => [identity(item), item])));
            // Positional arrays and repeated inventory entries are not sets.
            if (maps.every((map, i) => !map.has(null) && map.size === lists[i].length)) {
                const result = [];
                for (const id of new Set([...maps[2].keys(), ...maps[1].keys(), ...maps[0].keys()])) {
                    const v = merge(...maps.map(map => map.has(id) ? map.get(id) : missing), [...path, id]);
                    if (v !== missing) result.push(v);
                }
                return result;
            }
        }
        const key = path[0];
        if (resolve[key] === 'local') return l;
        if (resolve[key] === 'remote') return r;
        conflicts.push({ key, path: path.join('.'), base: b === missing ? null : b,
            local: l === missing ? null : l, remote: r === missing ? null : r });
        return l; // Preview only; callers must not write a conflicted result.
    };
    const data = {};
    for (const key of new Set([...Object.keys(base || {}), ...Object.keys(local || {}), ...Object.keys(remote || {})])) {
        if (!key.startsWith('app_') || localKeys.has(key)) continue;
        if(key===CLAIMS_KEY){
            if(key in remote)data[key]=remote[key];
            continue;
        }
        if(protectedRemote&&isSecretKey(key))continue;
        if(protectedRemote&&key==='app_authorized_parents_v1'){data[key]=remote[key];continue;}
        let b = own(base || {}, key), l = own(local || {}, key);const r = own(remote || {}, key);
        if(key==='app_wheel_history' && (protectedRemote || [base,local,remote].some(snapshot=>snapshot?.[CLAIMS_KEY]||snapshot?.app_wheel_history?.includes('-EXCHANGE-exj_')))){
            const cloud=decode(r), pin=raw=>{
                const value=decode(raw);
                if ((value!==missing && !object(value)) || (cloud!==missing && !object(cloud))) return raw;
                const source=cloud===missing?{}:cloud;
                const pinned=pinClaimHistory(value===missing?{}:value,source);
                return JSON.stringify(pinExchangeHistory(pinned,source,protectedRemote));
            };
            b=pin(b);l=pin(l);
        }
        let v;
        if (mergeKey && !equal(l, b) && !equal(r, b) && l !== missing && r !== missing) v = mergeKey(key, l, r);
        if (v !== undefined) { data[key] = v; continue; }
        const merged = merge(decode(b), decode(l), decode(r), [key]);
        if (merged !== missing) data[key] = equal(merged, decode(l)) ? l : equal(merged, decode(r)) ? r : JSON.stringify(merged);
    }
    return { data, conflicts };
}
