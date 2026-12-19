import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {claimsWorker,claimFamily} from './fixtures/claimFamily.js';
import {localGateway} from './fixtures/linkedExchange.js';
import {calculateGold} from '../shared/gold-balance.js';

const worker=claimsWorker(false,true);
after(()=>worker.dispose());
const gateway=await localGateway(worker);
const kv=await worker.getKVNamespace('EXCHANGE_KV');
const terms=(extra={})=>({operationId:'exj_'+crypto.randomUUID(),childName:'小宇',goldAmount:500,rate:0.01,...extra});
const ledger=s=>Object.entries(JSON.parse(s.app_wheel_history)).filter(([k])=>k.includes('-EXCHANGE-')).sort();
const balance=s=>calculateGold({},JSON.parse(s.app_wheel_history),'小宇');
async function json(promise,status=200){
    const res=await promise,body=await res.json();
    assert.equal(res.status,status,JSON.stringify(body));
    return body;
}
async function sample(){
    const f=await claimFamily(worker,false);
    const call=(op,device='child',body,id)=>{
        const url=new URL('https://local.invalid/api/'+(op==='limits'?'':'exchange/')+op);
        url.searchParams.set('code',f.code);
        if(id)url.searchParams.set('id',id);
        const d=f.devices[device];
        return gateway(new Request(url,{method:body?'POST':'GET',
            headers:{'X-Device-Role':d?.role||'parent','X-Device-Id':d?.id||'dev-old','Content-Type':'application/json'},
            body:body?JSON.stringify(body):undefined}));
    };
    return {...f,call,read:()=>json(f.send('/','child')),list:async()=> (await json(call('status'))).records,
        apply:(body=terms())=>json(call('apply','child',body)),order:async id=>(await json(call('order','papa',null,id))).record};
}
const ticket=r=>({applyId:r.applyId,verifyCode:r.verifyCode});

test('closed child, two parents and retries: one atomic debit, durable terminal order, safe stale upload',async()=>{
    const f=await sample(),body=terms();
    assert.equal((await json(f.call('limits'))).exchangeJournal,true);
    const a=await f.apply(body),id=a.applyId;
    assert.equal((await f.apply(body)).replayed,true);
    await json(f.call('apply','child',{...body,goldAmount:600}),409);
    const prior=await f.read();
    assert.deepEqual(ledger(prior),[]);
    assert.equal((await f.order(id)).verifyCode,undefined);
    await json(f.call('verify','papa',{...ticket(a),verifyCode:'0000'}),403);
    await json(f.call('verify','old',ticket(a)),403);
    await json(f.call('verify','child',ticket(a)),403);
    const other=await sample();
    await json(other.call('verify','papa',ticket(a)),404);
    // No child client, sync upload or status poll between verification and the reads below.
    const results=await Promise.all(Array.from({length:12},(_,i)=>json(f.call('verify',i%2?'papa':'mama',ticket(a)))));
    assert.equal(results.filter(r=>!r.replayed).length,1);
    assert.equal(results.filter(r=>r.replayed).length,11);
    for(const r of results)assert.equal(r.record.status,'verified');
    assert.equal((await f.order(id)).status,'verified');
    const ts=(await json(f.send('/ts','tablet'))).ts;
    assert.ok(ts>prior._syncTs);
    const expected=[['小宇-EXCHANGE-'+id,-500]],paid=await f.read();
    assert.deepEqual(ledger(paid),expected);
    assert.equal(paid._syncTs,ts);
    assert.equal(balance(paid),2780);
    await json(f.call('cancel','tablet',{applyId:id}),409);
    assert.equal((await f.apply(body)).record.status,'verified');
    await json(f.call('apply','tablet',terms()),409);
    for(const history of [JSON.parse(prior.app_wheel_history),{...JSON.parse(prior.app_wheel_history),
        [expected[0][0]]:9000,'小宇-EXCHANGE-exj_forged':-999}]){
        await json(f.send('/','tablet',{...prior,app_wheel_history:JSON.stringify(history)}));
        assert.deepEqual(ledger(await f.read()),expected);
        assert.equal((await f.order(id)).status,'verified');
        assert.deepEqual(ledger(await json(f.send('/bak','child'))),expected);
    }
    assert.deepEqual(await other.read(),other.data);
});

test('racing applications and verify vs cancel have one winner, including refreshed list and balance',async()=>{
    const f=await sample();
    const requests=await Promise.all(['child','tablet'].map(d=>f.call('apply',d,terms())));
    assert.deepEqual(requests.map(r=>r.status).sort(),[200,409]);
    const [a]=await f.list();
    assert.equal((await f.list()).length,1);
    const results=await Promise.all([f.call('cancel','tablet',{applyId:a.id}),f.call('verify','mama',{applyId:a.id,verifyCode:a.verifyCode})]);
    assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
    const winner=(await results.find(r=>r.ok).json()).record;
    assert.equal((await f.order(a.id)).status,winner.status);
    assert.equal((await f.list())[0].status,winner.status);
    assert.deepEqual(ledger(await f.read()),winner.status==='verified'?[['小宇-EXCHANGE-'+a.id,-500]]:[]);
});

test('limits, recheck available gold, claim approval and exchange coexist across stale writes',async()=>{
    const f=await sample();
    await kv.put('limits:'+f.code,JSON.stringify({minGold:300,maxSingle:4000,maxWeekly:3500,maxCnyPerGold:0.02}));
    for(const bad of [{goldAmount:100},{rate:0.05},{goldAmount:4001},{goldAmount:3600},{childName:'小禾'},{goldAmount:3300}]){
        const r=await f.call('apply','child',terms(bad));
        assert.ok([400,409].includes(r.status));
    }
    const a=await f.apply(terms({goldAmount:3200}));
    const spent={...f.data,app_wheel_history:JSON.stringify({...JSON.parse(f.data.app_wheel_history),'小宇-SHOP-1792000000000':-180})};
    await json(f.send('/','tablet',spent));
    assert.equal((await json(f.call('verify','papa',ticket(a)),409)).code,'INSUFFICIENT_BALANCE');
    assert.equal((await f.order(a.applyId)).status,'pending');
    const item={action:'apply',id:'gc_'+crypto.randomUUID(),child:'小宇',requested:200,note:'',save:false,project:'洗车',complete:'2025-01-03'};
    await json(f.claim('child',item));
    await json(f.claim('mama',{action:'approve',child:item.child,id:item.id,actual:150,message:''}));
    await json(f.call('verify','papa',ticket(a)));
    await json(f.send('/','tablet',spent));
    const s=await f.read();
    assert.equal(balance(s),50);
    assert.deepEqual(ledger(s),[['小宇-EXCHANGE-'+a.applyId,-3200]]);
    assert.equal(JSON.parse(s.app_wheel_history)['小禾-BASE-1792000000000'],200);
});

test('pending legacy orders settle once, expired and historical verified orders never auto-debit',async()=>{
    const f=await sample();
    const legacy=['verified','pending','pending'].map((status,i)=>({id:'ex_'+(Date.now()-i*1000)+'_old',status,
        createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+(i===2?-60000:60000)).toISOString(),
        syncCode:f.code,childName:'小宇',goldAmount:500,rate:0.01,cnyAmount:5,verifyCode:'1234'}));
    await kv.put('exchange_index:'+f.code,JSON.stringify(legacy.map(r=>r.id)));
    for(const r of legacy)await kv.put('exchange:'+r.id,JSON.stringify(r));
    const verify=r=>f.call('verify','papa',{applyId:r.id,verifyCode:r.verifyCode});
    assert.equal((await json(verify(legacy[0]))).replayed,true);
    await json(verify(legacy[2]),409);
    assert.deepEqual(ledger(await f.read()),[]);
    await json(verify(legacy[1]));
    assert.equal((await json(verify(legacy[1]))).replayed,true);
    assert.equal((await f.order(legacy[1].id)).status,'verified');
    assert.deepEqual((await f.list()).map(r=>r.status),['verified','verified','expired']);
    assert.deepEqual(ledger(await f.read()),[['小宇-EXCHANGE-'+legacy[1].id,-500]]);
    assert.equal(JSON.parse(await kv.get('exchange:'+legacy[1].id)).status,'pending');
});

test('restart retains the receipt and protected ledger without any child writes',async()=>{
    const dir=await mkdtemp(join(tmpdir(),'daka-journal-'));
    const paths={kvPersist:join(dir,'kv'),durableObjectsPersist:join(dir,'objects')};
    let instance=claimsWorker(false,true,paths);
    try{
        const f=await claimFamily(instance,false);
        const a=await json(f.send('/exchange/apply','child',terms()));
        await json(f.send('/exchange/verify','papa',ticket(a)));
        await instance.dispose();
        instance=claimsWorker(false,true,paths);
        const home='https://local.invalid';
        const read=await json(instance.dispatchFetch(home+'/?code='+f.code));
        assert.deepEqual(ledger(read),[['小宇-EXCHANGE-'+a.applyId,-500]]);
        const replay=await json(instance.dispatchFetch(home+'/exchange/verify?code='+f.code,{
            method:'POST',headers:{'X-Device-Role':'parent','X-Device-Id':'dev-mama'},body:JSON.stringify(ticket(a))
        }));
        assert.equal(replay.replayed,true);
        assert.equal(replay.record.status,'verified');
        assert.deepEqual(await json(instance.dispatchFetch(home+'/?code='+f.code)),read);
    }finally{
        await instance.dispose();
        await rm(dir,{recursive:true,force:true});
    }
});

test('cancellation is final, permits a different order, and cannot void a later verification',async()=>{
    const f=await sample();
    const first=await f.apply();
    const cancel=()=>f.call('cancel','tablet',{applyId:first.applyId});
    assert.equal((await json(cancel())).record.status,'cancelled');
    await json(f.call('verify','mama',ticket(first)),409);
    assert.deepEqual(ledger(await f.read()),[]);
    const second=await f.apply();
    await json(f.call('verify','mama',ticket(second)));
    assert.equal((await json(cancel())).replayed,true);
    assert.equal((await f.order(first.applyId)).status,'cancelled');
    assert.equal((await f.order(second.applyId)).status,'verified');
    assert.deepEqual(ledger(await f.read()),[['小宇-EXCHANGE-'+second.applyId,-500]]);
});

test('bound parent identity and member identity are checked again even after the QR was opened',async()=>{
    const f=await sample();
    const a=await f.apply();
    assert.equal((await f.order(a.applyId)).status,'pending');
    const revoked=JSON.parse(f.data.app_authorized_parents_v1);
    revoked.revokedDevices['dev-papa']=Date.now();
    const updated={...f.data,app_authorized_parents_v1:JSON.stringify(revoked)};
    await json(f.send('/','child',updated));
    await json(f.call('verify','papa',ticket(a)),403);
    await json(f.call('order','papa',null,a.applyId),403);
    const profiles=JSON.parse(updated.app_profiles_v1);
    profiles[0].id='different-child';
    await json(f.send('/','child',{...updated,app_profiles_v1:JSON.stringify(profiles)}));
    assert.equal((await json(f.call('verify','mama',ticket(a)),409)).code,'CHILD_REQUIRED');
    assert.deepEqual(ledger(await f.read()),[]);
});

test('exchange debits belong to the exact child even when a sibling shares a name prefix',async()=>{
    const history={'小宇-同学-EXCHANGE-exj_1792000000000_sample':-500,'小宇-BASE-1792000000000':700,
        '小宇-同学-EXCHANGE-ex_1792000000000_sample':-200};
    assert.equal(calculateGold({},history,'小宇'),700);
});

test('existing paid claims survive first exchange and a stale upload with no claim state',async()=>{
    const f=await sample();
    const item={action:'apply',child:'小宇',id:'gc_'+crypto.randomUUID(),project:'清理书桌',
        note:'',save:false,complete:'2025-01-03',requested:100};
    await json(f.claim('child',item));
    await json(f.claim('papa',{action:'approve',child:item.child,id:item.id,actual:100,message:''}));
    const a=await f.apply(terms({goldAmount:3300}));
    await json(f.call('verify','mama',ticket(a)));
    await json(f.send('/','tablet',f.data));
    const s=await f.read();
    assert.equal(balance(s),80);
    assert.deepEqual(ledger(s),[['小宇-EXCHANGE-'+a.applyId,-3300]]);
    assert.deepEqual(Object.values(JSON.parse(s.app_wheel_history)).sort((a,b)=>a-b),[-3300,100,200,3280]);
});
