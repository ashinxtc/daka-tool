export const isReading = t => !!t && (t.frequencyType === 'reading' || !!t.readingConfig?.isReading);
export const bookTitle = t => (t?.readingConfig?.bookTitle || '').trim() || t?.name || '未命名书目';
export const readingId = t => t.readingConfig?.readingId || String(t.id);
export const grandKey = (child, id) => child + '-READING_GRAND-book_' + id;

export function readingStatus(t) {
    const c = t.readingConfig || {};
    // The legacy transition left the task in place for both pause and completion.
    if (c.status) return c.status;
    if (c.needsNextBook) return c.lastFinishedBook || c.grandRewardClaimed || c.currentProgress > 0 ? 'finished' : 'paused';
    if (t.earlyCompleted || c.grandRewardClaimed) return 'finished';
    return 'active';
}

export function needsArchiveReview(task) {
    const {mode, cur, total} = readingMeter(task.readingConfig);
    return mode !== 'duration' && cur >= total && readingStatus(task) === 'active';
}

export function isActiveReading(t, today) {
    return isReading(t) && readingStatus(t) === 'active' && (!today || !(t.readingConfig?.startDate || t.startDate) || (t.readingConfig?.startDate || t.startDate) <= today);
}

export function isReadToday(t, record, today) {
    const value = record?.[today];
    const c = t.readingConfig || {};
    if (!c.currentProgress && c.lastFinishedBook?.completedDate === today) return false;
    return Array.isArray(value) ? value.length > 0 : value != null;
}

export function readingMeter(c = {}, record, today) {
    const mode = c.mode || 'pages';
    const [key, unit, fallback] = ({
        chapters: ['totalChapters', '章', 12],
        duration: ['dailyTargetMinutes', '分钟', 20],
        count: ['targetCount', '本', 3]
    })[mode] || ['totalPages', '页', 180];
    const total = Number(c[key]) > 0 ? Number(c[key]) : fallback;
    const day = record?.[today];
    const minutes = Array.isArray(day) ? day.reduce((s, r) => s + (Number(r?.m) || 0), 0) : Number(day) || 0;
    const cumulative = Number(c.currentProgress) || 0;
    const cur = mode === 'duration' && today ? minutes : cumulative;
    return { mode, key, unit, total, cur, cumulative, pct: Math.min(100, Math.floor(100 * cur / total)) };
}

export function readingAward(task, today) {
    const c = task.readingConfig || {};
    const start = c.startDate || task.startDate || today;
    const d = new Date(start + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + (c.period === 'monthly' ? 30 : 7));
    const deadline = c.deadlineDate || (c.period === 'custom' ? task.deadline : null)
        || (Number.isFinite(d.getTime()) ? d.toISOString().slice(0,10) : today);
    const overdue = today > deadline;
    const reward = overdue ? (c.overdueGrandReward ?? 20) : (c.grandReward ?? 30);
    return { deadline, overdue, reward: c.grandRewardClaimed ? 0 : Math.max(0, Number(reward) || 0) };
}

export function readingRevision(t) {
    const c = t.readingConfig || {};
    const {mode, total} = readingMeter(c);
    return JSON.stringify([readingId(t), bookTitle(t), readingStatus(t), c.currentProgress, mode, total,
        c.author, c.startDate, c.deadlineDate, c.period, c.grandReward, c.overdueGrandReward, t.reward, t.updatedAt, c.updatedAt]);
}

// Input is absolute for pages and chapters, incremental for minutes and books.
// The daily minutes goal never determines whether the entire book is finished.
export function progressChange(task, input, finish = false) {
    const {cur, total, mode} = readingMeter(task.readingConfig);
    const amount = Number(input);
    const additive = mode === 'duration' || mode === 'count';
    const next = additive ? cur + amount : amount;
    const valid = Number.isSafeInteger(amount) && next > cur && (mode === 'duration' ? amount <= 1440 : next <= total);
    return { valid, next, increment: next - cur, finished: valid && (mode === 'duration' ? !!finish : next === total) };
}

export function changeReadingTask(t, patch, now = Date.now()) {
    const updatedAt = Math.max(now, (Number(t.updatedAt) || 0) + 1, (Number(t.readingConfig?.updatedAt) || 0) + 1);
    const cfg = { ...t.readingConfig, isReading: true, readingId: readingId(t), status: 'active',
        needsNextBook: false, ...patch, updatedAt };
    return { ...t, name: cfg.bookTitle || t.name, earlyCompleted: cfg.status !== 'active', updatedAt, readingConfig: cfg };
}

export function finishEntry(task, today) {
    const c = task.readingConfig;
    const {mode, cumulative} = readingMeter(c);
    return {
        id: 'book_' + readingId(task), readingId: readingId(task), taskId: task.id,
        title: bookTitle(task), bookTitle: bookTitle(task), author: c.author || '', coverEmoji: c.coverEmoji || '📖',
        period: c.period || 'weekly', mode, currentProgress: cumulative, totalPages: mode === 'pages' ? cumulative : null,
        totalChapters: mode === 'chapters' ? cumulative : null, startDate: c.startDate || task.startDate || null,
        deadlineDate: c.deadlineDate, grandReward: c.paidReward, completedDate: today, updatedAt: task.updatedAt,
        quotes: c.notes || [], isOverdue: today > c.deadlineDate
    };
}

export function pausedEntry(task, today) {
    const c = task.readingConfig;
    return { ...c, id: 'pause_' + readingId(task) + '_' + task.updatedAt, taskId: task.id,
        bookTitle: bookTitle(task), startDate: c.startDate || task.startDate || null, shelvedDate: today };
}

export function resumeReading(tasks, entry, today) {
    const owner = tasks.find(t => t.id === entry.taskId && isReading(t) && readingStatus(t) === 'paused'
        && (entry.readingId ? readingId(t) === entry.readingId : bookTitle(t) === entry.bookTitle));
    if (entry.readingId && !owner) return null;
    // Old slots could be deleted or already in use. Recreate a separate task,
    // with the same deterministic id on both devices.
    const id = owner?.id || 'restored_' + entry.id;
    if (!owner && tasks.some(t => t.id === id)) return null;
    const { id: pauseId, taskId, shelvedDate, ...config } = entry;
    const task = owner || { id, name: entry.bookTitle, frequencyType: 'reading', reward: 3,
        startDate: entry.startDate || today, deadline: entry.deadlineDate || null };
    return changeReadingTask(task, { ...config, readingId: readingId(task), status: 'active',
        lastFinishedBook: null, needsNextBook: false, resumedFrom: pauseId });
}
