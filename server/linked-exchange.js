import {AccessError,readSmallJson} from './family-access.js';
import {identifyLinked} from './family-claims.js';
import {calculateGold} from '../shared/gold-balance.js';

const fail=(status,code,message)=>{throw new AccessError(status,code,message);};
const read=(snapshot,key,fallback)=>JSON.parse(snapshot[key]||JSON.stringify(fallback));
const day=t=>new Date(t+8*3600000).toISOString().slice(0,10);
const week=t=>{
    const d=new Date(t+8*3600000);
    d.setUTCDate(d.getUTCDate()-((d.getUTCDay()||7)-1));
    return d.toISOString().slice(0,10);
};
const keyOf=r=>`${r.childName}-EXCHANGE-${r.id}`;
const newestFirst=(a,b)=>b.createdAt.localeCompare(a.createdAt);
const current=(r,now)=>r.status==='pending'&&!(Date.parse(r.expiresAt)>now)?{...r,status:'expired'}:r;
const publicOrder=(r,parent)=>{
    const {syncCode,deviceId,processedBy,profileId,verifyCode,...fields}=r;
    return parent||r.status!=='pending'?fields:{...fields,verifyCode};
};

// A verified journal row IS the debit. Never sum or re-apply an incoming
// client copy. Old, already verified KV tickets are not retroactively billed.
export function projectExchanges(history,orders) {
    for(const key of Object.keys(history))if(key.includes('-EXCHANGE-exj_'))delete history[key];
    for(const order of orders){
        if(order.status==='removed')continue;
        const key=keyOf(order);
        if(order.status==='verified')history[key]=-order.goldAmount;
        else delete history[key];
    }
}

export function removeMembers(orders,removed) {
    // Retain a tombstone for legacy IDs so an old KV ticket cannot resurface.
    return orders.map(r=>removed.has(r.childName)?{id:r.id,status:'removed'}:r);
}

export async function readExchangeAction(request,url,base,kv) {
    const op=url.pathname.slice('/exchange/'.length);
    const body=request.method==='POST'?await readSmallJson(request):{};
    const code=url.searchParams.get('code');
    if(body.syncCode!==undefined && body.syncCode!==code)fail(400,'FAMILY_MISMATCH','家庭信息不一致。');
    const parent=request.headers.get('X-Device-Role')==='parent';
    const user=identifyLinked(request,base,parent);
    if(op==='apply'&&parent)fail(403,'MAIN_REQUIRED','请在孩子端申请兑换。');
    if(op==='verify'&&!parent)fail(403,'PARENT_REQUIRED','请使用已绑定的家长设备核销。');
    const id=op==='order'?url.searchParams.get('id'):body.applyId;
    const bulk=op==='apply'||op==='status';
    if(!bulk&&(!id||typeof id!=='string'||id.length>128))fail(400,'ORDER_REQUIRED','缺少订单信息。');
    if(!kv)fail(503,'EXCHANGE_UNAVAILABLE','兑换服务配置未就绪。');
    // Read-only bridge. Journal rows always win over old pending KV records.
    const ids=bulk?await kv.get('exchange_index:'+code,'json')||[]:id.startsWith('exj_')?[]:[id];
    const legacy=[],unique=[...new Set(ids)];
    for(let start=0;start<unique.length;start+=6){
        const batch=unique.slice(start,start+6);
        const rows=await Promise.all(batch.map(oldId=>kv.get('exchange:'+oldId,'json')));
        rows.forEach((r,index)=>{
            if(r?.syncCode===code&&r.id===batch[index]&&!r.id.startsWith('exj_'))legacy.push(r);
        });
    }
    const limits=op==='apply'?await kv.get('limits:'+code,'json'):null;
    return {op,body,id,parent,user,legacy,limits:{minGold:500,maxSingle:0,maxWeekly:0,maxCnyPerGold:0,...limits}};
}

function checkBalance(snapshot,child,gold){
    const balance=calculateGold(read(snapshot,'app_checkins_v2',{}),read(snapshot,'app_wheel_history',{}),
        child,read(snapshot,'app_active_buffs_v1',{}),read(snapshot,'app_tasks_v2',{}));
    if(!Number.isSafeInteger(gold)||gold<=0||!Number.isFinite(balance)||balance<gold)
        fail(409,'INSUFFICIENT_BALANCE','云端余额不足，请先同步。尚未扣款。');
}

export function processExchange(snapshot,orders,action,now){
    const {op,body,id,parent,user,legacy,limits}=action;
    const rows=new Map(legacy.map(r=>[r.id,r]));
    for(const r of orders)rows.set(r.id,r);
    const records=[...rows.values()].filter(r=>r.status!=='removed').map(r=>current(r,now));
    const view=r=>publicOrder(r,parent);
    if(op==='status')return {ok:true,records:records.sort(newestFirst).map(view)};
    const profileFor=name=>read(snapshot,'app_profiles_v1',[]).find(p=>p.name===name);
    if(op==='apply'){
        const {childName,goldAmount,rate,operationId}=body;
        if(typeof operationId!=='string'||!/^exj_[a-f0-9-]{36}$/.test(operationId))
            fail(400,'OPERATION_REQUIRED','请刷新钱庄后重新申请。');
        const receipt=r=>({ok:true,applyId:r.id,verifyCode:view(r).verifyCode,cnyAmount:r.cnyAmount,record:view(r)});
        const old=records.find(r=>r.operationId===operationId);
        if(old){
            if(old.deviceId!==user.id||old.childName!==childName||old.goldAmount!==goldAmount||old.rate!==rate)
                fail(409,'IDEMPOTENCY_MISMATCH','申请标识已用于其他操作，请刷新。');
            return {...receipt(old),replayed:true};
        }
        const profile=profileFor(childName);
        if(!profile)fail(409,'CHILD_REQUIRED','孩子资料已改变，请先同步。');
        const cents=Math.round(goldAmount*rate*100);
        if(!Number.isSafeInteger(goldAmount)||goldAmount<limits.minGold||!Number.isSafeInteger(cents)||cents<=0||
            !Number.isFinite(rate)||rate<=0||rate>1000||(limits.maxCnyPerGold>0&&rate>limits.maxCnyPerGold)||
            (limits.maxSingle>0&&goldAmount>limits.maxSingle))fail(400,'LIMIT','兑换数量或汇率不符合家长设置。');
        const mine=records.filter(r=>r.childName===childName&&['pending','verified'].includes(r.status));
        if(mine.some(r=>r.status==='pending'))fail(409,'PENDING_ORDER','已有未核销的兑换申请，请先查看原订单。');
        if(mine.some(r=>day(Date.parse(r.createdAt))===day(now)))fail(409,'DAILY_LIMIT','每日限兑 1 次，今天已兑换。');
        const used=mine.filter(r=>day(Date.parse(r.createdAt))>=week(now)).reduce((s,r)=>s+r.goldAmount,0);
        if(limits.maxWeekly>0&&used+goldAmount>limits.maxWeekly)fail(409,'WEEKLY_LIMIT','已超出每周兑换上限。');
        checkBalance(snapshot,childName,goldAmount);
        const record={
            id:`exj_${now}_${crypto.randomUUID()}`,operationId,deviceId:user.id,profileId:profile.id??null,
            childName,goldAmount,rate,cnyAmount:cents/100,status:'pending',
            verifyCode:String(1000+crypto.getRandomValues(new Uint32Array(1))[0]%9000),
            createdAt:new Date(now).toISOString(),expiresAt:new Date(now+48*3600000).toISOString()
        };
        orders.push(record);
        return receipt(record);
    }
    const record=records.find(r=>r.id===id);
    if(!record)fail(404,'NOT_FOUND','找不到此家庭的订单，请刷新。');
    if(op==='order')return {ok:true,exchangeJournal:true,record:view(record)};
    const verify=op==='verify',target=verify?'verified':'cancelled';
    if(verify&&(!record.verifyCode||body.verifyCode!==record.verifyCode))fail(403,'VERIFY_CODE','核销码不正确。');
    if(record.status===target)return {ok:true,record:view(record),replayed:true};
    if(record.status!=='pending')fail(409,'ORDER_FINAL','订单已处理或过期，请刷新状态。');
    if(verify){
        const profile=profileFor(record.childName);
        if(!profile||(record.profileId!=null&&profile.id!==record.profileId))fail(409,'CHILD_REQUIRED','孩子资料已改变，不能核销。');
        if(keyOf(record) in read(snapshot,'app_wheel_history',{}))fail(409,'LEDGER_CONFLICT','已有同号账目，请核对。');
        checkBalance(snapshot,record.childName,record.goldAmount);
    }
    const {syncCode,...fields}=record;
    const updated={...fields,status:target,processedBy:user.id,[verify?'verifiedAt':'cancelledAt']:new Date(now).toISOString()};
    const index=orders.findIndex(r=>r.id===id);
    if(index<0)orders.push(updated);
    else orders[index]=updated;
    return {ok:true,record:view(updated)};
}
