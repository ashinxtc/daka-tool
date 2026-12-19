import gateway from '../../exchange-worker.js';

// Run the actual gateway and production-protocol sync Worker locally.
// No network fallback, including for the service binding.
export async function localGateway(worker) {
    const EXCHANGE_KV=await worker.getKVNamespace('EXCHANGE_KV');
    const SYNC_SERVICE={fetch:async input=>{
        if(typeof input==='string')return worker.dispatchFetch(input);
        return worker.dispatchFetch(input.url,{
            method:input.method,headers:Object.fromEntries(input.headers),
            body:input.method==='POST'?await input.text():undefined
        });
    }};
    return request=>gateway.fetch(request,{EXCHANGE_KV,SYNC_SERVICE});
}
