import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {claimsWorker,claimFamily} from './fixtures/claimFamily.js';
import {CLAIMS_KEY,claimKey,isClaimKey,readClaims} from '../shared/gold-claims.js';
import {calculateGold} from '../shared/gold-balance.js';
import {mergeSyncSnapshots} from '../src/utils/syncMerge.js';

const worker=claimsWorker();
after(()=>worker.dispose());
async function json(request,status=200) {
    const response=await request;
    const result=await response.json();
    assert.equal(response.status,status,JSON.stringify(result));
    return result;
}
const application=(extra={})=>({action:'apply',child:'小宇',id:'gc_'+crypto.randomUUID(),project:'洗车',
    note:'擦了后排座椅',complete:'2025-01-03',requested:100,save:true,...extra});
const approve=(item,actual=150)=>({action:'approve',child:item.child,id:item.id,actual,message:'辛苦了'});
const read=f=>json(f.send('/','tablet'));
const credits=snapshot=>Object.entries(JSON.parse(snapshot.app_wheel_history)).filter(([key])=>isClaimKey(key));

test('production KV protocol: isolated journal survives concurrent reviews, stale uploads and normal backups',async()=>{
    const mf=claimsWorker(false,true);
    try {
        const f=await claimFamily(mf,false),item=application();
        const kv=await mf.getKVNamespace('DAKA_SYNC');
        const original=await kv.get('sync:'+f.code);
        assert.deepEqual(await read(f),f.data);
        assert.equal((await json(f.send('/ts','child'))).ts,0);
        await json(f.send('/claims','child'));
        await json(f.claim('child',item));
        const pending=await read(f);
        assert.ok(pending._syncTs>0);
        assert.deepEqual(credits(pending),[]);
        await json(f.claim('child',approve(item)),403);
        await json(f.send('/claims','papa',approve(item),{'X-Device-Id':'dev-old'}),403);
        const [a,b]=await Promise.all([f.claim('papa',approve(item)),f.claim('mama',approve(item,80))]);
        assert.deepEqual([a.status,b.status].sort(),[200,409]);
        const [who,value]=a.ok?['papa',150]:['mama',80];
        assert.equal((await json(f.claim(who,approve(item,value)))).replayed,true);
        const paid=await read(f);
        assert.deepEqual(credits(paid),[[claimKey(item),value]]);
        assert.equal((await json(f.send('/ts','child'))).ts,paid._syncTs);
        assert.ok(paid._syncTs>pending._syncTs);
        assert.equal(await kv.get('sync:'+f.code),original);
        await json(f.send('/','child',{app_profiles_v1:'[]'}),409);
        await json(f.send('/','child',{...pending,app_wheel_history:JSON.stringify({[claimKey(item)]:99999})}));
        const latest=await read(f);
        assert.deepEqual(credits(latest),credits(paid));
        assert.equal(latest[CLAIMS_KEY],paid[CLAIMS_KEY]);
        assert.deepEqual(await json(f.send('/bak','child')),paid);
        assert.ok(latest._syncTs>paid._syncTs);
        const other=await claimFamily(mf,false);
        assert.deepEqual(await read(other),other.data);
        await json(f.send('/','child',{...f.data,app_profiles_v1:'[{"name":"小禾"}]',app_deleted_profiles_v1:JSON.stringify({小宇:Date.now()})}));
        const cleared=await read(f);
        assert.deepEqual(credits(cleared),[]);
        assert.deepEqual(readClaims(cleared[CLAIMS_KEY]).records,[]);
    } finally {await mf.dispose();}
});

test('template editing is versioned, isolated by child and cannot rewrite historical amounts',async()=>{
    const f=await claimFamily(worker),item=application();
    await json(f.claim('child',item));
    const state=readClaims((await read(f))[CLAIMS_KEY]);
    const update={action:'template',child:'小宇',id:state.templates[0].id,project:'洗车',amount:90,serial:state.serial};
    await json(f.claim('tablet',{...update,child:'小禾'}),409);
    await json(f.claim('tablet',update));
    await json(f.claim('child',update),409);
    await json(f.claim('papa',approve(item)));
    const current=readClaims((await read(f))[CLAIMS_KEY]);
    assert.deepEqual([current.templates[0].amount,current.records[0].requested,current.records[0].actual],[90,100,150]);
    await json(f.claim('tablet',{...update,action:'delete-template',serial:current.serial}));
    const final=await read(f);
    assert.deepEqual(readClaims(final[CLAIMS_KEY]).templates,[]);
    assert.deepEqual(credits(final),[[claimKey(item),150]]);
});

test('explicit member removal only clears the removed member’s claims and credits',async()=>{
    const f=await claimFamily(worker);
    const a=application(), b=application({child:'小禾'});
    for(const item of [a,b]){
        await json(f.claim('child',item));
        await json(f.claim('mama',approve(item)));
    }
    const res=await f.send('/','child'), original=await res.json();
    const body={...original,app_profiles_v1:JSON.stringify(JSON.parse(original.app_profiles_v1).slice(1)),
        app_deleted_profiles_v1:JSON.stringify({小宇:Date.now()})};
    await json(f.send('/','child',body,{'If-Match':res.headers.get('etag'),'Idempotency-Key':crypto.randomUUID()}));
    const latest=await read(f), state=readClaims(latest[CLAIMS_KEY]);
    assert.deepEqual(credits(latest),[[claimKey(b),150]]);
    assert.deepEqual(state.templates.map(t=>t.child),['小禾']);
    assert.deepEqual(state.records.map(t=>t.id),[b.id]);
});

test('concurrent parents settle once with server identity, retry is idempotent and stale uploads cannot reverse it',async()=>{
    const f=await claimFamily(worker), item=application();
    const old=await read(f);
    await json(f.claim('child',item));
    const pending=await read(f);
    assert.deepEqual(credits(pending),[]);
    const [dad,mom]=await Promise.all([f.claim('papa',approve(item)),f.claim('mama',approve(item,80))]);
    assert.deepEqual([dad.status,mom.status].sort(),[200,409]);
    const [winner,by,gold]=dad.ok?['papa','爸爸',150]:['mama','妈妈',80];
    assert.equal((await json(f.claim(winner,approve(item,gold)))).replayed,true);
    assert.equal((await json(f.claim('child',item))).replayed,true);
    await json(f.claim('child',{...item,requested:123}),409);
    const res=await f.send('/','child'), current=await res.json();
    const state=readClaims(current[CLAIMS_KEY]);
    assert.equal(state.serial,2);
    assert.equal(state.records.length,1);
    assert.deepEqual([state.records[0].by,state.records[0].actual,state.records[0].requested,state.templates[0].amount],[by,gold,100,100]);
    assert.deepEqual(credits(current),[[claimKey(item),gold]]);
    assert.equal(calculateGold({},JSON.parse(current.app_wheel_history),'小宇'),3280+gold);
    assert.equal(calculateGold({},JSON.parse(current.app_wheel_history),'小禾'),200);
    const local={...pending,app_wheel_history:JSON.stringify({...JSON.parse(pending.app_wheel_history),'小宇-TASK-test':5})};
    const merged=mergeSyncSnapshots(old,local,current);
    assert.deepEqual(merged.conflicts,[]);
    assert.deepEqual(credits(merged.data),credits(current));
    assert.deepEqual(readClaims(merged.data[CLAIMS_KEY]),state);
    assert.equal(JSON.parse(merged.data.app_wheel_history)['小宇-TASK-test'],5);
    const upload=(data,rev=res.headers.get('X-Sync-Revision'))=>f.send('/','child',data,{'If-Match':'"'+rev+'"','Idempotency-Key':crypto.randomUUID()});
    await json(upload(pending,1),409);
    await json(upload({...current,[CLAIMS_KEY]:pending[CLAIMS_KEY]}),409);
    await json(upload({...current,app_wheel_history:old.app_wheel_history}),409);
    await json(upload(merged.data));
    assert.deepEqual(credits(await read(f)),credits(current));
});

test('invalid values, same-day resubmission, wrong role, other family and revoked parent are rejected',async()=>{
    const f=await claimFamily(worker),other=await claimFamily(worker),item=application();
    await json(f.claim('child',application({requested:0})),400);
    await json(f.claim('child',application({complete:'2025-02-30'})),400);
    await json(f.claim('child',application({child:'陌生人'})),409);
    await json(f.claim('papa',item),403);
    await json(f.claim('child',item));
    await json(f.claim('tablet',application()),409);
    await json(f.claim('child',approve(item)),403);
    await json(f.claim('mama',approve(item,0.5)),400);
    await json(f.claim('mama',approve(item,50001)),400);
    await json(f.send('/claims','papa',approve(item),{Authorization:'Bearer '+other.devices.papa.token}),401);
    await json(f.send('/auth/revoke','owner',{id:f.devices.papa.id}));
    await json(f.claim('papa',approve(item)),401);
    await json(f.claim('mama',{action:'deny',child:item.child,id:item.id,message:'请核对数量'}));
    await json(f.claim('mama',approve(item)),409);
    const retry=application();
    await json(f.claim('tablet',retry));
    await json(f.claim('child',{action:'withdraw',child:item.child,id:retry.id}));
    await json(f.claim('mama',approve(retry)),409);
    const snapshot=await read(f);
    assert.deepEqual(credits(snapshot),[]);
    assert.deepEqual(readClaims(snapshot[CLAIMS_KEY]).records.map(r=>r.status),['withdrawn','denied']);
    assert.equal((await read(other))[CLAIMS_KEY],undefined);
});

test('legacy bindings require a current registered parent and share the same settlement rules',async()=>{
    const legacy=claimsWorker(false);
    try{
        const f=await claimFamily(legacy,false),item=application();
        await json(f.claim('child',item));
        await json(f.claim('child',approve(item)),403);
        for(const id of ['dev-unknown','dev-old'])await json(f.send('/claims','papa',approve(item),{'X-Device-Id':id}),403);
        await json(f.send('/claims','papa',approve(item),{'X-Device-Id':'dev-alt'}));
        await json(f.claim('mama',approve(item)),409);
        const snapshot=await read(f);
        assert.deepEqual(credits(snapshot),[[claimKey(item),150]]);
        assert.equal(JSON.parse(snapshot[CLAIMS_KEY]).records[0].by,'爸爸');
    }finally{await legacy.dispose();}
});
