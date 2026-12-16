import React, {useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {sendClaim} from '../../utils/claimTransport';
import './claims.css';

export const labels={pending:'待确认',paid:'已到账',denied:'未通过',withdrawn:'已撤回'};
export const gold=n=>n.toLocaleString('zh-CN');
export const time=t=>new Date(t).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});

export function useClaimAction(code,refresh,parentId=null) {
    const [busy,setBusy]=useState(false);
    const [error,setError]=useState('');
    const lock=useRef(false);
    const alive=useRef(true);
    useEffect(()=>{alive.current=true;return ()=>{alive.current=false;};},[]);
    async function run(body,done) {
        if(lock.current)return;
        lock.current=true;
        setBusy(true);
        setError('');
        try {
            const receipt=await sendClaim(code,body,parentId);
            if(!alive.current)return;
            done(receipt);
        } catch (e) {
            if(alive.current)setError(e.message);
        } finally {
            // The normal sync coordinator commits both the receipt and the ledger to local storage.
            if(alive.current) {
                try {await refresh();} catch {setError('暂时无法刷新，请稍后同步核对。');}
                lock.current=false;
                setBusy(false);
            }
        }
    }
    return {busy,error,setError,run};
}

export function Sheet({title,onClose,children,dark=false}) {
    const ref=useRef(null);
    useEffect(()=>{
        const node=ref.current;
        node.showModal();
        return ()=>node.close();
    },[]);
    return createPortal(<dialog ref={ref} aria-label={title} onCancel={e=>{e.preventDefault();onClose();}}
        className={'gold-claims gc-sheet'+(dark?' gc-dark':'')}>
        <header className="gc-bar"><h3>{title}</h3><button type="button" aria-label="关闭弹窗" onClick={onClose}>✕</button></header>
        <div className="gc-body">{children}</div>
    </dialog>,document.body);
}

export function ClaimRows({list,parent=false,onOpen}) {
    if(!list.length)return <p className="gc-empty">暂无记录</p>;
    return list.map(r=><button key={r.id} className="gc-row" onClick={()=>onOpen(r.id)} type="button">
        <span className="min-w-0 flex-1"><b>{r.project}</b>
            <small>{parent?r.child+' · ':''}{r.by?r.by+'处理 · ':''}{time(r.processed||r.submitted)}</small>
        </span>
        <span className="text-right">
            <b className={r.status==='paid'?'gc-income':''}>{r.status==='paid'?'+':''}{gold(r.actual??r.requested)}</b>
            {r.actual!=null && r.actual!==r.requested && <small>原申请 {gold(r.requested)}</small>}
        </span>
        <span className={'gc-status '+r.status}>{labels[r.status]}</span>›
    </button>);
}

export function ClaimDetails({item:r,children}) {
    return <>
        <div className="gc-bar"><h3>{r.project}</h3><span className={'gc-status '+r.status}>{labels[r.status]}</span></div>
        <dl>
            <dt>申请人</dt><dd>{r.child}</dd>
            <dt>完成日期</dt><dd>{r.complete}</dd>
            <dt>提交时间</dt><dd>{new Date(r.submitted).toLocaleString('zh-CN')}</dd>
            <dt>申请金额</dt><dd>{gold(r.requested)} 元宝</dd>
            {r.note && <><dt>补充说明</dt><dd>{r.note}</dd></>}
            {r.by && <><dt>审批家长</dt><dd>{r.by}</dd></>}
            {r.processed && <><dt>处理时间</dt><dd>{new Date(r.processed).toLocaleString('zh-CN')}</dd></>}
            {r.status==='paid' && <><dt>实际到账</dt><dd className="gc-income">+{gold(r.actual)} 元宝</dd></>}
            {r.message && <><dt>{r.status==='denied'?'未通过原因':'家长留言'}</dt><dd>{r.message}</dd></>}
        </dl>
        {children}
    </>;
}
