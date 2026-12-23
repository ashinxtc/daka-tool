import {test,expect} from '@playwright/test';
import {claimFamily,claimsWorker} from '../fixtures/claimFamily.js';
import {localGateway} from '../fixtures/linkedExchange.js';

test.setTimeout(90000);

async function setup(browser){
    const worker=claimsWorker(false,true),gateway=await localGateway(worker);
    const f=await claimFamily(worker,false),pages=new Set();
    // A 500-gold purchase unlocks three spending badges and a collection badge. Use a returning
    // child who already earned them, so they do not cover the ledger button.
    const earned=JSON.parse(f.data.app_achievements_v1);
    for(const badge of ['big_spender','high_roller','diamond_hands','bronze_collector'])earned.小宇[badge]=1792000000000;
    f.data.app_achievements_v1=JSON.stringify(earned);
    await (await worker.getKVNamespace('DAKA_SYNC')).put('sync:'+f.code,JSON.stringify(f.data));
    const calls=[],errors=[];
    const snapshot=async()=>(await f.send('/','child')).json();
    const records=async()=>(await (await f.send('/exchange/status','child')).json()).records;
    async function open(device,path='/',control={}){
        const p=await browser.newPage({serviceWorkers:'block',timezoneId:'Asia/Shanghai',locale:'zh-CN'});
        pages.add(p);
        p.setDefaultTimeout(12000);
        p.on('pageerror',e=>errors.push(e.message));
        await p.route('**/*',async route=>{
            const request=route.request(),url=new URL(request.url()),body=request.postData()??undefined;
            const options={method:request.method(),headers:request.headers(),body};
            const local=url.hostname==='127.0.0.1';
            let response;
            if(local&&(url.pathname.startsWith('/api/exchange/')||url.pathname==='/api/limits')){
                if(control.listOnly&&url.pathname.endsWith('/order'))return route.fulfill({status:404,body:'Not Found'});
                if(control.unavailable)return route.fulfill({status:503,json:{error:'服务暂不可用'}});
                if(control.beforeVerify&&url.pathname.endsWith('/verify'))await control.beforeVerify();
                response=await gateway(new Request(url,options));
                calls.push({device,path:url.pathname,status:response.status});
                if(control.drop&&url.pathname.endsWith('/'+control.drop)){
                    control.drop=null;
                    await response.text();
                    return route.abort();
                }
            }else if(local){
                if(url.pathname.startsWith('/api/'))return route.fulfill({json:{ok:false}});
                return route.continue();
            }else if(url.hostname==='sync.daka-tool.top'&&url.searchParams.get('code')===f.code){
                if (control.beforeRead && url.pathname==='/' && request.method()==='GET') await control.beforeRead();
                response=await worker.dispatchFetch(url.href,options);
            }else return route.abort();
            return route.fulfill({status:response.status,body:await response.text(),headers:Object.fromEntries(response.headers)});
        });
        await p.addInitScript(({code,device,data})=>{
            if(localStorage.getItem('seeded'))return;
            localStorage.setItem('seeded','1');
            if(device.role==='parent'){
                localStorage.setItem('parent_device_id',device.id);
            }else{
                for(const [key,value] of Object.entries(data))localStorage.setItem(key,value);
                localStorage.setItem('app_sync_code',JSON.stringify(code));
                localStorage.setItem('device_graphics_quality_v1','economy');
            }
        },{code:f.code,device:f.devices[device],data:f.data});
        await p.goto(path);
        return p;
    }
    return {open,snapshot,records,calls,errors,link:id=>`/exchange-verify.html?family=${f.code}&id=${id}&gold=1&child=fake&cny=9900`,
        async seedLegacy(){
            const kv=await worker.getKVNamespace('EXCHANGE_KV'),now=Date.now();
            const record={id:'ex_'+now+'_old',syncCode:f.code,childName:'小宇',goldAmount:500,cnyAmount:5,rate:0.01,
                status:'pending',verifyCode:'4567',createdAt:new Date(now).toISOString(),expiresAt:new Date(now+3600000).toISOString()};
            await kv.put('exchange_index:'+f.code,JSON.stringify([record.id]));
            await kv.put('exchange:'+record.id,JSON.stringify(record));
            return record;
        },
        async dispose(){
            await Promise.all([...pages].filter(p=>!p.isClosed()).map(p=>p.close()));
            await worker.dispose();
        }};
}
const qr=p=>p.getByAltText('核销二维码',{exact:true});
const wallet=p=>p.locator('button[title="兑换零花钱"]:visible').first().click();
const ledger=s=>Object.entries(JSON.parse(s.app_wheel_history)).filter(([key])=>key.includes('-EXCHANGE-'));
const clientLedger=p=>p.evaluate(()=>Object.entries(JSON.parse(window.storage?.getItem('app_wheel_history')||'{}')).filter(([k])=>k.includes('-EXCHANGE-')));
async function submit(p){
    await wallet(p);
    await p.getByRole('button',{name:/按金元宝数量/}).click();
    await p.getByPlaceholder('500',{exact:true}).fill('500');
    await p.getByRole('button',{name:/申请兑换.*500.*元宝/}).click();
}
test('linked checkout: child closed, simultaneous parents, response loss, reload and stale tablet ledger',async({browser})=>{
    const s=await setup(browser);
    try{
        const child=await s.open('child','/',{drop:'apply'});
        await submit(child);
        await expect.poll(async()=> (await s.records()).length).toBe(1);
        const [order]=await s.records();
        expect(order).toMatchObject({childName:'小宇',goldAmount:500,status:'pending'});
        await expect(qr(child)).toBeVisible({timeout:12000});
        await expect(child.getByText(order.verifyCode,{exact:true}).first()).toBeVisible();
        expect(ledger(await s.snapshot())).toEqual([]);
        await child.close();
        const waiters=[];
        const beforeVerify=()=>new Promise(resolve=>{
            waiters.push(resolve);
            if(waiters.length===2)waiters.forEach(release=>release());
        });
        const parents=await Promise.all([s.open('papa',s.link(order.id),{drop:'verify',beforeVerify}),
            s.open('mama',s.link(order.id),{beforeVerify})]);
        await Promise.all(parents.map(async p=>{
            await expect(p.locator('#childName')).toHaveText('小宇');
            await expect(p.locator('#goldAmount')).toHaveText('500 金元宝');
            p.on('dialog',d=>d.accept(order.verifyCode));
            await p.locator('#confirmBtn').click();
            await expect(p.getByRole('status')).toContainText('核销成功');
            await p.reload();
            await expect(p.locator('#confirmBtn')).toHaveText('订单状态：已核销');
            await expect(p.locator('#confirmBtn')).toBeDisabled();
        }));
        expect(s.calls.filter(c=>c.path.endsWith('/verify')).map(c=>c.status)).toEqual([200,200]);
        const expected=[['小宇-EXCHANGE-'+order.id,-500]];
        expect(ledger(await s.snapshot())).toEqual(expected);
        expect((await s.records()).map(r=>r.status)).toEqual(['verified']);
        const tablet=await s.open('tablet');
        await expect.poll(()=>clientLedger(tablet),{timeout:16000}).toEqual(expected);
        const balance=tablet.locator('span.text-yellow-100:visible').filter({hasText:/^2780$/}).first();
        await expect(balance).toBeVisible();
        await balance.click();
        await expect(tablet.getByRole('heading',{name:/金元宝明细/})).toBeVisible();
        await expect(tablet.getByText('兑换零花钱',{exact:true})).toHaveCount(1);
        await tablet.reload();
        await wallet(tablet);
        await expect(tablet.getByText('✅ 已核销',{exact:true})).toBeVisible();
        await expect(qr(tablet)).toHaveCount(0);
        expect(await clientLedger(tablet)).toEqual(expected);
        expect(s.errors).toEqual([]);
    }finally{await s.dispose();}
});

test('a verification refresh during an in-flight upload is not lost',async({browser})=>{
    const s=await setup(browser);
    let release;
    try{
        const control={}, child=await s.open('child','/',control);
        await submit(child);
        await expect(qr(child)).toBeVisible();
        const [order]=await s.records();
        const parent=await s.open('papa',s.link(order.id));
        await expect(parent.locator('#confirmBtn')).toBeEnabled();
        await child.waitForFunction(()=>window.storage.getItem('_sync_has_pulled_v1')==='1');
        // Pause the upload's protocol probe, then settle while its lock is held.
        const gate=new Promise(resolve=>{ release=resolve; });
        let held=false;
        control.beforeRead=()=>{
            control.beforeRead=null;
            held=true;
            return gate;
        };
        await expect.poll(async()=>{
            if(!held)await child.evaluate(()=>window.triggerSyncUpload(true));
            return held;
        }).toBe(true);
        parent.once('dialog',d=>d.accept(order.verifyCode));
        await parent.locator('#confirmBtn').click();
        await expect(parent.getByRole('status')).toContainText('核销成功');
        await expect(qr(child)).toHaveCount(0,{timeout:12000});
        release();
        const expected=[['小宇-EXCHANGE-'+order.id,-500]];
        await expect.poll(()=>clientLedger(child),{timeout:15000}).toEqual(expected);
        expect(ledger(await s.snapshot())).toEqual(expected);
        expect(s.errors).toEqual([]);
    }finally{release?.(); await s.dispose();}
});

test('linked checkout: unavailable order is never fabricated, live QR disappears and debit syncs once',async({browser})=>{
    const s=await setup(browser);
    try{
        const child=await s.open('child');
        await submit(child);
        await expect(qr(child)).toBeVisible();
        const [order]=await s.records();
        const control={unavailable:true},parent=await s.open('papa',s.link(order.id),control);
        await expect(parent.locator('#confirmBtn')).toHaveText('订单状态未确认');
        await expect(parent.locator('#confirmBtn')).toBeDisabled();
        await expect(parent.locator('#childName')).toHaveText('—');
        expect(ledger(await s.snapshot())).toEqual([]);
        control.unavailable=false;
        await parent.reload();
        parent.once('dialog',d=>d.accept(order.verifyCode));
        await parent.locator('#confirmBtn').click();
        await expect(parent.getByRole('status')).toContainText('核销成功');
        await expect(qr(child)).toHaveCount(0,{timeout:12000});
        await expect.poll(()=>clientLedger(child),{timeout:15000}).toEqual([['小宇-EXCHANGE-'+order.id,-500]]);
        await expect(child.getByText('✅ 已核销',{exact:true})).toBeVisible();
        expect(s.errors).toEqual([]);
    }finally{await s.dispose();}
});

test('old QR uses only real order data, including a gateway with list lookup only',async({browser})=>{
    const s=await setup(browser);
    try{
        const old=await s.seedLegacy();
        const p=await s.open('papa',s.link(old.id),{listOnly:true});
        await expect(p.locator('#cnyAmount')).toHaveText('5 元');
        p.once('dialog',d=>d.accept(old.verifyCode));
        await p.locator('#confirmBtn').click();
        await expect(p.getByRole('status')).toContainText('核销成功');
        await p.reload();
        await expect(p.locator('#confirmBtn')).toHaveText('订单状态：已核销');
        await expect(p.locator('#confirmBtn')).toBeDisabled();
        const idOnly=await s.open('mama','/exchange-verify.html?id='+old.id+'&gold=10000');
        await expect(idOnly.locator('#confirmBtn')).toHaveText('订单状态：已核销');
        await expect(idOnly.locator('#goldAmount')).toHaveText('500 金元宝');
        await p.goto(s.link('ex_missing'));
        await expect(p.locator('#confirmBtn')).toHaveText('订单状态未确认');
        await expect(p.locator('#confirmBtn')).toBeDisabled();
        expect(ledger(await s.snapshot())).toEqual([['小宇-EXCHANGE-'+old.id,-500]]);
        expect(s.errors).toEqual([]);
    }finally{await s.dispose();}
});
