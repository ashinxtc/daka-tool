import {deviceAccess,ACCESS_ENDPOINT} from './deviceAccess.js';
import {EXCHANGE_WORKER_URL} from '../constants/api.js';

// The exchange gateway marks secured families even when this unauthenticated
// capability read returns 401. Legacy "protected" only refers to a settings PIN.
export async function readExchangeRoute(code, signal) {
    const response = await fetch(`${EXCHANGE_WORKER_URL}/api/limits?code=${encodeURIComponent(code)}`, {
        cache: 'no-store', signal,
    });
    if (response.headers.get('X-Family-Auth') === 'required') return { mode: 'secure' };
    const data = await response.json();
    const limits = data?.limits;
    if (response.ok && data?.ok === true && typeof data.protected === 'boolean'
        && Number.isSafeInteger(limits?.minGold) && limits.minGold > 0
        && Number.isFinite(limits.maxCnyPerGold) && limits.maxCnyPerGold >= 0) {
        return { mode: data.exchangeJournal===true?'journal':'legacy', limits };
    }
    throw new Error(data?.error || '兑换服务未确认家庭兑换方式。');
}
export async function exchangeRequest(code,operation,{role='main',body,id,signal}={}){
    const controller=signal?null:new AbortController(),timer=controller?setTimeout(()=>controller.abort(),15000):null;
    try{
    const url=new URL(`${ACCESS_ENDPOINT}/exchange/${operation}`);url.searchParams.set('code',code);if(id)url.searchParams.set('id',id);
    const response=await deviceAccess.syncFetch(url.href,{method:body?'POST':'GET',cache:'no-store',signal:signal||controller.signal,
        headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})},role);
    const data=await response.json();if(!response.ok)throw Object.assign(new Error(data.error||'兑换尚未确认，请重试。'),{code:data.code});return data;
    }finally{if(timer)clearTimeout(timer);}
}
// Send linked-family requests through the same gateway as the limits lookup.
export async function linkedRequest(code,operation,{role='main',body,id,signal}={}){
    const url=new URL(`${EXCHANGE_WORKER_URL}/api/exchange/${operation}`,location.origin);
    if(code)url.searchParams.set('code',code);
    if(id)url.searchParams.set('id',id);
    const deviceId=(role==='parent'&&localStorage.getItem('parent_device_id'))||deviceAccess.credential(code,role).id;
    const result=await fetch(url,{cache:'no-store',method:body?'POST':'GET',
        signal:signal||AbortSignal.timeout(12000),
        headers:{'Content-Type':'application/json','X-Device-Role':role,'X-Device-Id':deviceId},
        body:body?JSON.stringify(body):undefined});
    const data=await result.json().catch(()=>({error:'订单状态尚未确认。'}));
    if(!result.ok||data.error)throw Object.assign(new Error(data.error||'订单状态尚未确认。'),{status:result.status,code:data.code});
    return data;
}
export function pendingExchange(code,child,terms,store=localStorage,prefix='exs_'){
    const key=`daka_exchange_intent_v1:${code}:${child}`,raw=store.getItem(key);
    if(raw){
        const old=JSON.parse(raw);
        if(old.operationId?.startsWith(prefix)&&(prefix==='exs_'||
            (old.goldAmount===terms.goldAmount&&old.rate===terms.rate)))return old;
    }
    const intent={...terms,operationId:prefix+crypto.randomUUID()};store.setItem(key,JSON.stringify(intent));return intent;
}
export function clearExchangeIntent(code,child,store=localStorage){store.removeItem(`daka_exchange_intent_v1:${code}:${child}`);}
export function confirmExchangeIntent(code,child,records,store=localStorage){
    const raw=store.getItem(`daka_exchange_intent_v1:${code}:${child}`);if(!raw)return;
    const pending=JSON.parse(raw);if(records.some(r=>r.id===pending.operationId||r.operationId===pending.operationId))clearExchangeIntent(code,child,store);
}
