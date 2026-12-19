import {Miniflare} from 'miniflare';
import {mintActivation,randomToken} from '../../server/family-access.js';

const secret='local-sample-gold-claims-integration-only';
export function claimsWorker(secure=true,kvProduction=false,persistence={}) {
    return new Miniflare({
        ...persistence,modules:true,modulesRules:[{type:'ESModule',include:['**/*.js']}],
        scriptPath:kvProduction?'cloudflare-kv-worker.js':'cloudflare-worker.js',
        compatibilityDate:kvProduction?'2024-01-01':'2026-07-30',
        durableObjects:{SYNC_FAMILIES:{className:'SyncFamily',useSQLite:true}},
        kvNamespaces:['DAKA_SYNC','EXCHANGE_KV'],
        bindings:kvProduction?{}:{SYNC_MODE:'active',AUTH_MODE:secure?'enforced':'legacy',AUTH_BOOTSTRAP_SECRET:secret}
    });
}
export async function claimFamily(worker,secure=true) {
    const code='sample-'+crypto.randomUUID().slice(0,12);
    const data=Object.fromEntries(Object.entries({
        app_profiles_v1:[{id:'yu',name:'小宇',theme:'sky'},{id:'he',name:'小禾',theme:'rose'}],
        app_tasks_v2:{小宇:[{id:'read',name:'阅读',frequencyType:'daily_must',reward:5}]},
        app_checkins_v2:{},app_wheel_history:{'小宇-BASE-1792000000000':3280,'小禾-BASE-1792000000000':200},
        app_achievements_v1:{小宇:{first_pot:1792000000000,tycoon:1792000000000,midas_touch:1792000000000},小禾:{first_pot:1792000000000}},
        app_notified_levels:{小宇:100,小禾:100},app_parent_actions_v1:[],app_evil_auto_trigger:false,
        app_gamification_config_v1:{redemptionEnabled:true,firstBloodEnabled:false},app_user_city_v1:'厦门',
        ...(!secure?{app_authorized_parents_v1:{devices:[{deviceId:'dev-papa',role:'爸爸',authorizedDeviceIds:['dev-alt']},
            {deviceId:'dev-mama',role:'妈妈'}],revokedDevices:{'dev-old':1}}}:{})
    }).map(([k,v])=>[k,JSON.stringify(v)]));
    await (await worker.getKVNamespace('DAKA_SYNC')).put('sync:'+code,JSON.stringify(data));
    const devices={owner:{token:randomToken()}};
    const send=(path,which,body,headers={})=>{
        const user=devices[which];
        return worker.dispatchFetch('https://sample.invalid'+path+'?code='+code,{
            method:body?'POST':'GET',
            headers:{...(user?.token?{Authorization:'Bearer '+user.token}:{}),
                ...(user?.id?{'X-Device-Role':user.role,'X-Device-Id':user.id}:{}),...headers},
            ...(body?{body:JSON.stringify(body)}:{})
        });
    };
    async function auth(path,body){
        const res=await send('/auth/'+path,'owner',body);
        if(!res.ok)throw new Error(await res.text());
        return res.json();
    }
    if(secure)await auth('claim',{voucher:await mintActivation(secret,code),token:devices.owner.token});
    for(const [name,role,label] of [['child','main','电脑'],['tablet','main','平板'],['papa','parent','爸爸'],['mama','parent','妈妈']]){
        if(!secure){devices[name]={id:'dev-'+name,role,label};continue;}
        const {invite}=await auth('invite',{role,label});
        const token=randomToken();
        devices[name]={...await auth('redeem',{invite,token}),token};
    }
    return {code,devices,data,send,claim:(name,body)=>send('/claims',name,body)};
}
