import React,{useRef,useState} from 'react';
import {sameProject,matchingClaims,validGold} from '../../../shared/gold-claims';
import {getLocalDateKey} from '../../utils/date';
import {newSyncOperationId} from '../../utils/syncTransport';
import {ClaimRows,ClaimDetails,Sheet,labels,useClaimAction,gold} from './ClaimCommon';

const draft=()=>({project:'',amount:'',complete:getLocalDateKey(),note:'',save:false});
const valid=value=>/^\d+$/.test(value) && validGold(Number(value));

export default function ChildClaims({child,code,state,totalGold,pet,refresh,openLedger}) {
    const [form,setForm]=useState(draft);
    const [sheet,setSheet]=useState('');
    const [selected,setSelected]=useState('');
    const [edit,setEdit]=useState(null);
    const [filter,setFilter]=useState('all');
    const [sent,setSent]=useState(null);
    const attempt=useRef(null);
    const top=useRef(null);
    const {busy,error,setError,run}=useClaimAction(code,refresh);
    const records=state.records.filter(r=>r.child===child);
    const templates=state.templates.filter(t=>t.child===child);
    const match=templates.find(t=>sameProject(t.project,form.project));
    const same=match?.amount===Number(form.amount);
    const pending=records.filter(r=>r.status==='pending');
    const receipt=records.find(r=>r.id===sent?.id);
    const current=records.find(r=>r.id===selected);
    const duplicates=matchingClaims(records,{...form,child});
    const canSubmit=!!code && !busy && form.project.trim() && valid(form.amount) && form.complete && form.complete<=getLocalDateKey();
    const change=fields=>{setForm(old=>({...old,...fields}));setError('');};
    function close() {if(!busy){setSheet('');setError('');}}
    function useTemplate(t) {
        setForm({...draft(),project:t.project,amount:String(t.amount)});
        setSent(null);close();
        top.current?.scrollIntoView({block:'nearest'});
    }
    function open(id) {setSelected(id);setSheet('detail');}
    function submit(again=false) {
        if(!canSubmit)return;
        if(duplicates.length && !again){setSheet('duplicate');return;}
        const fields={action:'apply',child,project:form.project.trim(),requested:Number(form.amount),
            complete:form.complete,note:form.note.trim(),save:!same && form.save};
        const key=JSON.stringify(fields);
        if(key!==attempt.current?.key)attempt.current={key,id:'gc_'+newSyncOperationId()};
        const id=attempt.current.id;
        run({...fields,id,confirmed:again?duplicates.map(r=>r.id):[]},result=>{
            setSent({id,serial:result.serial,save:fields.save});
            attempt.current=null;
            setForm(draft());setSheet('');
            top.current?.scrollIntoView({block:'start'});
        });
    }
    function templateSave(remove=false) {
        const body=remove?{action:'delete-template',id:edit.id}:
            {action:'template',project:edit.project.trim(),amount:Number(edit.amount),id:edit.id};
        run({...body,child,serial:edit.serial},()=>{setSheet('manage');setEdit(null);});
    }
    function startEdit(t) {
        setEdit({...t,serial:state.serial});setSheet('edit');setError('');
    }
    const feedback=error && <p role="alert" className="gc-error">{error}</p>;
    return <div ref={top} className="gold-claims" data-testid="child-claims">
        <div className="gc-balance">
            {pet || <span className="text-3xl">💰</span>}
            <div className="flex-1"><small>我的金元宝</small><b>{gold(totalGold)} <span className="text-xs">元宝</span></b></div>
            <div className="text-right"><button type="button" onClick={openLedger}>金元宝明细 ›</button>
                {pending.length>0 && <small>{pending.length} 笔待确认</small>}</div>
        </div>
        {!code && <div className="gc-note">请先在设置中连接家庭同步，再向家长申领。</div>}
        {sent && <div className={'gc-note '+(receipt?.status||'')} role="status">
            {receipt?.status==='paid'?<button onClick={openLedger}>+{gold(receipt.actual)} 元宝已到账 · 查看明细 ›</button>:
             receipt?.status==='pending'?'已提交，等待家长确认'+(sent.save?' · 已保存模板':''):
             receipt?labels[receipt.status]:'已提交，正在同步记录'}
            {receipt?.message && <p>{receipt.by}说「{receipt.message}」</p>}
        </div>}
        <div className="gc-bar"><h3>常用模板</h3><button className="gc-link" type="button" onClick={()=>setSheet('manage')}>管理模板 ›</button></div>
        <div className="gc-chips">
            {templates.slice(0,4).map(t=><button type="button" key={t.id} aria-pressed={t===match} onClick={()=>useTemplate(t)}>
                <span className="truncate">{t.project}</span><b>{gold(t.amount)}</b>
            </button>)}
            {!templates.length && <small>提交时勾选保存，下次点一下就能填好。</small>}
        </div>
        <form onSubmit={e=>{e.preventDefault();submit();}}>
            <fieldset disabled={busy}>
                <div className="gc-fields">
                    <label>申领项目<input required maxLength="50" placeholder="写下你完成的事情" value={form.project}
                        onChange={e=>change({project:e.target.value,...(templates.some(t=>sameProject(t.project,e.target.value))?{save:false}:{})})}/></label>
                    <label>完成日期<input required type="date" max={getLocalDateKey()} value={form.complete} onChange={e=>change({complete:e.target.value})}/></label>
                </div>
                <label htmlFor="gc-amount">申领数量</label>
                <div className="gc-amount">
                    <input id="gc-amount" inputMode="numeric" placeholder="输入元宝数" maxLength="6" value={form.amount} onChange={e=>change({amount:e.target.value})}/>
                    <div className="gc-chips">{[20,50,100,200].map(n=><button type="button" key={n} aria-pressed={Number(form.amount)===n} onClick={()=>change({amount:String(n)})}>{n}</button>)}</div>
                </div>
                {form.amount && !valid(form.amount) && <p className="gc-error">请输入 1 至 50,000 之间的整数元宝。</p>}
                <label>补充说明 <small className="inline!">选填</small><textarea rows="2" value={form.note} maxLength="240"
                    placeholder="可以告诉家长，你是怎么完成的" onChange={e=>change({note:e.target.value})}/></label>
                <label className="gc-save"><input type="checkbox" checked={same||form.save} disabled={same} onChange={e=>change({save:e.target.checked})}/>
                    {same?'已保存为常用模板':match?'同时更新模板的默认金额':'同时保存为常用模板'}</label>
                {!sheet && feedback}
                <button type="submit" className="gc-primary" disabled={!canSubmit}>
                    {busy?'正在确认…':valid(form.amount)?'提交申领 · '+gold(Number(form.amount))+' 元宝':'提交申领'}
                </button>
            </fieldset>
        </form>
        <div className="gc-bar gc-history"><h3>我的申领记录</h3><button className="gc-link" onClick={()=>{setFilter('all');setSheet('records');}}>查看全部 ›</button></div>
        <ClaimRows list={records.slice(0,3)} onOpen={open}/>
        {sheet==='records' && <Sheet title="我的申领记录" onClose={close}>
            <div className="gc-chips">{Object.entries({all:'全部',...labels}).map(([key,value])=>
                <button key={key} onClick={()=>setFilter(key)} aria-pressed={key===filter}>{value}</button>)}</div>
            <ClaimRows list={records.filter(r=>filter==='all'||r.status===filter)} onOpen={open}/>
        </Sheet>}
        {sheet==='detail' && current && <Sheet title="申领详情" onClose={close}>
            <ClaimDetails item={current}>
                {current.status==='pending'?<button className="gc-outline" onClick={()=>setSheet('withdraw')}>撤回这笔申领</button>:
                <button className="gc-primary" onClick={()=>{
                    useTemplate({...current,amount:current.requested});
                    if(current.status!=='paid')change({note:current.note,complete:current.complete});
                }}>{current.status==='paid'?'再申领一次':'修改后重新申领'}</button>}
            </ClaimDetails>
        </Sheet>}
        {sheet==='withdraw' && <Sheet title="撤回这笔申领？" onClose={close}>
            <p>撤回后，家长将无法发放这笔奖励。</p>{feedback}
            <button className="gc-primary" disabled={busy} onClick={()=>run({action:'withdraw',id:selected,child},()=>setSheet(''))}>确认撤回</button>
        </Sheet>}
        {sheet==='duplicate' && <Sheet title="是否再次申领？" onClose={close}>
            <p>这天已有 {duplicates.length} 笔「{form.project}」的申领。只有另一次完成的事项才需要再提交。</p>{feedback}
            <button className="gc-primary" disabled={busy} onClick={()=>submit(true)}>确认是另一次</button>
        </Sheet>}
        {sheet==='manage' && <Sheet title="管理常用模板" onClose={close}>
            {templates.map(t=><div className="gc-row" key={t.id}>
                <button className="flex-1 text-left min-w-0" onClick={()=>useTemplate(t)}>{t.project}<small>{gold(t.amount)} 元宝</small></button>
                <button className="gc-link" onClick={()=>startEdit(t)}>编辑</button>
                <button className="text-rose-600" onClick={()=>{setEdit({...t,serial:state.serial});setSheet('delete');}}>删除</button>
            </div>)}
            <button className="gc-outline" disabled={!code||busy} onClick={()=>startEdit({id:null,project:'',amount:''})}>＋ 新建模板</button>
        </Sheet>}
        {sheet==='edit' && <Sheet title={edit.id?'编辑模板':'新建模板'} onClose={close}>
            <label>申领项目<input maxLength="50" value={edit.project} onChange={e=>setEdit({...edit,project:e.target.value})}/></label>
            <label>默认数量<input inputMode="numeric" value={edit.amount} onChange={e=>setEdit({...edit,amount:e.target.value})}/></label>
            {feedback}
            <button className="gc-primary" onClick={()=>templateSave()} disabled={busy||!edit.project.trim()||!valid(edit.amount)}>保存模板</button>
        </Sheet>}
        {sheet==='delete' && <Sheet title="删除常用模板？" onClose={close}>
            <p>删除「{edit.project}」后，原有申领记录仍可查看。</p>{feedback}
            <button className="gc-primary" disabled={busy} onClick={()=>templateSave(true)}>删除模板</button>
        </Sheet>}
    </div>;
}
