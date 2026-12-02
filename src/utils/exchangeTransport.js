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
        return { mode: 'legacy', limits };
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
export function pendingExchange(code,child,terms,store=localStorage){
    const key=`daka_exchange_intent_v1:${code}:${child}`,raw=store.getItem(key);
    if(raw)return JSON.parse(raw);
    const intent={...terms,operationId:`exs_${crypto.randomUUID()}`};store.setItem(key,JSON.stringify(intent));return intent;
}
export function clearExchangeIntent(code,child,store=localStorage){store.removeItem(`daka_exchange_intent_v1:${code}:${child}`);}
export function confirmExchangeIntent(code,child,records,store=localStorage){
    const raw=store.getItem(`daka_exchange_intent_v1:${code}:${child}`);if(!raw)return;
    const pending=JSON.parse(raw);if(records.some(r=>r.id===pending.operationId))clearExchangeIntent(code,child,store);
}
