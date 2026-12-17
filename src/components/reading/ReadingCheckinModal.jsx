import React, { useState, useRef } from 'react';
import { BookOpen, XIcon, Trophy } from '../icons';
import { bookTitle, isReadToday, needsArchiveReview, progressChange, readingAward, readingMeter } from '../../../shared/reading.js';

const prompts = { pages: '今天读到第几页？', chapters: '今天读完第几章？', duration: '这次阅读了多少分钟？', count: '这次读完了多少本？' };

export function ReadingCheckinModal({ task, records, today, onClose, onSaveProgress, onShelveBook, onOpenPavilion, onArchiveExisting }) {
  const [input, setInput] = useState('');
  const [note, setNote] = useState('');
  const [finish, setFinish] = useState(false);
  const submitted = useRef(false);
  if (!task) return null;

  const cfg = task.readingConfig || {};
  const { mode, total, cur, cumulative, unit } = readingMeter(cfg, records, today);
  const { reward, overdue } = readingAward(task, today);
  const { valid, increment, finished } = progressChange(task, input, finish);
  const duration = mode === 'duration';
  const additive = duration || mode === 'count';
  const min = additive ? 1 : cur + 1;
  const max = duration ? 1440 : mode === 'count' ? total - cur : total;
  const preview = cur + (valid ? increment : 0);
  const pct = Math.min(100, Math.floor(preview * 100 / total));
  const checked = isReadToday(task, records, today);
  const title = bookTitle(task);

  function submit(e) {
    e.preventDefault();
    if (!valid || submitted.current) return;
    submitted.current = true;
    if (onSaveProgress({ snapshot: task, input, finish, note: note.trim() }) === false) {
      submitted.current = false;
      return;
    }
    onClose();
  }

  function pause() {
    const msg = '暂停《' + title + '》并移入待续书架？将保留已保存的进度 ' + cumulative + ' ' + unit + '。';
    if (!window.confirm(msg + (input || note ? '本次未提交的内容不会保存。' : ''))) return;
    if (onShelveBook(task) === false) return;
    onClose();
  }

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/60 p-3 backdrop-blur-sm">
      <div role="dialog" aria-modal="true" aria-label="记录伴读" className="w-full max-w-md overflow-y-auto rounded-3xl bg-white text-slate-800 shadow-2xl" style={{maxHeight:'92dvh'}}>
        <header className="flex items-center gap-3 bg-gradient-to-r from-amber-500 to-orange-600 px-5 py-4 text-white">
          <span className="text-2xl">{cfg.coverEmoji || '📖'}</span>
          <div className="min-w-0 flex-1">
            <h3 className="break-words text-lg font-black">{title}</h3>
            {cfg.author && <p className="text-xs">{cfg.author}</p>}
          </div>
          <button type="button" aria-label="关闭" onClick={onClose} className="grid size-9 shrink-0 place-items-center rounded-full bg-white/20"><XIcon className="size-5" /></button>
        </header>
        {needsArchiveReview(task) ? (
          <div className="space-y-4 p-5">
            <h4 className="font-bold">请核对这本书的旧进度</h4>
            <p className="text-sm leading-6">已记录 {cur} {unit}，目标为 {total} {unit}。确认已读完后可以直接归档，保留原有记录，不补发打卡或完读奖励。目标有误可到任务设置中调整。</p>
            <button type="button" className="w-full rounded-xl bg-amber-400 p-3 font-bold text-amber-950" onClick={() => {
              if (onArchiveExisting(task) !== false) onClose();
            }}>确认已读完，只归档</button>
            <button type="button" onClick={onClose} className="w-full py-2 text-sm">暂不处理</button>
          </div>
        ) : <form onSubmit={submit} className="space-y-4 p-4 sm:p-6">
          <div className="space-y-2 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs font-semibold text-amber-900">
            <div className="flex justify-between">
              <span>{duration ? '今日阅读' : '阅读进度'} {preview} / {total} {unit}</span><span>{pct}%</span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-amber-100">
              <div className="h-full rounded-full bg-gradient-to-r from-amber-400 to-orange-500" style={{width: pct + '%'}} />
            </div>
            <p>{duration ? '累计已读 ' + cumulative + ' 分钟，达到每日目标后仍可继续阅读。' :
              '已记录 ' + cur + ' ' + unit + (valid ? ' · 本次增加 ' + increment + ' ' + unit : '')}</p>
          </div>
          <label className="block text-sm font-bold">{prompts[mode]}
            <input type="number" inputMode="numeric" min={min} max={max} required autoFocus
              value={input} onChange={e => setInput(e.target.value)} placeholder={min + ' – ' + max + ' ' + unit}
              className="mt-2 w-full rounded-2xl border-2 border-amber-300 bg-white px-4 py-3 text-center text-xl font-bold focus:outline-amber-500" />
          </label>
          {input && !valid && <p role="alert" className="text-xs font-semibold text-rose-700">请输入 {min} 至 {max} 之间的整数。</p>}
          {duration && <>
            <div className="flex gap-2">{[15,20,30,45].map(m =>
              <button type="button" key={m} className="min-h-10 flex-1 rounded-xl bg-amber-50 text-sm font-semibold text-amber-900" onClick={() => setInput(String(m))}>{m} 分</button>)}</div>
            <label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" className="size-5 accent-amber-600" checked={finish} onChange={e => setFinish(e.target.checked)} />这次已读完整本书</label>
          </>}
          <label className="block text-sm font-semibold">摘录金句或心得（选填）
            <input type="text" maxLength={80} placeholder="记下打动你的一句话" value={note} onChange={e => setNote(e.target.value)}
              className="mt-2 min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-base font-normal focus:outline-amber-500" />
          </label>
          {finished && <p className="flex items-center gap-2 rounded-xl bg-amber-50 p-3 text-sm font-bold text-amber-900">
            <Trophy className="size-5" />{overdue ? '逾期' : '按期'}完读{reward ? '奖励 +' + reward + ' 金元宝' : ' · 无额外奖励'}
          </p>}
          <p className="text-xs text-slate-600">{checked ? '今天已记录，更新进度不会重复发放打卡奖励。' : '今日首次打卡 +' + (task.reward ?? 3) + ' 金元宝，+3 星星'}</p>
          <button type="submit" disabled={!valid} className="w-full rounded-2xl bg-gradient-to-r from-amber-500 to-orange-600 py-3.5 text-sm font-black text-white shadow-md disabled:opacity-50">
            {finished ? '确认完读并收入藏书架' : checked ? '更新阅读进度' : '完成今日阅读打卡'}
          </button>
          <div className="flex justify-between text-sm font-semibold">
            <button type="button" onClick={pause} className="min-h-10 text-slate-600">暂停阅读</button>
            <button type="button" onClick={onOpenPavilion} className="flex min-h-10 items-center gap-1 text-amber-800"><BookOpen className="size-4" />天工书阁</button>
          </div>
        </form>}
      </div>
    </div>
  );
}
export default ReadingCheckinModal;
