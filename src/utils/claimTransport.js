import {ACCESS_ENDPOINT,deviceAccess} from './deviceAccess.js';
import {checkedSyncJson} from './syncTransport.js';
import {CLAIMS_PROTOCOL} from '../../shared/gold-claims.js';

// Some older sync services treat any POST as a full snapshot. Probe first and
// never send a partial request to a service without the claims contract.
export async function sendClaim(code, body, parentId=null) {
    if (!code) throw new Error('请先连接家庭同步，申领成功后家长才能看到。');
    const url=new URL(ACCESS_ENDPOINT.replace(/\/$/,'')+'/claims');
    url.searchParams.set('code',code);
    const role=parentId?'parent':'main';
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),15000);
    const options={cache:'no-store',redirect:'error',signal:controller.signal};
    try {
        const probe=await fetch(url,options);
        if(!probe.ok || (await probe.json()).feature!==CLAIMS_PROTOCOL) {
            throw new Error('当前家庭同步服务尚未开放申领。本次未提交。');
        }
        const saved=deviceAccess.credential(code,role);
        const headers={'Content-Type':'application/json','X-Device-Role':role,'X-Device-Id':parentId||saved.id};
        if(saved.token!==saved.id)headers.Authorization='Bearer '+saved.token;
        const response=await fetch(url,{...options,method:'POST',headers,body:JSON.stringify(body)});
        const receipt=await checkedSyncJson(response);
        if(receipt.feature!==CLAIMS_PROTOCOL || receipt.ok!==true || !Number.isSafeInteger(receipt.serial)) {
            throw new Error('未收到有效回执，请先核对申领记录。');
        }
        return receipt;
    } catch (error) {
        if(error.name==='AbortError' || error instanceof TypeError || error instanceof SyntaxError) {
            throw new Error('网络未确认结果，请先查看记录，恢复连接后可重试。');
        }
        throw error;
    } finally {clearTimeout(timer);}
}
