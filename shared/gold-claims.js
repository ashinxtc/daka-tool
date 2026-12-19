export const CLAIMS_KEY = 'app_gold_claims_v1';
export const CLAIMS_PROTOCOL = 'gold-claims-v1';
export const emptyClaims = () => ({version: 1, serial: 0, records: [], templates: []});
export const validGold = n => Number.isSafeInteger(n) && n >= 1 && n <= 50000;
export const sameProject = (a,b) => a.trim().toLowerCase() === b.trim().toLowerCase();
export const claimKey = record => `${record.child}-CLAIM-${record.id}`;
export function omitClaimMembers(state,removed) {
    const records=state.records.filter(r=>!removed.has(r.child));
    const templates=state.templates.filter(t=>!removed.has(t.child));
    if(records.length===state.records.length && templates.length===state.templates.length)return state;
    return {...state,serial:state.serial+1,records,templates};
}
export const isClaimKey = key => /-CLAIM-gc_[a-f0-9-]{32,48}$/.test(key);
export const belongsToChild = (key,child) => isClaimKey(key)
    ? key.slice(0,key.lastIndexOf('-CLAIM-')) === child
    : key.includes('-EXCHANGE-') ? key.slice(0,key.lastIndexOf('-EXCHANGE-')) === child
    : key.startsWith(`${child}-`);
export function matchingClaims(records, {child, project, complete}) {
    return records.filter(r => r.child === child && r.complete === complete &&
        (r.status === 'pending' || r.status === 'paid') && sameProject(r.project,project));
}
export function pinClaimHistory(local,remote) {
    return Object.fromEntries([
        ...Object.entries(local).filter(([key])=>!isClaimKey(key)),
        ...Object.entries(remote).filter(([key])=>isClaimKey(key))
    ]);
}
export function readClaims(raw) {
    if (raw === undefined || raw === null) return emptyClaims();
    const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (data?.version !== 1 || !Number.isSafeInteger(data.serial) ||
        !Array.isArray(data.records) || !Array.isArray(data.templates)) throw new Error('申领记录格式异常，请刷新同步。');
    return data;
}
