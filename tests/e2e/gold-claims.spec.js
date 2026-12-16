import {test,expect} from '@playwright/test';
import {claimFamily,claimsWorker} from '../fixtures/claimFamily.js';
import {CLAIMS_KEY,claimKey,isClaimKey} from '../../shared/gold-claims.js';

test.setTimeout(100000);
test('two child devices, two parents, one atomic credit in the real wallet and ledger',async({browser},testInfo)=>{
    const mf=claimsWorker();
    const contexts=[];
    const problems=[];
    const conflicts=new Map();
    const writes=[];
    let pendingDecisions=[];
    let dropNext=false;
    try {
        const f=await claimFamily(mf);
        const snapshot=async()=> (await f.send('/','child')).json();
        const claims=async()=>JSON.parse((await snapshot())[CLAIMS_KEY]||'{"records":[]}');
        async function open(name) {
            const device=f.devices[name],parent=device.role==='parent';
            const ctx=await browser.newContext({timezoneId:'Asia/Shanghai',locale:'zh-CN',serviceWorkers:'block',
                viewport:parent?{width:390,height:844}:name==='tablet'?{width:810,height:1080}:{width:1366,height:910}});
            contexts.push(ctx);
            const p=await ctx.newPage();
            p.setDefaultTimeout(12000);
            p.on('pageerror',e=>problems.push(e.message));
            await ctx.route('**/*',async route=>{
                const req=route.request(),u=new URL(req.url());
                if(u.hostname==='127.0.0.1') {
                    if(u.pathname.startsWith('/api/'))return route.fulfill({json:{ok:false}});
                    return route.continue();
                }
                if(u.hostname!=='sync.daka-tool.top'||u.searchParams.get('code')!==f.code)return route.abort();
                const post=req.method()==='POST';
                const body=post?req.postDataJSON():null;
                if(u.pathname==='/claims' && post && body.action==='approve' && pendingDecisions) {
                    // Hold the first request until both real clients have pressed confirm.
                    await new Promise(resolve=>{
                        pendingDecisions.push(resolve);
                        if(pendingDecisions.length===2) {
                            const release=pendingDecisions;
                            pendingDecisions=null;
                            release.forEach(r=>r());
                        }
                    });
                }
                const response=await mf.dispatchFetch(req.url(),{method:req.method(),headers:req.headers(),...(post?{body:req.postData()}:{})});
                const text=await response.text();
                if(post && u.pathname==='/claims'){
                    writes.push({name,op:body.action,status:response.status});
                    if(dropNext && body.action==='apply'){dropNext=false;return route.abort();}
                }
                if(post && u.pathname==='/' && response.status===409 && JSON.parse(text).code==='REVISION_CONFLICT'){
                    // Two child clients can legitimately hit CAS together. Require each to adopt
                    // the newer revision, then check both ledgers, not just the server response.
                    conflicts.set(p,JSON.parse(text).revision);
                }else if(response.status>=400 && !['/exchange/limits','/exchange/status','/claims'].includes(u.pathname)) {
                    problems.push(name+' '+u.pathname+' '+response.status+' '+text.slice(0,180));
                }
                return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:text});
            });
            await p.addInitScript(({device,code,data})=>{
                if(localStorage.getItem('fixture'))return;
                localStorage.setItem('fixture','1');
                localStorage.setItem('daka_device_access_v1:'+device.role+':'+code,JSON.stringify(device));
                if(device.role==='parent') {
                    localStorage.setItem('parent_is_bound','true');
                    localStorage.setItem('parent_device_id',device.id);
                    localStorage.setItem('parent_sync_code',code);
                    localStorage.setItem('parent_role',device.label);
                } else {
                    for(const [key,value] of Object.entries(data)) localStorage.setItem(key,value);
                    localStorage.setItem('app_sync_code',JSON.stringify(code));
                    localStorage.setItem('device_graphics_quality_v1','economy');
                }
            },{device,code:f.code,data:parent?{}:f.data});
            await p.goto(parent?'/parent.html':'/');
            if(parent)await p.getByTestId('parent-claims').getByRole('button',{name:/金元宝申领/}).click();
            else {
                await p.waitForFunction(()=>window.storage?.getItem('_sync_checkpoint_v2'),null,{timeout:15000});
                await wallet(p);
            }
            return p;
        }
        async function wallet(p){
            if(await p.getByRole('button',{name:/恭领敕赏/}).isVisible())await p.getByRole('button',{name:/恭领敕赏/}).click();
            await p.locator('button[title="兑换零花钱"]:visible').first().click();
            await p.getByRole('button',{name:'金元宝申领',exact:true}).click();
        }
        const [computer,tablet,dad,mom]=await Promise.all(['child','tablet','papa','mama'].map(open));
        const child=p=>p.getByTestId('child-claims');
        const panel=p=>p.getByTestId('parent-claims');
        const card=p=>panel(p).locator('article').filter({hasText:'帮爸爸洗车'});
        const balance=p=>child(p).locator('.gc-balance');
        const project='帮爸爸洗车';
        const shot=(p,file)=>p.screenshot({path:testInfo.outputPath(file+'.png')});
        await expect(balance(computer)).toContainText('3,280');
        await child(computer).getByLabel('申领项目').fill(project);
        await child(computer).getByLabel('申领数量').fill('100');
        await child(computer).getByLabel(/补充说明/).fill('也擦干净了后排座椅');
        await child(computer).getByLabel('同时保存为常用模板').check();
        await shot(computer,'apply');
        await child(computer).getByRole('button',{name:/提交申领/}).click();
        await expect(child(computer)).toContainText('已保存模板',{timeout:10000});
        await expect(child(tablet)).toContainText('待确认',{timeout:15000});
        await expect(balance(tablet)).toContainText('3,280');
        await child(tablet).getByRole('button',{name:/帮爸爸洗车.*100/}).first().click();
        await expect(child(tablet).getByLabel('申领数量')).toHaveValue('100');
        await expect(child(tablet).getByLabel(/补充说明/)).toHaveValue('');
        await shot(tablet,'template');
        for(const p of [dad,mom])await expect(card(p)).toContainText('后排座椅',{timeout:24000});
        await shot(dad,'inbox');
        const adjust=async(p,value,note)=>{
            await card(p).getByRole('button',{name:'调整金额'}).click();
            await p.getByLabel('实际发放').fill(value);
            await p.getByLabel(/给孩子的留言/).fill(note);
        };
        await adjust(dad,'150','做得好！');
        await adjust(mom,'80','继续加油！');
        await shot(mom,'review');
        await Promise.all([dad,mom].map(p=>p.getByRole('dialog').getByRole('button',{name:/确认发放/}).click()));
        await expect.poll(()=>writes.filter(w=>w.op==='approve').map(w=>w.status).sort()).toEqual([200,409]);
        const {records,templates}=await claims();
        expect(records).toHaveLength(1);
        expect(templates.map(t=>t.amount)).toEqual([100]);
        const r=records[0];
        expect([r.by,r.actual,r.message]).toEqual(r.by==='爸爸'?['爸爸',150,'做得好！']:['妈妈',80,'继续加油！']);
        const current=await snapshot();
        const expected=[[claimKey(r),r.actual]];
        const entries=h=>Object.entries(h).filter(([k])=>isClaimKey(k));
        expect(entries(JSON.parse(current.app_wheel_history))).toEqual(expected);
        for(const p of [computer,tablet]) {
            await expect(balance(p)).toContainText((3280+r.actual).toLocaleString('zh-CN'),{timeout:15000});
            await child(p).getByRole('button',{name:/金元宝明细/}).click();
            await p.getByRole('button',{name:'申领奖励',exact:true}).click();
            const detail=p.getByRole('button',{name:/申领奖励 · 帮爸爸洗车/});
            await expect(detail).toHaveCount(1);
            await detail.click();
            const dialog=p.getByRole('dialog',{name:'申领详情'});
            for(const s of ['100 元宝','+'+r.actual+' 元宝',r.by,r.message])await expect(dialog).toContainText(s);
            await shot(p,p===computer?'credit':'tablet-credit');
            await dialog.getByRole('button',{name:'关闭弹窗'}).click();
            await p.getByRole('heading',{name:/金元宝明细/}).locator('../../..').getByTitle('关闭',{exact:true}).click();
        }
        for(const p of [dad,mom])await expect(card(p)).toHaveCount(0,{timeout:10000});
        await tablet.reload();
        await wallet(tablet);
        await expect(balance(tablet)).toContainText((3280+r.actual).toLocaleString('zh-CN'),{timeout:15000});
        expect(entries(await tablet.evaluate(()=>JSON.parse(window.storage.getItem('app_wheel_history'))))).toEqual(expected);
        await child(tablet).getByRole('button',{name:/帮爸爸洗车.*100/}).first().click();
        await expect(child(tablet).getByLabel('申领数量')).toHaveValue('100');
        await child(tablet).getByRole('button',{name:/提交申领/}).click();
        await expect(tablet.getByRole('dialog')).toContainText('是否再次申领');
        await tablet.getByRole('button',{name:'关闭弹窗'}).click();
        await child(tablet).getByLabel('申领项目').fill('扫地');
        dropNext=true;
        await child(tablet).getByRole('button',{name:/提交申领/}).click();
        await expect(child(tablet)).toContainText('网络未确认结果');
        await expect(child(tablet).locator('.gc-row').filter({hasText:'扫地'})).toContainText('待确认',{timeout:10000});
        await child(tablet).locator('.gc-row').filter({hasText:'扫地'}).click();
        await tablet.getByRole('button',{name:'撤回这笔申领'}).click();
        await tablet.getByRole('button',{name:'确认撤回'}).click();
        await expect(child(computer)).toContainText('已撤回',{timeout:15000});
        expect((await claims()).records.map(r=>r.status)).toEqual(['withdrawn','paid']);
        expect(entries(JSON.parse((await snapshot()).app_wheel_history))).toEqual(expected);
        for(const p of [computer,tablet]) {
            const revision=conflicts.get(p)??0;
            await expect.poll(()=>p.evaluate(()=>JSON.parse(window.storage.getItem('_sync_checkpoint_v2')).revision)).toBeGreaterThanOrEqual(revision);
            expect(entries(await p.evaluate(()=>JSON.parse(window.storage.getItem('app_wheel_history'))))).toEqual(expected);
        }
        expect(writes.filter(w=>w.op==='apply').map(w=>w.status)).toEqual([200,200]);
        expect(problems).toEqual([]);
        console.log('Approved once:',r.by,r.actual,'ledger:',3280+r.actual,'requests:',JSON.stringify(writes));
    } finally {
        if(problems.length)console.log('Unexpected errors',problems);
        pendingDecisions?.forEach(r=>r());
        await Promise.allSettled(contexts.map(c=>c.close()));
        await mf.dispose();
    }
});
