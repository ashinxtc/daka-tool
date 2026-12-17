// Production's sync-code/KV protocol. Its original, unprefixed Durable Objects
// are archives. Only the new per-family claim journal may be opened here.
import {AccessError} from './server/family-access.js';
import {reconcileReading} from './server/reading-sync.js';
import {readClaimAction,identifyLinked,applyClaimAction} from './server/family-claims.js';
import {readSnapshot,writeSnapshot,deleteSnapshot} from './server/sync-family.js';
import {CLAIMS_KEY,CLAIMS_PROTOCOL,claimKey,isClaimKey,omitClaimMembers,readClaims} from './shared/gold-claims.js';

const cors={
    'Access-Control-Allow-Origin':'*',
    'Access-Control-Allow-Methods':'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers':'Content-Type, X-Device-Role, X-Device-Id, Authorization, X-Device-Fingerprint',
    'Cache-Control':'no-store',
    'Content-Type':'application/json; charset=utf-8'
};
const response=(data,status=200)=>new Response(typeof data==='string'?data:JSON.stringify(data),{status,headers:cors});
const ttl=90*86400;
const journalName=code=>'claims/v1/'+code; // "/" is never valid in a family code.
const headKey='claims:head';
const fail=(status,code,error)=>response({error,code},status);

export default {
    async fetch(request,env) {
        if(request.method==='OPTIONS')return new Response(null,{headers:cors});
        const {searchParams,pathname}=new URL(request.url);
        const code=searchParams.get('code');
        if(!code || code.length<4 || code.length>32)return fail(400,'INVALID_CODE','同步码长度需为 4-32 个字符');
        if(!/^[\w一-鿿-]+$/.test(code))return fail(400,'INVALID_CODE','同步码只能包含字母、数字、中文、连字符或下划线');
        if(request.method==='GET' && pathname==='/claims')return response({feature:CLAIMS_PROTOCOL});
        if(!['/','/ts','/bak','/claims'].includes(pathname))return fail(404,'NOT_FOUND','未找到接口');
        if(request.method!=='GET' && !(request.method==='POST' && ['/', '/claims'].includes(pathname)))
            return fail(405,'METHOD','请求方式无效');
        try {
            const id=env.SYNC_FAMILIES.idFromName(journalName(code));
            return await env.SYNC_FAMILIES.get(id).fetch(request);
        }catch{return fail(503,'STORAGE_UNAVAILABLE','同步暂不可用，请稍后重试。');}
    }
};

// Every paid record produces precisely one deterministic entry. A legacy
// snapshot can change ordinary history, never the server-owned claim subset.
function project(data,state,ts) {
    const history=JSON.parse(data.app_wheel_history || '{}');
    if(!history || typeof history!=='object' || Array.isArray(history))throw new AccessError(409,'CLAIM_LEDGER','账本数据异常，请先同步。');
    for(const key of Object.keys(history))if(isClaimKey(key))delete history[key];
    if(state) {
        for(const r of state.records)if(r.status==='paid')history[claimKey(r)]=r.actual;
        data[CLAIMS_KEY]=JSON.stringify(state);
        data._syncTs=Math.max(ts,Number(data._syncTs)||0);
    }else delete data[CLAIMS_KEY];
    if(data.app_wheel_history || state)data.app_wheel_history=JSON.stringify(history);
    return data;
}

function validateProfiles(previous,next,forceWipe) {
    const before=JSON.parse(previous?.app_profiles_v1 || '[]');
    const after=JSON.parse(next.app_profiles_v1 || '[]');
    const tombstones=JSON.parse(next.app_deleted_profiles_v1 || '{}');
    if(!Array.isArray(after) || (before.length && !after.length))
        throw new AccessError(409,'PROFILE_SAFETY','云端安全拦截：上传的成员列表为空，已拒绝覆盖现有家庭数据！');
    if(before.some(p=>p.name!=='测试员') && after.length===1 && after[0].name==='测试员' && !Object.keys(tombstones).length && !forceWipe)
        throw new AccessError(409,'PROFILE_SAFETY','云端安全拦截：新设备默认测试员试图覆盖现有真实家庭档案！请先拉取云端数据。');
    const names=new Set(after.map(p=>p.name));
    return new Set(before.map(p=>p.name).filter(n=>!names.has(n)&&Number.isFinite(tombstones[n])));
}

export class SyncFamily {
    constructor(ctx,env) {
        this.ctx=ctx;
        this.kv=env.DAKA_SYNC;
        this.namespace=env.SYNC_FAMILIES;
        this.queue=Promise.resolve();
    }
    async fetch(request) {
        const url=new URL(request.url),code=url.searchParams.get('code');
        if(!this.ctx.id.equals(this.namespace.idFromName(journalName(code))))return fail(503,'ARCHIVED','历史存储未启用。');
        // Serialize across external KV awaits as well as local storage operations.
        const result=this.queue.then(()=>this.serve(request,url,'sync:'+code));
        this.queue=result.then(()=>{},()=>{});
        try{return await result;}catch(e){
            if(e instanceof AccessError)return fail(e.status,e.code,e.message);
            return fail(503,'STORAGE_UNAVAILABLE','同步暂不可用，请稍后重试。');
        }
    }
    async alarm() {
        await this.ctx.storage.transaction(async tx=>{
            const head=await tx.get(headKey);
            if(head && head.expires<=Date.now()){
                await deleteSnapshot(tx,head.serial);
                await tx.delete(headKey);
            }
        });
    }
    async save(tx,state,ts,previous) {
        // Store the claims only. Neither the sync code, profile nor family
        // snapshot is copied to this journal. Use the same retention as KV.
        const expires=Date.now()+ttl*1000;
        if(previous?.serial!==state.serial){
            await writeSnapshot(tx,state.serial,state);
            if(previous)await deleteSnapshot(tx,previous.serial);
        }
        await tx.put(headKey,{serial:state.serial,ts,expires});
        await tx.setAlarm(expires);
    }
    async serve(request,url,key) {
        const store=this.ctx.storage;
        if(url.pathname==='/bak'){
            const backup=await this.kv.get(key+':bak');
            return backup?response(backup):fail(404,'MISSING_BACKUP','未找到快照备份数据');
        }
        if(url.pathname==='/ts'){
            const [entry,head]=await Promise.all([this.kv.getWithMetadata(key,{type:'stream'}),store.get(headKey)]);
            if(!entry?.value)return response({ts:0});
            await entry.value.cancel();
            return response({ts:Math.max(entry.metadata?.ts||0,head?.ts||0)});
        }
        const action=url.pathname==='/claims'?await readClaimAction(request):null;
        const raw=await this.kv.get(key);
        if(action) {
            if(!raw)return fail(409,'MISSING_FAMILY','请先同步家庭数据再申领。');
            const base=JSON.parse(raw);
            const user=identifyLinked(request,base,action.parent);
            return store.transaction(async tx=>{
                const head=await tx.get(headKey);
                const state=head?await readSnapshot(tx,head.serial):null;
                if(head&&!state)throw new Error('Missing journal');
                const snapshot=project({...base},state,head?.ts||0);
                const receipt=applyClaimAction(snapshot,action.body,user,Date.now());
                if(!receipt.replayed)await this.save(tx,readClaims(snapshot[CLAIMS_KEY]),
                    Math.max(Date.now(),(Number(snapshot._syncTs)||0)+1),head);
                return response(receipt);
            });
        }

        const head=await store.get(headKey);
        const state=head?await readSnapshot(store,head.serial):null;
        if(head&&!state)throw new Error('Missing journal');
        if(request.method==='GET'){
            if(!raw)return fail(404,'MISSING_FAMILY','未找到数据，请先在其他设备上传');
            return response(state?project(JSON.parse(raw),state,head.ts):raw);
        }
        let data;
        try{data=await request.json();}catch{return fail(400,'INVALID_DATA','请求体不是合法 JSON');}
        if(!data || typeof data!=='object' || Array.isArray(data))return fail(400,'INVALID_DATA','同步数据必须是对象。');
        const old=raw?JSON.parse(raw):null;
        const removed=validateProfiles(old,data,url.searchParams.get('forceWipe'));
        if(!url.searchParams.get('forceWipe'))reconcileReading(old,data);
        if(!old && head && head.expires>Date.now())return fail(409,'RETRY_SYNC','尚未确认家庭状态，请稍后重试。');
        const current=state && old?omitClaimMembers(state,removed):null;
        let ts=typeof data._syncTs==='number'?data._syncTs:Date.now();
        if(current)ts=Math.max(ts,head.ts+1,Number(old._syncTs||0)+1);
        if(current || CLAIMS_KEY in data || data.app_wheel_history?.includes('-CLAIM-gc_'))project(data,current,ts);
        if(old){
            const backup=state?JSON.stringify(project(old,state,head.ts)):raw;
            try{await this.kv.put(key+':bak',backup,{expirationTtl:ttl});}catch{/* Existing best-effort backup policy. */}
        }
        await this.kv.put(key,JSON.stringify(data),{expirationTtl:ttl,metadata:{ts}});
        if(current)await store.transaction(tx=>this.save(tx,current,ts,head));
        return response({ok:true,ts});
    }
}
