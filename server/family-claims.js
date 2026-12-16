import {AccessError, readSmallJson, ACCESS_KEY} from './family-access.js';
import {CLAIMS_KEY, CLAIMS_PROTOCOL, claimKey, isClaimKey, matchingClaims, omitClaimMembers, readClaims, sameProject, validGold} from '../shared/gold-claims.js';

const fail = (status, code, message) => { throw new AccessError(status,code,message); };
const invalid = message => fail(400,'INVALID_CLAIM',message);
const forbidden = () => fail(403,'PARENT_REQUIRED','请使用本家庭仍在绑定的家长设备审批。');
const parse = (snapshot,key,fallback) => snapshot?.[key] == null ? fallback : JSON.parse(snapshot[key]);
function text(value, max, required=false) {
    if (typeof value!=='string' || value.length>max || (required && !value.trim())) invalid('请检查项目名称、说明和留言。');
    return value.trim();
}
function amount(value) {
    if (!validGold(value)) invalid('请输入 1 至 50,000 之间的整数元宝。');
    return value;
}
function requireChild(snapshot, child, expected) {
    const profile=parse(snapshot,'app_profiles_v1',[]).find(p=>p.name===child);
    const identity=profile ? JSON.stringify([profile.id ?? null, profile.createdAt ?? null]) : null;
    if (!profile || (expected!==undefined && identity!==expected)) {
        fail(409,'CHILD_CHANGED','孩子资料尚未同步或已改变，请先同步再操作。');
    }
    return identity;
}

// Snapshot writers may update other fields but cannot create, erase or change a claim or its credit.
export function protectClaimWrites(previous,next) {
    let canonical=previous?.[CLAIMS_KEY];
    const removedCredits=new Set();
    // The existing member-removal workflow must not block sync or give a later
    // profile with the same name the former child's templates and credits.
    if(canonical && previous.app_profiles_v1!==next.app_profiles_v1 && next.app_deleted_profiles_v1) {
        const tombstones=parse(next,'app_deleted_profiles_v1',{});
        const remaining=new Set(parse(next,'app_profiles_v1',[]).map(p=>p.name));
        const removed=new Set(parse(previous,'app_profiles_v1',[]).map(p=>p.name)
            .filter(name=>!remaining.has(name) && Number.isFinite(tombstones[name])));
        if(removed.size) {
            const state=readClaims(canonical);
            canonical=JSON.stringify(omitClaimMembers(state,removed));
            for(const r of state.records)if(removed.has(r.child) && r.status==='paid')removedCredits.add(claimKey(r));
        }
    }
    if (next[CLAIMS_KEY] !== undefined && next[CLAIMS_KEY] !== previous?.[CLAIMS_KEY] && next[CLAIMS_KEY]!==canonical) {
        fail(409,'CLAIMS_CHANGED','申领记录由云端管理，请先同步。');
    }
    if (canonical!==undefined)next[CLAIMS_KEY]=canonical;
    if (!removedCredits.size && previous?.app_wheel_history===next.app_wheel_history) return;
    const before=parse(previous,'app_wheel_history',{}), after=parse(next,'app_wheel_history',{});
    for (const key of new Set([...Object.keys(before),...Object.keys(after)])) {
        if(removedCredits.has(key)){delete after[key];continue;}
        if (isClaimKey(key) && before[key]!==after[key]) fail(409,'CLAIM_LEDGER','申领奖励不能通过上传改动，请先同步。');
    }
    if(removedCredits.size)next.app_wheel_history=JSON.stringify(after);
}

async function identify(family, tx, request, snapshot, parent) {
    const role=parent?'parent':'main';
    const user=await family.access.authorize(request,[role],tx);
    const locked=(await tx.get(ACCESS_KEY))?.locked;
    // Activated families require the actual paired credential, including on retries.
    if (locked && (!user || user.hash===user.id)) forbidden();
    if (locked) return user;
    return identifyLinked(request,snapshot,parent,user?.id);
}

export function identifyLinked(request,snapshot,parent,deviceId) {
    const role=parent?'parent':'main';
    const id=deviceId || request.headers.get('X-Device-Id');
    if (!id || id.length>128 || request.headers.get('X-Device-Role')!==role) forbidden();
    if (!parent) return {id};
    const auth=parse(snapshot,'app_authorized_parents_v1',{});
    const bound=auth.devices?.find(d=>d.deviceId===id || d.authorizedDeviceIds?.includes(id));
    if (!bound || auth.securityVersion===1) forbidden();
    for (const key of [id,bound.fingerprint].filter(Boolean)) {
        const revoked=auth.revokedDevices?.[key];
        if (revoked && !(bound.authorizedAtByIdentity?.[key]>revoked)) forbidden();
    }
    return {id,label:bound.role || '家长'};
}

function upsertTemplate(state,child,project,value,id) {
    const old=state.templates.find(t=>t.child===child && sameProject(t.project,project));
    if (id && !state.templates.some(t=>t.child===child && t.id===id)) fail(409,'MISSING_TEMPLATE','模板已删除，请重新选择。');
    if (id && old && old.id!==id) invalid('已有同名模板，请修改名称。');
    const target=id || old?.id || crypto.randomUUID();
    state.templates=state.templates.filter(t=>t.id!==target);
    state.templates.unshift({id:target,child,project,amount:value});
}

function apply(state, snapshot, body, now) {
    const {child,id,complete}=body;
    const profile=requireChild(snapshot,child);
    const project=text(body.project,50,true), requested=amount(body.requested), note=text(body.note,240);
    const date=new Date(`${complete}T00:00:00Z`);
    if (typeof complete!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(complete) ||
        !Number.isFinite(+date) || date.toISOString().slice(0,10)!==complete ||
        complete>new Date(now+8*3600000).toISOString().slice(0,10)) invalid('请选择今天或更早的完成日期。');
    if (typeof body.save!=='boolean') invalid('请确认是否保存模板。');
    const fields={child,id,profile,project,requested,note,complete,save:body.save};
    const previous=state.records.find(r=>r.id===id);
    if (previous) {
        if (Object.keys(fields).some(k=>fields[k]!==previous[k])) fail(409,'CLAIM_MISMATCH','重复提交的内容不一致。');
        return false;
    }
    const existing=matchingClaims(state.records,fields);
    if (existing.some(r=>!Array.isArray(body.confirmed) || !body.confirmed.includes(r.id))) {
        fail(409,'DUPLICATE_CLAIM','同一天已有同名申领，请核对记录后再提交。');
    }
    if (body.save) upsertTemplate(state,child,project,requested);
    state.records.unshift({...fields,submitted:now,status:'pending',actual:null,processed:null,by:null,operator:null,message:''});
    return true;
}
function processClaim(state,snapshot,body,user,now) {
    const {action,child,id}=body;
    const item=state.records.find(r=>r.id===id && r.child===child);
    if (!item) fail(404,'MISSING_CLAIM','找不到这笔申领，请刷新。');
    const paid=action==='approve', withdraw=action==='withdraw';
    const status=paid?'paid':withdraw?'withdrawn':'denied';
    const actual=paid?amount(body.actual):null;
    const message=withdraw?'':text(body.message,240,!paid);
    if (item.status!=='pending') {
        if (item.status===status && user.id===item.operator && item.actual===actual && item.message===message) return false;
        fail(409,'CLAIM_FINAL','这笔申领已处理或撤回，未重复入账。');
    }
    if (paid) {
        requireChild(snapshot,child,item.profile);
        const ledger=parse(snapshot,'app_wheel_history',{});
        const key=claimKey(item);
        if (!ledger || typeof ledger!=='object' || Array.isArray(ledger) || Object.hasOwn(ledger,key)) {
            fail(409,'CLAIM_LEDGER','账本异常，未发放。请先核对明细。');
        }
        ledger[key]=actual;
        snapshot.app_wheel_history=JSON.stringify(ledger);
    }
    Object.assign(item,{actual,status,processed:now,operator:user.id,by:withdraw?null:user.label,message});
    return true;
}

export async function readClaimAction(request) {
    const body=await readSmallJson(request);
    const {action,child,id}=body;
    if (!['apply','withdraw','approve','deny','template','delete-template'].includes(action) ||
        typeof child!=='string' || !child) invalid('申领操作无效。');
    if (!action.endsWith('template') && (typeof id!=='string' || !/^gc_[a-f0-9-]{32,48}$/.test(id))) invalid('申领编号无效。');
    return {body,parent:action==='approve'||action==='deny'};
}

export function applyClaimAction(snapshot,body,user,now) {
    const {action,child,id}=body;
    const state=readClaims(snapshot[CLAIMS_KEY]);
    let changed=true;
    if (action==='apply') changed=apply(state,snapshot,body,now);
    else if (action.endsWith('template')) {
        requireChild(snapshot,child);
        if (body.serial!==state.serial) fail(409,'TEMPLATE_CHANGED','记录已更新，请刷新后再编辑模板。');
        if (action==='template') upsertTemplate(state,child,text(body.project,50,true),amount(body.amount),id);
        else state.templates=state.templates.filter(t=>t.child!==child || t.id!==id);
    } else changed=processClaim(state,snapshot,body,user,now);
    if (changed) {
        state.serial++;
        snapshot[CLAIMS_KEY]=JSON.stringify(state);
    }
    return {ok:true,feature:CLAIMS_PROTOCOL,serial:state.serial,replayed:!changed};
}

export async function handleClaims(family,request,code) {
    if (family.env.SYNC_MODE!=='active') fail(503,'CLAIMS_PAUSED','申领服务暂不可用，请稍后再试。');
    if (request.method==='GET') return {feature:CLAIMS_PROTOCOL};
    const {body,parent}=await readClaimAction(request);
    await family.access.authorize(request,[parent?'parent':'main']);
    await family.initialize(code);
    return family.ctx.storage.transaction(async tx=>{
        await family.refreshAccessSnapshot(tx);
        const snapshot=await family.exchangeSnapshot(tx);
        const user=await identify(family,tx,request,snapshot,parent);
        const receipt=applyClaimAction(snapshot,body,user,Date.now());
        if (!receipt.replayed) await family.commitExchangeSnapshot(tx,snapshot);
        return receipt;
    });
}
