import { bookTitle, readingAward, isReadToday, isActiveReading, readingMeter, isReading, needsArchiveReview } from '../../../shared/reading.js';
import React, { useState, useMemo, useCallback, useRef, useEffect, useContext } from 'react';
import { TaskCard } from './TaskCard.jsx';
import { PerformanceContext } from '../../context/PerformanceContext';
import { 
  ChevronDown, 
  ChevronUp, 
  ChevronLeft, 
  ChevronRight, 
  Plus, 
  Trophy, 
  Target, 
  Sparkles, 
  CheckCircle2, 
  Coins, 
  SortDesc,
  Flame,
  Clipboard,
  BookOpen
} from '../icons.jsx';
import { getLocalDateKey } from '../../utils/date.js';
import { getCheckinSessionCount, getTaskTotalSessions } from '../../utils/checkin.js';


function ReadingRow({ task, today, record, onOpen }) {
  const cfg = task.readingConfig || {};
  const { mode, total, cur, unit, pct } = readingMeter(cfg, record, today);
  const { deadline, overdue, reward } = readingAward(task, today);
  const checked = isReadToday(task, record, today);
  const daily = mode === 'duration';
  const days = Math.max(1, Math.ceil((Date.parse(deadline) - Date.parse(today)) / 86400000));
  const review = needsArchiveReview(task);
  const hint = review ? '旧进度已达目标' : daily ? '累计 ' + (cfg.currentProgress ?? 0) + ' 分钟' :
    overdue ? '剩余 ' + (total - cur) + ' ' + unit : '建议每天 ' + Math.ceil((total - cur) / days) + ' ' + unit;
  return (
    <article aria-label={bookTitle(task)} className="grid min-w-0 items-center gap-3 rounded-xl border border-amber-200/70 bg-gradient-to-r from-amber-50 to-white px-7 py-3 text-slate-800 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)_auto] sm:gap-5 sm:p-4">
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex h-14 w-11 shrink-0 items-center justify-center rounded-r-lg rounded-l-sm border-l-4 border-amber-600 bg-gradient-to-r from-amber-200 to-amber-100 text-2xl shadow-sm" aria-hidden="true">{cfg.coverEmoji || '📖'}</span>
        <div className="min-w-0">
          <h4 className="break-words font-bold leading-snug">{bookTitle(task)}</h4>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
            {cfg.author && <span className="max-w-full truncate">{cfg.author}</span>}
            <span className="whitespace-nowrap">{review ? '待核对' : overdue ? '续读中' : deadline.slice(5).replace('-', '/') + ' 到期'}</span>
            {!review && <span className="whitespace-nowrap font-medium text-amber-800">完读 +{reward} 元宝</span>}
          </p>
        </div>
      </div>
      <div className="grid gap-1.5 text-xs">
        <div className="flex items-center justify-between font-semibold">
          <span>{daily ? '今日阅读' : '阅读进度'} {cur} / {total} {unit}</span>
          <span className="font-bold text-amber-800">{pct}%</span>
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-amber-100">
          <div className="h-full rounded-full bg-gradient-to-r from-amber-400 to-orange-500" style={{width:pct+'%'}} />
        </div>
        <div className="flex justify-between text-slate-600"><span>{hint}</span>
          <span className={checked ? 'font-semibold text-emerald-700' : ''}>{checked ? '今日已读' : '今日未读'}</span>
        </div>
      </div>
      <button type="button" onClick={() => onOpen(task)}
        className={`inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl px-4 text-sm font-bold ${checked ? 'border border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100' : 'bg-amber-400 text-amber-950 hover:bg-amber-300'}`}>
        <BookOpen className="size-4" />{review ? '核对旧进度' : checked ? '更新阅读进度' : '记录今日阅读进度'}
      </button>
    </article>
  );
}

// 单个分类的泳道轨道子组件
const CategoryTrack = ({
  categoryKey,
  title,
  subtitle,
  icon,
  accent,
  tasks,
  checkins,
  activeChild,
  globalDates,
  theme,
  inventory,
  onUseSkipCard,
  equippedGear,
  onEarlyComplete,
  onOpenQuickCheckin,
  onOpenPavilion, onAddBook, readingNotice, onViewArchive, onDismissNotice,
  isExpanded,
  onToggleExpand,
  hasBgEffect,
  todayStr,
  boardShade = 'light'
}) => {
  const { isLowPerf } = useContext(PerformanceContext);
  const trackRef = useRef(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  // 1. 统计当前分类的关键数据指标（用于收起态与头部状态条）
  const stats = useMemo(() => {
    if (!tasks || tasks.length === 0) {
      return { total: 0, done: 0, percent: 0, earnedCoins: 0, potentialCoins: 0, note: '暂无任务' };
    }

    const total = tasks.length;

    if (categoryKey === 'daily_must') {
      // 每日必做：统计今日完成项
      let done = 0;
      let earnedCoins = 0;
      let potentialCoins = 0;

      tasks.forEach(t => {
        const record = checkins[activeChild]?.[t.id] || {};
        const isDoneToday = (t.multiCheckin ? getCheckinSessionCount(record, todayStr) > 0 : !!record[todayStr]) || t.earlyCompleted;
        potentialCoins += (t.reward || 0);
        if (isDoneToday) {
          done += 1;
          earnedCoins += (t.reward || 0);
        }
      });

      const percent = Math.round((done / total) * 100);
      return {
        total,
        done,
        percent,
        earnedCoins,
        potentialCoins,
        isAllDone: done === total,
        remain: total - done
      };
    }

    if (categoryKey === 'weekly_optional') {
      // 每周选做：统计本周范围打卡
      const d = new Date();
      const day = d.getDay();
      const mondayOffset = day === 0 ? -6 : 1 - day;
      const weekStart = getLocalDateKey(mondayOffset);
      const weekEnd = getLocalDateKey(mondayOffset + 6);

      let targetMetCount = 0;
      let totalDoneSessions = 0;
      let totalTargetSessions = 0;
      let todayDoneCount = 0;

      tasks.forEach(t => {
        const record = checkins[activeChild]?.[t.id] || {};
        const weekDone = Object.keys(record).filter(dt => dt >= weekStart && dt <= weekEnd).length;
        const target = (t.weeklyTargetCount ?? 3);
        totalDoneSessions += weekDone;
        totalTargetSessions += target;
        if (weekDone >= target || t.earlyCompleted) {
          targetMetCount += 1;
        }
        if (record[todayStr]) {
          todayDoneCount += 1;
        }
      });

      const percent = totalTargetSessions > 0 ? Math.min(100, Math.round((totalDoneSessions / totalTargetSessions) * 100)) : 0;
      return {
        total,
        done: targetMetCount,
        percent,
        totalDoneSessions,
        totalTargetSessions,
        isAllDone: targetMetCount === total,
        todayDoneCount
      };
    }

    if (categoryKey === 'reading') {
      const doneToday = tasks.filter(t => isReadToday(t, checkins[activeChild]?.[t.id], todayStr)).length;
      const percent = Math.floor(tasks.reduce((sum, t) =>
        sum + readingMeter(t.readingConfig, checkins[activeChild]?.[t.id], todayStr).pct, 0) / total);
      return {
        total,
        done: doneToday,
        percent,
        isAllDone: doneToday === total,
        remain: total - doneToday
      };
    }

    // 按总次数目标的长期任务
    let completedCount = 0;
    let nearestCandidate = null;

    tasks.forEach(t => {
      const record = checkins[activeChild]?.[t.id] || {};
      const current = Object.keys(record).length;
      const target = t.targetCount || 1;
      const isCompleted = current >= target || t.earlyCompleted;
      const progress = Math.min(100, Math.round((current / target) * 100));

      if (isCompleted) {
        completedCount += 1;
      } else {
        if (!nearestCandidate || progress > nearestCandidate.progress) {
          nearestCandidate = { name: t.name, progress, remain: Math.max(0, target - current) };
        }
      }
    });

    return {
      total,
      done: completedCount,
      percent: Math.round((completedCount / total) * 100),
      isAllDone: completedCount === total,
      nearest: nearestCandidate
    };
  }, [categoryKey, tasks, checkins, activeChild, todayStr]);

  // 2. 智能优先级排序：展开泳道时，未完成或最需要操作的任务排在最左侧
  const prioritizedTasks = useMemo(() => {
    if (!tasks || tasks.length <= 1) return tasks || [];

    const list = [...tasks];
    if (categoryKey === 'daily_must') {
      return list.sort((a, b) => {
        const recA = checkins[activeChild]?.[a.id] || {};
        const recB = checkins[activeChild]?.[b.id] || {};
        const doneA = (a.multiCheckin ? getCheckinSessionCount(recA, todayStr) > 0 : !!recA[todayStr]) || a.earlyCompleted ? 1 : 0;
        const doneB = (b.multiCheckin ? getCheckinSessionCount(recB, todayStr) > 0 : !!recB[todayStr]) || b.earlyCompleted ? 1 : 0;
        return doneA - doneB; // 未完成在前
      });
    }

    if (categoryKey === 'weekly_optional') {
      const d = new Date();
      const day = d.getDay();
      const mondayOffset = day === 0 ? -6 : 1 - day;
      const weekStart = getLocalDateKey(mondayOffset);
      const weekEnd = getLocalDateKey(mondayOffset + 6);

      return list.sort((a, b) => {
        const recA = checkins[activeChild]?.[a.id] || {};
        const recB = checkins[activeChild]?.[b.id] || {};
        const weekDoneA = Object.keys(recA).filter(dt => dt >= weekStart && dt <= weekEnd).length;
        const weekDoneB = Object.keys(recB).filter(dt => dt >= weekStart && dt <= weekEnd).length;
        const targetA = a.weeklyTargetCount ?? 3;
        const targetB = b.weeklyTargetCount ?? 3;
        const metA = (weekDoneA >= targetA || a.earlyCompleted) ? 1 : 0;
        const metB = (weekDoneB >= targetB || b.earlyCompleted) ? 1 : 0;
        if (metA !== metB) return metA - metB;
        // 未打卡的在前
        const todayA = recA[todayStr] ? 1 : 0;
        const todayB = recB[todayStr] ? 1 : 0;
        return todayA - todayB;
      });
    }

    if (categoryKey === 'count') {
      return list.sort((a, b) => {
        const recA = checkins[activeChild]?.[a.id] || {};
        const recB = checkins[activeChild]?.[b.id] || {};
        const isDoneA = (Object.keys(recA).length >= (a.targetCount || 1) || a.earlyCompleted) ? 1 : 0;
        const isDoneB = (Object.keys(recB).length >= (b.targetCount || 1) || b.earlyCompleted) ? 1 : 0;
        if (isDoneA !== isDoneB) return isDoneA - isDoneB;
        // 未完赛的按进度从高到低（最接近完赛的排在最前）
        const progA = Object.keys(recA).length / (a.targetCount || 1);
        const progB = Object.keys(recB).length / (b.targetCount || 1);
        return progB - progA;
      });
    }

    if (categoryKey === 'reading') {
      return list.sort((a, b) => {
        const doneA = Number(isReadToday(a, checkins[activeChild]?.[a.id], todayStr));
        const doneB = Number(isReadToday(b, checkins[activeChild]?.[b.id], todayStr));
        return doneA - doneB;
      });
    }

    return list;
  }, [categoryKey, tasks, checkins, activeChild, todayStr]);

  // 3. 监听滚动状态更新左右导航按键可用性
  const updateScrollState = useCallback(() => {
    const el = trackRef.current;
    if (!el) return;
    setCanScrollLeft(el.scrollLeft > 6);
    setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 6);
  }, []);

  useEffect(() => {
    const el = trackRef.current;
    if (!el || !isExpanded) return;

    updateScrollState();
    el.addEventListener('scroll', updateScrollState, { passive: true });
    window.addEventListener('resize', updateScrollState, { passive: true });

    // 鼠标滚轮在卡片区域横向平滑滚动（桌面端高级体验）
    const onWheel = (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && el.scrollWidth > el.clientWidth) {
        const atLeft = el.scrollLeft <= 0 && e.deltaY < 0;
        const atRight = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1 && e.deltaY > 0;
        if (!atLeft && !atRight) {
          e.preventDefault();
          el.scrollLeft += e.deltaY;
        }
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });

    return () => {
      el.removeEventListener('scroll', updateScrollState);
      window.removeEventListener('resize', updateScrollState);
      el.removeEventListener('wheel', onWheel);
    };
  }, [isExpanded, updateScrollState, prioritizedTasks.length]);

  // 左右翻页微动
  const handleScroll = (direction) => {
    const el = trackRef.current;
    if (!el) return;
    const scrollAmount = 320; // 对应单张卡片宽度 + gap
    el.scrollBy({
      left: direction === 'left' ? -scrollAmount : scrollAmount,
      behavior: 'smooth'
    });
  };

  // 4. CSS 硬件级 Alpha 遮罩（业内真正无色透明渐隐，随滚动状态自适应边缘消融；低性能模式下直出避免旧显卡渲染穿透）
  const maskStyle = useMemo(() => {
    if (isLowPerf) return {};
    if (!canScrollLeft && !canScrollRight) {
      return {};
    }
    const leftFade = canScrollLeft ? 'transparent, black 36px' : 'black 0px';
    const rightFade = canScrollRight ? 'black calc(100% - 36px), transparent 100%' : 'black 100%';
    const gradient = `linear-gradient(to right, ${leftFade}, ${rightFade})`;
    return {
      maskImage: gradient,
      WebkitMaskImage: gradient
    };
  }, [canScrollLeft, canScrollRight, isLowPerf]);

  const reading = categoryKey === 'reading';
  if (!reading && !tasks?.length) return null;
  const dark = hasBgEffect || boardShade === 'dark';

  return (
    <div className={`rounded-2xl transition-all duration-300 border relative ${
      hasBgEffect 
        ? (boardShade === 'light'
            ? (isLowPerf ? 'bg-slate-800/80 border-slate-600 shadow-sm text-white' : 'bg-white/20 backdrop-blur-md border-white/20 shadow-sm text-white')
            : (isLowPerf ? 'bg-slate-900 border-slate-700 shadow-md text-white' : 'bg-slate-900/50 backdrop-blur-md border-white/20 shadow-sm text-white')) 
        : (boardShade === 'light'
            ? (isLowPerf ? 'bg-white border-gray-200 shadow-sm' : 'bg-white/80 backdrop-blur-sm border-gray-100 shadow-sm hover:shadow-md')
            : (isLowPerf ? 'bg-slate-900 border-slate-700 shadow-md text-white' : 'bg-slate-900/90 backdrop-blur-md border-slate-700 shadow-md text-white'))
    }`}>
      {reading ? (
        <section aria-label="伴读书阁专栏" className="px-3 sm:px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="flex flex-1 min-w-[155px] items-center gap-2.5">
              <span className="grid size-9 shrink-0 place-items-center rounded-xl" style={{ background: accent.iconBg }}>{icon}</span>
              <div>
                <h3 className={`text-sm font-extrabold tracking-tight ${dark ? 'text-white' : 'text-gray-800'}`}>{title}</h3>
                <p className={`text-[11px] font-medium ${dark ? 'text-white/80' : 'text-slate-600'}`}>
                  {tasks.length ? '今日已读 ' + stats.done + '/' + stats.total + ' 本' : '暂无在读书目'}
                  {!!tasks.length && <span className="hidden md:inline"> · 平均进度 {stats.percent}%</span>}
                </p>
              </div>
            </div>
            <div className="flex w-full items-center gap-2 sm:w-auto">
              <button type="button" onClick={onOpenPavilion} title="天工书阁 · 伴读与藏书殿堂"
                aria-label="天工书阁 · 伴读与藏书殿堂"
                className={`inline-flex flex-1 sm:flex-none min-h-10 items-center justify-center gap-1 rounded-xl border px-2.5 sm:px-3 text-xs font-bold whitespace-nowrap ${dark ? 'border-white/30 bg-white/10 text-white hover:bg-white/20' : 'border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100'}`}>
                <BookOpen className="size-4" />天工书阁<ChevronRight className="size-3.5" />
              </button>
              <button type="button" onClick={onAddBook}
                className="inline-flex min-h-10 flex-1 sm:flex-none items-center justify-center gap-1 rounded-xl bg-amber-400 hover:bg-amber-300 px-2.5 sm:px-3 text-xs font-bold text-amber-950 whitespace-nowrap shadow-xs">
                <Plus className="size-4" />新增书目
              </button>
              {!!tasks.length && <button type="button" onClick={onToggleExpand} aria-expanded={isExpanded}
                aria-label={isExpanded ? '收起在读书目' : '展开在读书目'}
                className={`flex min-h-10 min-w-9 items-center justify-center gap-1 rounded-xl text-xs font-bold ${dark ? 'text-white hover:bg-white/15' : 'text-gray-700 hover:bg-gray-100'}`}>
                <span className="hidden sm:block">{isExpanded ? '收起' : '展开'}</span>
                <ChevronDown className={`size-4 ${isExpanded ? 'rotate-180' : ''}`} />
              </button>}
            </div>
          </div>
          {readingNotice && <div role="status" className="mt-2 flex items-center gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-950">
            <Trophy className="size-4 shrink-0 text-amber-700" />
            <span className="min-w-0 flex-1 break-words">《{readingNotice.title}》已收入藏书架{readingNotice.reward > 0 ? ' · 完读奖励 +' + readingNotice.reward + ' 金元宝' : ''}</span>
            <button type="button" className="shrink-0 py-2 text-amber-800 underline underline-offset-4" onClick={onViewArchive}>查看藏书</button>
            <button type="button" className="px-1 text-lg" aria-label="关闭完读提示" onClick={onDismissNotice}>×</button>
          </div>}
        </section>
      ) : (
      <div 
        onClick={onToggleExpand}
        className={`px-4 py-3 cursor-pointer flex flex-wrap items-center justify-between gap-3 select-none transition-colors rounded-2xl group ${
          hasBgEffect 
            ? (isLowPerf ? 'hover:bg-slate-800/60' : 'hover:bg-white/10') 
            : (isLowPerf ? 'hover:bg-gray-50' : 'hover:bg-black/[0.02]')
        }`}
      >
        {/* 左侧：分类标题与核心标识 */}
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl flex items-center justify-center text-base shadow-sm shrink-0" style={{ background: accent.iconBg }}>
            {icon}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h3 className={`text-sm font-extrabold tracking-tight flex items-center gap-1 ${
                hasBgEffect ? 'text-white drop-shadow-xs' : 'text-gray-800'
              }`}>
                {title}
              </h3>
              <span className={`text-[11px] font-medium ${
                hasBgEffect ? 'text-white/60' : 'text-gray-400'
              }`}>
                · {tasks.length} 项
              </span>
            </div>
            {subtitle && (
              <p className={`text-[11px] font-medium truncate hidden sm:block ${
                hasBgEffect ? 'text-white/60' : 'text-gray-400'
              }`}>
                {subtitle}
              </p>
            )}
          </div>
        </div>

        {/* 中间与右侧：彻底去框化的数据指标与展开操作 */}
        <div className="flex items-center gap-3 sm:gap-4 flex-wrap">
          {categoryKey === 'daily_must' && (
            <>
              {/* 今日完成度裸轨进度 */}
              <div className="flex items-center gap-2">
                <span className={`text-xs font-bold ${
                  hasBgEffect ? 'text-white drop-shadow-xs' : 'text-gray-700'
                }`}>
                  {stats.done}/{stats.total}
                </span>
                <div className={`w-14 sm:w-18 h-1.5 rounded-full overflow-hidden ${
                  hasBgEffect ? 'bg-white/20' : 'bg-gray-200'
                }`}>
                  <div 
                    className="h-full rounded-full transition-all duration-500" 
                    style={{ 
                      width: `${stats.percent}%`, 
                      background: accent.bar 
                    }}
                  />
                </div>
                <span className={`text-[10px] font-semibold ${
                  hasBgEffect ? 'text-white/70' : 'text-gray-400'
                }`}>
                  {stats.percent}%
                </span>
              </div>

              {/* 收益预估（纯文本+图标，去气泡框） */}
              <div className="hidden md:flex items-center gap-1 text-[11px] font-bold">
                <Coins className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span className={hasBgEffect ? 'text-amber-200 drop-shadow-xs' : 'text-amber-600'}>
                  +{stats.earnedCoins}
                </span>
                <span className={`font-normal ${hasBgEffect ? 'text-white/50' : 'text-gray-400'}`}>
                  / +{stats.potentialCoins} 金币
                </span>
              </div>

              {/* 达标状态（去气泡框，极简状态指示） */}
              {stats.isAllDone ? (
                <span className={`inline-flex items-center gap-1 text-[11px] font-bold ${
                  hasBgEffect ? 'text-emerald-300 drop-shadow-xs' : 'text-emerald-600'
                }`}>
                  <CheckCircle2 className="w-3.5 h-3.5" /> 今日全达标
                </span>
              ) : (
                <span className={`inline-flex items-center gap-1.5 text-[11px] font-bold ${
                  hasBgEffect ? 'text-rose-300' : 'text-rose-500'
                }`}>
                  <span className="w-1.5 h-1.5 rounded-full bg-rose-500 animate-pulse" />
                  待打卡 {stats.remain} 项
                </span>
              )}
            </>
          )}

          {categoryKey === 'weekly_optional' && (
            <>
              {/* 本周打卡统计（去气泡框，裸轨进度） */}
              <div className="flex items-center gap-2">
                <span className={`text-xs font-bold ${
                  hasBgEffect ? 'text-sky-300 drop-shadow-xs' : 'text-sky-700'
                }`}>
                  本周已打 {stats.totalDoneSessions} 次
                </span>
                <div className={`w-14 sm:w-18 h-1.5 rounded-full overflow-hidden ${
                  hasBgEffect ? 'bg-white/20' : 'bg-gray-200'
                }`}>
                  <div 
                    className="h-full rounded-full transition-all duration-500" 
                    style={{ 
                      width: `${stats.percent}%`, 
                      background: accent.bar 
                    }}
                  />
                </div>
              </div>

              {/* 达标情况（去气泡框） */}
              {stats.isAllDone ? (
                <span className={`inline-flex items-center gap-1 text-[11px] font-bold ${
                  hasBgEffect ? 'text-teal-300 drop-shadow-xs' : 'text-teal-600'
                }`}>
                  <CheckCircle2 className="w-3.5 h-3.5" /> 本周全达标
                </span>
              ) : (
                <span className={`inline-flex items-center gap-1 text-[11px] font-semibold ${
                  hasBgEffect ? 'text-white/80' : 'text-sky-600'
                }`}>
                  {stats.done}/{stats.total} 项达标
                </span>
              )}
            </>
          )}


          {categoryKey === 'count' && (
            <>
              {stats.nearest ? (
                <div className={`hidden sm:flex items-center gap-1 text-[11px] font-medium ${
                  hasBgEffect ? 'text-white/70' : 'text-slate-600'
                }`}>
                  <span className={hasBgEffect ? 'text-white/40' : 'text-gray-400'}>最近达成:</span>
                  <span className={`font-bold truncate max-w-[120px] ${hasBgEffect ? 'text-white' : 'text-slate-800'}`}>
                    {stats.nearest.name}
                  </span>
                  <span className="font-bold text-indigo-400">({stats.nearest.progress}%)</span>
                </div>
              ) : null}

              {/* 完赛状态（无框图标+文本） */}
              <span className={`inline-flex items-center gap-1 text-[11px] font-bold ${
                stats.isAllDone 
                  ? (hasBgEffect ? 'text-amber-300 drop-shadow-xs' : 'text-amber-600') 
                  : (hasBgEffect ? 'text-indigo-300' : 'text-indigo-600')
              }`}>
                {stats.isAllDone ? (
                  <>
                    <Trophy className="w-3.5 h-3.5 text-amber-400" />
                    <span>全部完赛</span>
                  </>
                ) : `已完赛 ${stats.done}/${stats.total} 项`}
              </span>
            </>
          )}

          {/* 右侧微控与展开指示（彻底去气泡框，轻盈灵动的微动文字） */}
          <div className="flex items-center gap-1.5 ml-1">
            {isExpanded && tasks.length > 2 && (
              <div className="flex items-center gap-1 mr-1" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  onClick={() => handleScroll('left')}
                  disabled={!canScrollLeft}
                  className={`w-6 h-6 rounded-lg flex items-center justify-center transition-all ${
                    canScrollLeft 
                      ? (hasBgEffect 
                          ? 'bg-white/15 hover:bg-white/25 text-white active:scale-95' 
                          : 'hover:bg-black/5 text-gray-700 active:scale-95') 
                      : 'opacity-20 text-gray-400 cursor-not-allowed'
                  }`}
                  title="向左滚动"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => handleScroll('right')}
                  disabled={!canScrollRight}
                  className={`w-6 h-6 rounded-lg flex items-center justify-center transition-all ${
                    canScrollRight 
                      ? (hasBgEffect 
                          ? 'bg-white/15 hover:bg-white/25 text-white active:scale-95' 
                          : 'hover:bg-black/5 text-gray-700 active:scale-95') 
                      : 'opacity-20 text-gray-400 cursor-not-allowed'
                  }`}
                  title="向右滚动"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* 展开/收起：高对比度可点击实体按键，带数量提示与动效箭头 */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleExpand();
              }}
              className={`inline-flex items-center gap-1.5 text-xs font-bold px-2.5 py-1 rounded-lg border transition-all cursor-pointer ${
                hasBgEffect
                  ? (isExpanded 
                      ? (isLowPerf ? 'bg-slate-800 border-slate-600 text-white' : 'bg-white/20 border-white/30 text-white')
                      : (isLowPerf ? 'bg-amber-500/20 border-amber-500/40 text-amber-300 hover:bg-amber-500/30' : 'bg-white/10 hover:bg-white/20 border-white/20 text-white'))
                  : (isExpanded
                      ? 'bg-gray-100 border-gray-200 text-gray-800'
                      : 'bg-amber-50 hover:bg-amber-100 border-amber-200 text-amber-700')
              }`}
            >
              <span>{isExpanded ? '收起' : (categoryKey === 'daily_must' && stats.remain > 0 ? `展开 (${stats.remain}项待办)` : '展开')}</span>
              <ChevronDown className={`w-3.5 h-3.5 transition-transform duration-300 ${isExpanded ? 'rotate-180' : ''}`} />
            </button>
          </div>
        </div>
      </div>)}

      {/* 展开态：横向卡片跑道泳道（固定高度，绝对不垂挂堆叠撑爆页面） */}
      {reading && isExpanded && tasks.length > 0 && (
        <div className="grid gap-2 px-3 pb-3 sm:px-4">
          {prioritizedTasks.map(task =>
            <ReadingRow key={task.id} task={task} today={todayStr} record={checkins[activeChild]?.[task.id]} onOpen={onOpenQuickCheckin} />
          )}
        </div>
      )}
      {!reading && isExpanded && tasks.length > 0 && (
        <div className={`relative p-3 pt-3 border-t ${
          hasBgEffect ? (isLowPerf ? 'border-slate-700/80' : 'border-white/15') : 'border-gray-100/80'
        }`}>

          {/* 卡片横向滚动轨道 */}
          <div
            ref={trackRef}
            className="flex gap-4 overflow-x-auto py-3 px-2 snap-x scroll-smooth [&::-webkit-scrollbar]:hidden"
            style={{ 
              scrollbarWidth: 'none', 
              msOverflowStyle: 'none',
              ...maskStyle 
            }}
          >
            {prioritizedTasks.map(task => (
              <div 
                key={task.id} 
                className={`w-[305px] min-w-[305px] max-w-[305px] shrink-0 snap-start transition-all duration-300 transform-gpu hover:-translate-y-1.5 hover:scale-[1.01] ${
                  hasBgEffect 
                    ? (isLowPerf ? 'rounded-2xl border border-slate-700 bg-slate-900 shadow-md' : 'rounded-2xl ring-1 ring-white/25 hover:ring-white/50 shadow-sm hover:shadow-xl hover:shadow-black/30') 
                    : 'rounded-2xl hover:shadow-lg'
                }`}
              >
                <TaskCard
                  task={task}
                  checkins={checkins}
                  activeChild={activeChild}
                  globalDates={globalDates}
                  theme={theme}
                  inventory={inventory}
                  onUseSkipCard={onUseSkipCard}
                  equippedGear={equippedGear}
                  onEarlyComplete={onEarlyComplete}
                />
              </div>
            ))}
          </div>

          {/* 底部微型提示与指示器自适应 */}
          <div className={`flex items-center justify-between mt-1 px-2 text-[10px] font-medium transition-colors ${
            hasBgEffect ? 'text-white/55' : 'text-gray-400'
          }`}>
            <span className="flex items-center gap-1.5">
              <span className={`inline-block w-1.5 h-1.5 rounded-full ${
                hasBgEffect ? 'bg-amber-400/80 shadow-[0_0_6px_rgba(251,191,36,0.6)]' : 'bg-gray-300'
              }`} />
              <span>未打卡任务已置前 · 支持滚轮或拖拽平滑滑行</span>
            </span>
            <span className="font-mono">
              共 {prioritizedTasks.length} 项任务
            </span>
          </div>
        </div>
      )}
    </div>
  );
};

// 任务中心顶层数据看板组件
export const TaskDashboardTrack = ({
  tasks,
  checkins,
  activeChild,
  globalDates,
  theme,
  inventory,
  onUseSkipCard,
  equippedGear,
  hasActiveBg,
  onEarlyComplete,
  onOpenSettings,
  onOpenQuickCheckin,
  onOpenPavilion, onAddBook, readingNotice, onViewArchive, onDismissNotice,
  sortBy,
  setSortBy,
  viewMode
}) => {
  const { isLowPerf } = useContext(PerformanceContext);
  const todayStr = getLocalDateKey(0);

  // 习惯类任务定义（通过独立元气悬浮按钮与生活坊面板管理，彻底移出学业长卡片跑道）
  const isHabitTask = (t) => t.frequencyType === 'habit' || (!t.frequencyType && (!!t.isHabit || !!t.habitConfig?.isHabit));
  const isReadingTask = isReading;

  // 分类任务源（将伴读阅读任务与生活习惯彻底独立出来，不与每日必做/每周选做混杂）
  const readingTasks = useMemo(() => {
    return (tasks || []).filter(t => isActiveReading(t, todayStr));
  }, [tasks, todayStr]);

  const dailyMustTasks = useMemo(() => {
    return (tasks || []).filter(t => t.frequencyType === 'daily_must' && !isReadingTask(t) && !isHabitTask(t));
  }, [tasks]);

  const weeklyOptionalTasks = useMemo(() => {
    return (tasks || []).filter(t => t.frequencyType === 'weekly_optional' && !isReadingTask(t) && !isHabitTask(t));
  }, [tasks]);

  const countTasks = useMemo(() => {
    return (tasks || []).filter(t => (!t.frequencyType || t.frequencyType === 'count') && !isReadingTask(t) && !isHabitTask(t));
  }, [tasks]);

  // 折叠状态控制（结合 localStorage 偏好记忆与智能默认）
  const [expandedSections, setExpandedSections] = useState(() => {
    const STORAGE_KEY = 'daka_task_accordion_states';
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        // 核心保护：每日必做和伴读默认优先保障展开，避免用户误触收起后感知为任务丢失
        return {
          reading: parsed.reading !== undefined ? parsed.reading : true,
          daily_must: parsed.daily_must !== undefined ? parsed.daily_must : true,
          weekly_optional: !!parsed.weekly_optional,
          count: !!parsed.count
        };
      }
    } catch {
      // 忽略解析异常
    }

    // 智能默认：伴读专栏与每日必做默认展开，其余默认收起保持紧凑
    return {
      reading: true,
      daily_must: true,
      weekly_optional: false,
      count: false
    };
  });

  // 持久化用户折叠偏好
  const toggleSection = useCallback((key) => {
    setExpandedSections(prev => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        localStorage.setItem('daka_task_accordion_states', JSON.stringify(next));
      } catch {
        // 忽略存储异常
      }
      return next;
    });
  }, []);

  // 一键全部展开 / 全部收起
  const isAllExpanded = expandedSections.daily_must && expandedSections.weekly_optional && expandedSections.count && (readingTasks.length === 0 || expandedSections.reading);
  const toggleAll = useCallback(() => {
    setExpandedSections(() => {
      const targetState = !isAllExpanded;
      const next = {
        reading: targetState,
        daily_must: targetState,
        weekly_optional: targetState,
        count: targetState
      };
      try {
        localStorage.setItem('daka_task_accordion_states', JSON.stringify(next));
      } catch {
        // 忽略异常
      }
      return next;
    });
  }, [isAllExpanded]);

  const hasBgEffect = hasActiveBg !== undefined ? !!hasActiveBg : !!(equippedGear?.[activeChild]?.background);

  // 看板横条深浅底色模式（针对特效背景提供 ☀️透亮玻璃 与 🌙曜黑质感 双模式切换，默认与打卡日历一致的透亮玻璃）
  const [boardShade, setBoardShade] = useState(() => {
    try {
      return localStorage.getItem('daka_task_board_shade') || 'light';
    } catch {
      return 'light';
    }
  });

  const toggleBoardShade = useCallback(() => {
    setBoardShade(prev => {
      const next = prev === 'light' ? 'dark' : 'light';
      try {
        localStorage.setItem('daka_task_board_shade', next);
      } catch {
        // 忽略存储异常
      }
      return next;
    });
  }, []);

  // 全局概览统计计算
  const globalSummary = useMemo(() => {
    const totalDaily = dailyMustTasks.length;
    let doneDaily = 0;
    dailyMustTasks.forEach(t => {
      const record = checkins[activeChild]?.[t.id] || {};
      const isDone = (t.multiCheckin ? getCheckinSessionCount(record, todayStr) > 0 : !!record[todayStr]) || t.earlyCompleted;
      if (isDone) doneDaily += 1;
    });

    return {
      totalDaily,
      doneDaily,
      isDailyAllDone: totalDaily > 0 && doneDaily === totalDaily
    };
  }, [dailyMustTasks, checkins, activeChild, todayStr]);

  return (
    <div className="space-y-4 mb-8 w-full">
      {/* 顶部工具栏：看板指示、深浅模式切换、排序切换、一键全开全关 */}
      <div className={`flex flex-wrap items-center justify-between gap-2.5 text-xs font-bold transition-all duration-300 relative z-10 ${
        hasBgEffect 
          ? (boardShade === 'light'
              ? (isLowPerf ? 'bg-slate-800/80 border border-slate-600 rounded-2xl px-3.5 py-2 shadow-sm text-white' : 'bg-white/20 backdrop-blur-md border border-white/20 rounded-2xl px-3.5 py-2 shadow-sm text-white')
              : (isLowPerf ? 'bg-slate-900 border border-slate-700 rounded-2xl px-3.5 py-2 shadow-lg text-white' : 'bg-slate-900/40 backdrop-blur-md border border-white/20 rounded-2xl px-3.5 py-2 shadow-lg shadow-black/20 text-white')) 
          : (boardShade === 'light'
              ? (isLowPerf ? 'bg-white border border-gray-200 rounded-2xl px-3.5 py-2 shadow-sm text-gray-800' : 'text-gray-500 px-1')
              : (isLowPerf ? 'bg-slate-900 border border-slate-700 rounded-2xl px-3.5 py-2 shadow-sm text-white' : 'bg-slate-900/90 border border-slate-700 rounded-2xl px-3.5 py-2 shadow-sm text-white'))
      }`}>
        {/* 左侧：纯净标题与宏观概览（无独立气泡框，极简自然融合） */}
        <div className="flex items-center gap-2 flex-wrap py-0.5">
          <div className="flex items-center gap-1.5">
            <Clipboard className={`w-4 h-4 shrink-0 ${hasBgEffect ? 'text-amber-300 drop-shadow-xs' : 'text-amber-600'}`} />
            <span className={`text-xs font-extrabold tracking-tight ${
              hasBgEffect ? 'text-white drop-shadow-xs' : 'text-gray-800'
            }`}>
              任务看板
            </span>
          </div>

          {globalSummary.totalDaily > 0 && (
            <div className={`flex items-center gap-1.5 text-xs font-semibold ${
              hasBgEffect
                ? (globalSummary.isDailyAllDone ? 'text-emerald-300 drop-shadow-xs font-bold' : 'text-white/80')
                : (globalSummary.isDailyAllDone ? 'text-emerald-600 font-bold' : 'text-gray-500')
            }`}>
              <span className={hasBgEffect ? 'text-white/30' : 'text-gray-300'}>·</span>
              {globalSummary.isDailyAllDone && (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              )}
              <span>今日必做: {globalSummary.doneDaily}/{globalSummary.totalDaily}</span>
            </div>
          )}
        </div>

        {/* 右侧：深浅模式切换、排序选项与全局折叠切换 */}
        <div className="flex items-center gap-2 flex-wrap">
          {/* 深浅风格切换（常驻可用：装备特效背景时切换 ☀️透亮玻璃/🌙曜黑质感，无背景时切换 ☀️透亮风格/🌙曜黑质感） */}
          <button
            type="button"
            onClick={toggleBoardShade}
            className={`px-2.5 py-1 rounded-lg transition-all text-[11px] font-medium cursor-pointer flex items-center gap-1.5 active:scale-95 ${
              hasBgEffect
                ? (boardShade === 'light'
                    ? (isLowPerf ? 'bg-slate-800 hover:bg-slate-700 text-amber-200 border border-slate-600 shadow-xs' : 'bg-white/20 hover:bg-white/30 text-white border border-white/30 shadow-xs')
                    : (isLowPerf ? 'bg-slate-950 hover:bg-slate-900 text-slate-300 border border-slate-700 shadow-xs' : 'bg-slate-900/60 hover:bg-slate-900/80 text-white/90 border border-white/20 shadow-xs'))
                : (boardShade === 'light'
                    ? 'bg-white hover:bg-gray-50 text-amber-700 border border-gray-200 shadow-2xs'
                    : 'bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-700 shadow-2xs')
            }`}
            title={boardShade === 'light' ? '当前：☀️ 透亮玻璃（与打卡日历一致），点击切换为 🌙 曜黑质感' : '当前：🌙 曜黑质感，点击切换为 ☀️ 透亮玻璃（与打卡日历一致）'}
          >
            <span>{boardShade === 'light' ? '☀️ 透亮玻璃' : '🌙 曜黑质感'}</span>
          </button>

          {/* 一键全开 / 全收 */}
          <button
            type="button"
            onClick={toggleAll}
            className={`px-2.5 py-1 rounded-lg transition-all text-[11px] font-medium cursor-pointer ${
              hasBgEffect
                ? (isLowPerf ? 'bg-slate-800 hover:bg-slate-700 active:scale-95 text-white border border-slate-600 shadow-xs' : 'bg-white/15 hover:bg-white/25 active:scale-95 text-white border border-white/20 shadow-xs')
                : 'bg-white hover:bg-gray-50 text-gray-600 border border-gray-200 shadow-2xs'
            }`}
          >
            {isAllExpanded ? '全部收起' : '全部展开'}
          </button>

          {/* 排序按钮组 */}
          <div className={`flex items-center gap-1 p-0.5 rounded-xl border transition-all ${
            hasBgEffect
              ? (isLowPerf ? 'bg-slate-800 border-slate-700 shadow-xs' : 'bg-white/10 backdrop-blur-xs border-white/20 shadow-xs')
              : 'bg-white/70 backdrop-blur-xs border-gray-200/80 shadow-2xs'
          }`}>
            <span className={`pl-2 pr-1 flex items-center gap-1 text-[11px] ${
              hasBgEffect ? 'text-white/60' : 'text-gray-400'
            }`}>
              <SortDesc className="w-3 h-3" /> 排序:
            </span>
            {['default', 'deadline', 'progress', 'reward'].map(type => (
              <button 
                key={type} 
                onClick={() => setSortBy(type)} 
                className={`px-2.5 py-0.5 rounded-lg text-[11px] transition-colors transition-transform ${
                  sortBy === type 
                    ? `${theme.primaryBg} text-white shadow-xs font-semibold` 
                    : (hasBgEffect 
                        ? 'text-white/80 hover:text-white hover:bg-white/10' 
                        : 'text-gray-600 hover:text-gray-900')
                }`}
              >
                {{ 'default': '默认', 'deadline': '截止', 'progress': '进度', 'reward': '奖励' }[type]}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 0. 伴读书阁专栏泳道 */}
        <CategoryTrack
          categoryKey="reading"
          title="伴读书阁专栏"
          icon={<BookOpen className="w-4 h-4 text-amber-600" />}
          accent={{
            iconBg: 'linear-gradient(135deg, #fef3c7, #fde68a)',
            bar: 'linear-gradient(90deg, #f59e0b, #d97706)'
          }}
          tasks={readingTasks}
          checkins={checkins}
          activeChild={activeChild}
          globalDates={globalDates}
          theme={theme}
          inventory={inventory}
          onUseSkipCard={onUseSkipCard}
          equippedGear={equippedGear}
          onEarlyComplete={onEarlyComplete}
          onOpenQuickCheckin={onOpenQuickCheckin}
          onOpenPavilion={onOpenPavilion}
          onAddBook={() => { if (!expandedSections.reading) toggleSection('reading'); onAddBook(); }}
          readingNotice={readingNotice}
          onViewArchive={onViewArchive}
          onDismissNotice={onDismissNotice}
          isExpanded={!!expandedSections.reading}
          onToggleExpand={() => toggleSection('reading')}
          hasBgEffect={hasBgEffect}
          todayStr={todayStr}
          boardShade={boardShade}
        />

      {/* 1. 每日必做任务泳道 */}
      <CategoryTrack
        categoryKey="daily_must"
        title="每日必做任务"
        subtitle="每天都要完成，周一统一结算学习工资"
        icon={<Flame className="w-4 h-4 text-orange-600" />}
        accent={{
          iconBg: 'linear-gradient(135deg, #ffedd5, #fed7aa)',
          bar: 'linear-gradient(90deg, #f97316, #ef4444)'
        }}
        tasks={dailyMustTasks}
        checkins={checkins}
        activeChild={activeChild}
        globalDates={globalDates}
        theme={theme}
        inventory={inventory}
        onUseSkipCard={onUseSkipCard}
        equippedGear={equippedGear}
        onEarlyComplete={onEarlyComplete}
        isExpanded={!!expandedSections.daily_must}
        onToggleExpand={() => toggleSection('daily_must')}
        hasBgEffect={hasBgEffect}
        todayStr={todayStr}
        boardShade={boardShade}
      />

      {/* 2. 每周选做任务泳道 */}
      <CategoryTrack
        categoryKey="weekly_optional"
        title="每周选做任务"
        subtitle="本周完成指定次数即可发放基础与超额奖励"
        icon={<Target className="w-4 h-4 text-sky-600" />}
        accent={{
          iconBg: 'linear-gradient(135deg, #e0f2fe, #bae6fd)',
          bar: 'linear-gradient(90deg, #0284c7, #06b6d4)'
        }}
        tasks={weeklyOptionalTasks}
        checkins={checkins}
        activeChild={activeChild}
        globalDates={globalDates}
        theme={theme}
        inventory={inventory}
        onUseSkipCard={onUseSkipCard}
        equippedGear={equippedGear}
        onEarlyComplete={onEarlyComplete}
        isExpanded={!!expandedSections.weekly_optional}
        onToggleExpand={() => toggleSection('weekly_optional')}
        hasBgEffect={hasBgEffect}
        todayStr={todayStr}
        boardShade={boardShade}
      />

      {/* 3. 按总次数目标的长期任务泳道 */}
      <CategoryTrack
        categoryKey="count"
        title="按总次数目标任务"
        subtitle="完成约定次数即可获得完赛大奖"
        icon={<Trophy className="w-4 h-4 text-indigo-600" />}
        accent={{
          iconBg: 'linear-gradient(135deg, #f3e8ff, #e9d5ff)',
          bar: 'linear-gradient(90deg, #8b5cf6, #6366f1)'
        }}
        tasks={countTasks}
        checkins={checkins}
        activeChild={activeChild}
        globalDates={globalDates}
        theme={theme}
        inventory={inventory}
        onUseSkipCard={onUseSkipCard}
        equippedGear={equippedGear}
        onEarlyComplete={onEarlyComplete}
        isExpanded={!!expandedSections.count}
        onToggleExpand={() => toggleSection('count')}
        hasBgEffect={hasBgEffect}
        todayStr={todayStr}
        boardShade={boardShade}
      />

      {/* 底部：添加 / 调整任务入口 */}
      <div className="pt-1">
        <button 
          type="button"
          onClick={() => onOpenSettings && onOpenSettings('tasks')} 
          className={`w-full border border-dashed rounded-2xl py-3 px-4 flex items-center justify-center gap-2 transition-all shadow-2xs group ${
            hasBgEffect 
              ? 'border-white/30 text-white/85 bg-white/10 hover:bg-white/20 hover:text-white backdrop-blur-sm shadow-xs' 
              : 'border-gray-300/80 text-gray-400 hover:border-gray-400 hover:text-gray-600 hover:bg-white/60'
          }`}
        >
          <div className={`w-6 h-6 rounded-full flex items-center justify-center group-hover:scale-110 transition-transform ${
            hasBgEffect ? 'bg-white/20 text-white' : 'bg-gray-100 text-gray-400'
          }`}>
            <Plus className="w-3.5 h-3.5" />
          </div>
          <span className="text-xs font-bold">添加 / 调整任务与目标</span>
        </button>
      </div>
    </div>
  );
};

export default TaskDashboardTrack;
