import {test,expect} from '@playwright/test';
import {Miniflare} from 'miniflare';
import {mintActivation,randomToken} from '../../server/family-access.js';
import exchangeWorker from '../../exchange-worker.js';
let mf,kv;const secret='browser-exchange-secret-test-only-isolated';
test.setTimeout(90000);
test.beforeAll(async()=>{mf=new Miniflare({modules:true,modulesRules:[{type:'ESModule',include:['**/*.js']}],scriptPath:'cloudflare-worker.js',compatibilityDate:'2026-07-30',durableObjects:{SYNC_FAMILIES:{className:'SyncFamily',useSQLite:true}},kvNamespaces:['DAKA_SYNC'],serviceBindings:{EXCHANGE_MARKET_SERVICE:async()=>Response.json({ok:true,rate:{rates:{USD:0.15}}})},bindings:{SYNC_MODE:'active',AUTH_MODE:'enforced',EXCHANGE_MODE:'preview',AUTH_BOOTSTRAP_SECRET:secret}});kv=await mf.getKVNamespace('DAKA_SYNC');});
test.afterAll(async()=>{await mf?.dispose();});
async function api(f,path,role='main',body){const r=await mf.dispatchFetch(`https://sync.daka-tool.top${path}${path.includes('?')?'&':'?'}code=${f.code}`,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${f[role]?.token||f[role]}`},...(body?{body:JSON.stringify(body)}:{})});expect(r.status,await r.clone().text()).toBe(200);return r.json();}
async function family(legacy=false){
    const f={code:`ex-browser-${crypto.randomUUID().slice(0,8)}`,owner:randomToken()};
    f.data=Object.fromEntries(Object.entries({app_profiles_v1:[{id:'c1',name:'孩子',theme:'rose'}],app_tasks_v2:{孩子:[{id:'math',name:'数学',frequencyType:'daily_must',reward:1}]},app_checkins_v2:{},app_wheel_history:{'孩子-BASE-1792000000000':1500},app_achievements_v1:{孩子:{first_pot:1792000000000,tycoon:1792000000000}},app_parent_actions_v1:[],app_evil_auto_trigger:false,app_gamification_config_v1:{redemptionEnabled:true,firstBloodEnabled:false},app_notified_levels:{孩子:100},app_weekend_settings:{enabled:false},app_user_city_v1:'厦门'}).map(([k,v])=>[k,JSON.stringify(v)]));
    if(legacy){
        f.data.app_authorized_parents_v1=JSON.stringify({devices:[{deviceId:'test-parent',role:'爸爸'}]});
        return f;
    }
    await kv.put(`sync:${f.code}`,JSON.stringify(f.data));await api(f,'/auth/claim','owner',{token:f.owner,voucher:await mintActivation(secret,f.code)});
    for(const role of ['main','parent']){const g=await api(f,'/auth/invite','owner',{role,label:'爸爸'}),token=randomToken();const d=await api(f,'/auth/redeem','owner',{invite:g.invite,token});f[role]={...d,token};}
    await api(f,'/exchange/limits','owner',{limits:{minGold:500,maxSingle:0,maxWeekly:0,pricingMode:'floating',baseCentsPerGold:1,baseUsd:0.15,amplifier:10}});return f;
}
async function route(page,control={}){
    await page.route('**/*',async r=>{const req=r.request(),u=new URL(req.url());
        if(u.hostname==='127.0.0.1' && (u.pathname==='/api/limits'||u.pathname.startsWith('/api/exchange/'))){
            if(control.invalidLimits && u.pathname==='/api/limits')return r.fulfill({json:{ok:true}});
            const response=await exchangeWorker.fetch(new Request(req.url(),{
                method:req.method(),headers:req.headers(),body:req.postData()??undefined,
            }),{EXCHANGE_KV:kv,SYNC_SERVICE:{fetch:input=>control.legacy
                ? Promise.resolve(Response.json({required:false}))
                : typeof input==='string' ? mf.dispatchFetch(input) : mf.dispatchFetch(input.url,{method:input.method,headers:Object.fromEntries(input.headers)})}});
            return r.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
        }
        if(u.hostname==='127.0.0.1'){if(u.pathname.startsWith('/api/'))return r.fulfill({json:{ok:false}});return r.continue();}
        if(u.hostname!=='sync.daka-tool.top')return r.abort();
        if(control.legacy && u.pathname.startsWith('/exchange/')){
            control.wrongRoutes.push(u.pathname);
            return r.fulfill({status:409,json:{error:'上传的成员列表为空'}});
        }
        if(control.legacy){
            if(u.pathname==='/ts')return r.fulfill({json:{ts:control.snapshot._syncTs||0}});
            if(u.pathname!=='/')return r.fulfill({status:404,json:{error:'Not found'}});
            if(req.method()==='POST'){
                control.snapshot={...req.postDataJSON(),_syncTs:Date.now()};
                return r.fulfill({json:{ok:true,ts:control.snapshot._syncTs}});
            }
            return r.fulfill({json:control.snapshot});
        }
        if(control.offline)return r.abort();
        const options={method:req.method(),headers:req.headers()};if(req.method()==='POST')options.body=req.postData();
        const response=await mf.dispatchFetch(req.url(),options);
        if(control.dropApply&&u.pathname==='/exchange/apply')return r.abort();
        if(control.dropVerify&&u.pathname==='/exchange/verify')return r.abort();
        await r.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
    });
}
async function main(browser,f,control){const p=await browser.newPage();await route(p,control);await p.clock.setFixedTime(new Date('2026-10-16T12:00:00+08:00'));
    await p.addInitScript(f=>{if(localStorage.getItem('ex_seed'))return;localStorage.setItem('ex_seed','1');for(const[k,v]of Object.entries(f.data))localStorage.setItem(k,v);localStorage.setItem('app_sync_code',JSON.stringify(f.code));localStorage.setItem('device_graphics_quality_v1','economy');if(f.main)localStorage.setItem(`daka_device_access_v1:main:${f.code}`,JSON.stringify(f.main));},f);
    await p.goto('/');
    if(!control?.legacy)await p.waitForFunction(()=>window.storage?.getItem('_sync_checkpoint_v2'));
    await p.locator('button[title="兑换零花钱"]:visible').first().click();return p;
}
async function submit(p){await p.getByRole('button',{name:/按金元宝数量/}).click();await p.getByPlaceholder('500',{exact:true}).fill('500');await p.getByRole('button',{name:/申请兑换.*500.*元宝/}).click();}
test('real exchange UI recovers lost application response; QR details come from server and settlement survives reload',async({browser})=>{
    const f=await family(),control={dropApply:true},c=await main(browser,f,control);await submit(c);
    await expect.poll(async()=> (await api(f,'/exchange/status')).records.length).toBe(1);
    const order=(await api(f,'/exchange/status')).records[0];expect(order.goldAmount).toBe(500);
    expect(await c.evaluate(()=>Object.keys(localStorage).some(k=>k.startsWith('app_offline_exchange')&&(localStorage.getItem(k)||'').includes('ex_local_')))).toBe(false);
    control.dropApply=false;await c.reload();await c.locator('button[title="兑换零花钱"]:visible').first().click();
    await expect(c.getByText(order.verifyCode,{exact:true}).first()).toBeVisible();
    const qr=c.getByAltText('核销二维码',{exact:true});
    await expect(qr).toBeVisible();
    await expect.poll(()=>c.evaluate(code=>localStorage.getItem(`daka_exchange_intent_v1:${code}:孩子`),f.code)).toBe(null);
    const p=await browser.newPage(),pc={dropVerify:true};await route(p,pc);
    await p.addInitScript(f=>localStorage.setItem(`daka_device_access_v1:parent:${f.code}`,JSON.stringify(f.parent)),f);
    await p.goto(`/exchange-verify.html?family=${f.code}&id=${order.id}&secure=1&gold=1&cny=99999&child=伪造孩子`);
    await expect(p.locator('#childName')).toHaveText('孩子');await expect(p.locator('#cnyAmount')).toHaveText('5 元');
    p.on('dialog',d=>d.accept(order.verifyCode));await p.locator('#confirmBtn').click();
    await expect(p.getByRole('status')).toContainText('未确认成功');pc.dropVerify=false;await p.reload();
    await expect(p.getByRole('status')).toContainText('核销成功');
    await expect(qr).toHaveCount(0);
    await expect.poll(()=>c.evaluate(()=>Object.entries(JSON.parse(window.storage.getItem('app_wheel_history')))
        .filter(([key])=>key.includes('-EXCHANGE-')))).toEqual([[`孩子-EXCHANGE-${order.id}`,-500]]);
    await c.reload();await c.waitForFunction(()=>JSON.parse(window.storage?.getItem('app_wheel_history')||'{}')&&Object.keys(JSON.parse(window.storage.getItem('app_wheel_history')||'{}')).some(k=>k.includes('-EXCHANGE-')));
    expect(await c.evaluate(()=>Object.values(JSON.parse(window.storage.getItem('app_wheel_history'))).reduce((s,v)=>s+v,0))).toBe(1000);
    await c.evaluate(async()=>{const {commitDurable}=await import('/src/utils/storage.js');const h=JSON.parse(window.storage.getItem('app_wheel_history'));for(const k of Object.keys(h))if(k.includes('-EXCHANGE-'))delete h[k];commitDurable({app_wheel_history:JSON.stringify(h)});await window.storage.flush();});
    await c.reload();await expect.poll(()=>c.evaluate(()=>Object.values(JSON.parse(window.storage?.getItem('app_wheel_history')||'{}')).reduce((s,v)=>s+v,0))).toBe(1000);
    expect(Object.values(JSON.parse((await api(f,'/')).app_wheel_history)).reduce((s,v)=>s+v,0)).toBe(1000);
    await Promise.all([c.close(),p.close()]);
});
test('unpaired verification stays blocked and offline cancellation keeps the order pending',async({browser})=>{
    const f=await family(),control={},c=await main(browser,f,control);await submit(c);
    await expect.poll(async()=> (await api(f,'/exchange/status')).records.length).toBe(1);
    const order=(await api(f,'/exchange/status')).records[0],p=await browser.newPage();await route(p);
    await p.goto(`/exchange-verify.html?family=${f.code}&id=${order.id}&secure=1`);
    await expect(p.locator('#confirmBtn')).toBeDisabled();await expect(p.getByRole('status')).toContainText('授权');
    control.offline=true;
    await c.getByRole('button',{name:/撤销.*申请|撤销重新/}).first().click();
    await expect(c.getByText(/未确认撤销/)).toBeVisible();
    expect((await api(f,'/exchange/status')).records[0].status).toBe('pending');
    await expect(c.getByText(order.verifyCode,{exact:true}).first()).toBeVisible();
    control.offline=false;await Promise.all([c.close(),p.close()]);
});

test('linked legacy family applies, reopens and settles one debit through the exchange gateway',async({browser})=>{
    const f=await family(true),control={legacy:true,wrongRoutes:[],snapshot:f.data};
    const child=await main(browser,f,control);
    await child.getByRole('button',{name:'¥5',exact:true}).click();
    await child.getByRole('button',{name:/申请兑换 ¥5\.00.*500 元宝/}).click();
    const qr=child.getByAltText('核销二维码',{exact:true});
    await expect(qr).toBeVisible();
    const ids=JSON.parse(await kv.get(`exchange_index:${f.code}`));
    expect(ids).toHaveLength(1);
    const order=JSON.parse(await kv.get(`exchange:${ids[0]}`));
    expect(order).toMatchObject({status:'pending',goldAmount:500,childName:'孩子'});
    const ledger=()=>child.evaluate(()=>Object.entries(JSON.parse(window.storage.getItem('app_wheel_history')))
        .filter(([key])=>key.includes('-EXCHANGE-')));
    expect(await ledger()).toEqual([]);
    await child.reload();
    await child.locator('button[title="兑换零花钱"]:visible').first().click();
    await expect(child.getByText(order.verifyCode,{exact:true}).first()).toBeVisible();
    await child.route('**/api/exchange/verify',r=>r.fulfill({status:503,json:{error:'服务暂不可用'}}));
    child.once('dialog',dialog=>dialog.accept(order.verifyCode));
    await child.getByRole('button',{name:/家长当面核销/}).click();
    await expect(child.getByText(/服务暂不可用，正在查询订单状态/)).toBeVisible();
    expect(await ledger()).toEqual([]);
    await expect(qr).toBeVisible();
    const parent=await browser.newPage();
    await route(parent,control);
    await parent.addInitScript(()=>localStorage.setItem('parent_device_id','test-parent'));
    await parent.goto(`/exchange-verify.html?family=${f.code}&id=${order.id}`);
    await expect(parent.locator('#childName')).toHaveText('孩子');
    parent.on('dialog',dialog=>dialog.accept(order.verifyCode));
    await parent.locator('#confirmBtn').click();
    await expect(parent.getByRole('status')).toContainText('核销成功');
    await expect(qr).toHaveCount(0);
    const expected=[[`孩子-EXCHANGE-${order.id}`,-500]];
    await expect.poll(ledger).toEqual(expected);
    const repeat=await parent.evaluate(async order=>{
        const r=await fetch('/api/exchange/verify',{method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({applyId:order.id,verifyCode:order.verifyCode})});
        return {status:r.status,...await r.json()};
    },order);
    expect(repeat).toMatchObject({status:400,error:'该兑换已处理'});
    expect(await ledger()).toEqual(expected);
    const balance=await child.evaluate(()=>Object.values(JSON.parse(window.storage.getItem('app_wheel_history')))
        .reduce((sum,value)=>sum+value,0));
    expect(balance).toBe(1000);
    expect(control.wrongRoutes).toEqual([]);
    await Promise.all([child.close(),parent.close()]);
});

test('an unrecognized gateway response blocks linked-family applications',async({browser})=>{
    const f=await family(true),control={legacy:true,invalidLimits:true,wrongRoutes:[],snapshot:f.data},child=await main(browser,f,control);
    await expect(child.getByRole('button',{name:/兑换服务未确认/})).toBeDisabled();
    expect(await kv.get(`exchange_index:${f.code}`)).toBeNull();
    expect(control.wrongRoutes).toEqual([]);
    await child.close();
});
