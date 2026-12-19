import {exchangeRequest,linkedRequest} from './utils/exchangeTransport.js';
import {SYNC_WORKER_URL} from './constants/api.js';
import {getDeviceFingerprint} from './utils/deviceFingerprint.js';
import {parentFetch,deviceAccess} from './utils/deviceAccess.js';

const params=new URLSearchParams(location.search),family=params.get('family'),id=params.get('id');
const secure=id?.startsWith('exs_')||params.get('secure')==='1';
if(params.has('family')||!id?.startsWith('ex_local_')){
    const button=document.getElementById('confirmBtn');
    const message=document.createElement('p');
    message.setAttribute('role','status');
    button.before(message);
    const send=secure?exchangeRequest:linkedRequest;
    const instructions=document.querySelector('#confirmState .footer-note');
    let busy=false;
    const render=record=>{
        if(!record||record.id!==id||(family&&record.syncCode&&record.syncCode!==family))
            throw new Error('未找到本家庭的订单。');
        document.getElementById('childName').textContent=record.childName;
        document.getElementById('goldAmount').textContent=`${record.goldAmount} 金元宝`;
        document.getElementById('cnyAmount').textContent=`${record.cnyAmount} 元`;
        document.getElementById('rate').textContent=`${record.rate} 元/元宝`;
        button.disabled=record.status!=='pending';
        button.textContent=record.status==='pending'?'确认已转账并核销':`订单状态：${{verified:'已核销',cancelled:'已取消',expired:'已过期'}[record.status]||'不可核销'}`;
        instructions.hidden=button.disabled;
        message.textContent=record.status==='verified'?'核销成功，请勿重复转账。':record.status==='pending'?'请确认金额和转账，再输入孩子设备上的核销码。':'订单已结束，不能再次核销。';
        return record.status;
    };
    // Older gateways do not check the parent binding when reading a ticket.
    async function checkLegacyParent(family){
        if(!family)throw new Error('缺少家庭信息，请重新扫码。');
        if(family.startsWith('local_'))return;
        const res=await parentFetch(`${SYNC_WORKER_URL}?code=${encodeURIComponent(family)}`,{cache:'no-store'});
        if(!res.ok)throw new Error('未通过家庭授权，请检查家长设备绑定。');
        const auth=JSON.parse((await res.json()).app_authorized_parents_v1||'{}');
        if(!auth.devices?.length)return;
        const device=localStorage.getItem('parent_device_id')||deviceAccess.credential(family,'parent').id;
        const fp=getDeviceFingerprint();
        const bound=auth.devices.find(d=>d.deviceId===device||d.authorizedDeviceIds?.includes(device)||(fp&&d.fingerprint===fp));
        if(!bound||[device,fp].filter(Boolean).some(k=>auth.revokedDevices?.[k]&&!(bound.authorizedAtByIdentity?.[k]>auth.revokedDevices[k])))
            throw new Error('未通过家长授权，请使用已绑定的家长设备扫码。');
    }
    async function load(){
        if(busy)return;
        busy=true;
        button.disabled=true;
        instructions.hidden=true;
        button.textContent='正在查询订单…';
        message.textContent='';
        try{
            if(!id||(!family&&(secure||!id.startsWith('ex_'))))throw new Error('缺少家庭或订单信息，请重新扫码。');
            let data;
            try{
                data=await send(family,'order',{role:'parent',id});
            }catch(error){
                // A pre-journal gateway may only expose the family list.
                if(!family||secure||id.startsWith('exj_')||error.status!==404)throw error;
                const list=await linkedRequest(family,'status',{role:'parent'});
                data={record:list.records?.find(r=>r.id===id)};
            }
            if(!secure&&!data.exchangeJournal)await checkLegacyParent(family||data.record?.syncCode);
            return render(data.record);
        }catch(error){
            button.textContent='订单状态未确认';
            message.textContent=`${error.message} 请刷新查询，勿重复转账。`;
        }finally{busy=false;}
    }
    button.addEventListener('click',async()=>{
        if(busy||button.disabled)return;
        const verifyCode=prompt('请输入孩子设备上显示的核销码：')?.trim();
        if(!verifyCode)return;
        busy=true;
        button.disabled=true;
        let failure;
        try{
            const data=await send(family,'verify',{role:'parent',body:{applyId:id,verifyCode}});
            if(!data.ok||data.record?.status!=='verified')throw new Error('核销结果异常。');
            render(data.record);
        }catch(error){failure=error;}
        finally{busy=false;}
        if(failure){
            const status=await load();
            if(status==='verified')
                message.textContent='核销成功，请勿重复转账。首次请求未确认成功，已通过查询核实。';
            else if(!status||status==='pending')
                message.textContent=`${failure.message} 未确认成功，请刷新查询，勿重复转账。`;
        }
    });
    window.addEventListener('pageshow',event=>{if(event.persisted)load();});
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)load();});
    load();
}
