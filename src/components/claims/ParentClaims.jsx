import React,{useMemo,useRef,useState} from 'react';
import {readClaims,sameProject,matchingClaims,validGold} from '../../../shared/gold-claims';
import {ClaimRows,ClaimDetails,Sheet,useClaimAction,gold,time} from './ClaimCommon';

export default function ParentClaims({code,raw,profiles,deviceId,refresh}) {
    const state=useMemo(()=>{try{return readClaims(raw);}catch{return null;}},[raw]);
    const [expanded,setExpanded]=useState(false);
    const [history,setHistory]=useState(false);
    const [child,setChild]=useState('');
    const [dialog,setDialog]=useState(null);
    const [amount,setAmount]=useState('');
    const [message,setMessage]=useState('');
    const [notice,setNotice]=useState('');
    const nextTap=useRef(0);
    const {busy,error,setError,run}=useClaimAction(code,refresh,deviceId);
    if(!state)return <p role="alert">申领记录读取失败，请刷新核对。</p>;
    const total=state.records.filter(r=>r.status==='pending').length;
    const records=state.records.filter(r=>!child||r.child===child);
    const pending=records.filter(r=>r.status==='pending');
    const past=records.filter(r=>r.status!=='pending').sort((a,b)=>b.processed-a.processed);
    const last=item=>past.find(r=>r.status==='paid' && r.child===item.child && sameProject(r.project,item.project));
    const item=state.records.find(r=>r.id===dialog?.id);
    const deny=dialog?.action==='deny';
    const valid=/^\d+$/.test(amount) && validGold(Number(amount));
    const delta=Number(amount)-(item?.requested||0);
    function review(record,action) {
        setAmount(String(record.requested));setMessage('');setError('');setNotice('');
        setDialog({id:record.id,action});
    }
    function decide(record,actual,note='') {
        if(busy || performance.now()<nextTap.current)return;
        nextTap.current=performance.now()+500;
        setNotice('');
        run({child:record.child,id:record.id,action:actual===null?'deny':'approve',actual,message:note.trim()},()=>{
            setDialog(null);
            setNotice(record.child+' · '+record.project+(actual===null?' 已反馈原因':' 已到账 '+gold(actual)+' 元宝'));
        });
    }
    const feedback=error && <p role="alert" className="gc-error">{error}</p>;
    const showRecord=id=>{setError('');setDialog({id,action:'detail'});};
    return <section className="gold-claims gc-dark gc-inbox" data-testid="parent-claims">
        <button className="gc-bar w-full" type="button" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
            <span>💰 金元宝申领 {total>0 && <span className="gc-badge">{total} 笔待审批</span>}</span>
            <span className="gc-link">{expanded?'收起 ∧':'申领审批 ›'}</span>
        </button>
        {expanded && <>
            <div className="gc-bar">
                <h3>申领审批</h3>
                <select aria-label="筛选申领孩子" value={child} onChange={e=>setChild(e.target.value)}>
                    <option value="">全部孩子</option>{profiles.map(p=><option key={p.name} value={p.name}>{p.name}</option>)}
                </select>
            </div>
            <div className="gc-switch">
                <button aria-pressed={!history} onClick={()=>setHistory(false)}>待审批 {pending.length}</button>
                <button aria-pressed={history} onClick={()=>setHistory(true)}>已处理</button>
            </div>
            {!dialog && feedback}
            {notice && <div className="gc-note" role="status">{notice}</div>}
            {!history && !pending.length && <p className="gc-empty">目前没有待审批的申领</p>}
            {!history && pending.map(r=>{
                const prev=last(r);
                const profile=profiles.find(p=>p.name===r.child);
                const similar=matchingClaims(records,r).length>1;
                return <article key={r.id} className="gc-request">
                    <div className="gc-bar">
                        <b className="flex items-center gap-2">{profile?.avatar?<img src={profile.avatar} alt="" className="w-8 h-8 rounded-full object-cover"/>:profile?.icon||'👦'} {r.child}</b>
                        <small>{time(r.submitted)} 提交</small>
                    </div>
                    <div className="gc-bar"><h3>{r.project}</h3><strong>{gold(r.requested)} 元宝</strong></div>
                    <small>{r.complete} 完成{prev?' · 上次同项奖励 '+gold(prev.actual)+' 元宝':''}</small>
                    {r.note && <p>{r.note}</p>}
                    {similar && <small className="gc-warning">同一天有同名申领，请核对。</small>}
                    <div className="gc-actions">
                        <button disabled={busy} onClick={()=>review(r,'deny')}>不通过</button>
                        <button disabled={busy} onClick={()=>review(r,'adjust')}>调整金额</button>
                        <button disabled={busy} onClick={()=>decide(r,r.requested)}>确认发放</button>
                    </div>
                </article>;
            })}
            {!history && !!past.length && <div className="gc-bar"><h3>最近处理</h3><button className="gc-link" onClick={()=>setHistory(true)}>全部记录 ›</button></div>}
            {(history||past.length>0) && <ClaimRows list={history?past:past.slice(0,3)} parent onOpen={showRecord}/>}
        </>}
        {item && <Sheet title={item.status!=='pending'?'申领详情':deny?'不通过这笔申领':'调整发放金额'}
            dark onClose={()=>{if(!busy){setDialog(null);setError('');}}}>
            {feedback}
            {item.status!=='pending'?<ClaimDetails item={item}/>:<>
                <div className="gc-request"><h3>{item.child} · {item.project}</h3>原申请 {gold(item.requested)} 元宝
                    {last(item) && <small>上次同项奖励 {gold(last(item).actual)} 元宝</small>}
                </div>
                {!deny && <>
                    <label>实际发放<input autoFocus inputMode="numeric" maxLength="6" value={amount} onFocus={e=>e.target.select()} onChange={e=>setAmount(e.target.value)}/></label>
                    <small className="gc-warning">{valid?(delta?'比原申请'+(delta>0?'多':'少')+'发 '+gold(Math.abs(delta))+' 元宝':'与原申请金额相同'):'请输入 1 至 50,000 之间的整数元宝。'}</small>
                </>}
                <label>{deny?'未通过原因':'给孩子的留言（选填）'}<textarea rows="3" maxLength="240" value={message} onChange={e=>setMessage(e.target.value)}/></label>
                {deny && <div className="gc-chips">{['这件事已经奖励过了','请补充完成情况','请核对申领数量'].map(s=><button key={s} onClick={()=>setMessage(s)}>{s}</button>)}</div>}
                <button disabled={busy||(deny?!message.trim():!valid)} className="gc-primary" onClick={()=>decide(item,deny?null:Number(amount),message)}>
                    {busy?'正在确认…':deny?'确认不通过':valid?'确认发放 '+gold(Number(amount))+' 元宝':'确认发放'}
                </button>
            </>}
        </Sheet>}
    </section>;
}
