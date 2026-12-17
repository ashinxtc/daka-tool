import { bookTitle, readingId, readingStatus } from '../../shared/reading.js';

export function isBookTombstoned(book, deleted = {}, now = Date.now(), maxAge = 30 * 86400000) {
    if (!book) return true;
    const title = (book.bookTitle || book.title || '').trim();
    return [book.id, !book.readingId && title].some(k => k && deleted[k] && now - deleted[k] < maxAge);
}

function notesUnion(a, b) {
    const notes = new Map();
    for (const n of [...(a || []), ...(b || [])]) {
        const key = typeof n === 'string' ? n : JSON.stringify([n.date, n.progress, n.text?.trim()]);
        if (!notes.has(key)) notes.set(key, n);
    }
    return [...notes.values()];
}

export function mergeReadingTaskItem(local, cloud) {
    if (!local || !cloud) return local || cloud || null;
    const a = local.readingConfig || {}, b = cloud.readingConfig || {};
    const time = (local.updatedAt || a.updatedAt || 0) - (cloud.updatedAt || b.updatedAt || 0);
    const same = readingId(local) === readingId(cloud)
        && (bookTitle(local) === bookTitle(cloud) || (a.readingId && b.readingId));
    if (!same) return time > 0 ? local : cloud;
    const doneA = readingStatus(local) === 'finished', doneB = readingStatus(cloud) === 'finished';
    // A stale open form must never reopen a finished reading. The first synced
    // completion owns the reward and date, even on a retry across midnight.
    const preferLocal = doneA || doneB ? doneA && !doneB
        : (time || (a.currentProgress || 0) - (b.currentProgress || 0)) > 0;
    const winner = preferLocal ? local : cloud;
    if (!a.notes?.length && !b.notes?.length) return winner;
    return { ...winner, readingConfig: { ...winner.readingConfig, notes: notesUnion(b.notes, a.notes) } };
}

function mergeList(local, cloud, deleted, now, paused, preserveIds) {
    const books = new Map();
    for (const b of [...(cloud || []), ...(local || [])]) {
        if (isBookTombstoned(b, deleted, now)) continue;
        const title = (b.bookTitle || b.title || '').trim().toLowerCase();
        const key = b.readingId ? 'reading:' + b.readingId : b.taskId || (preserveIds && b.id) ? 'entry:' + (b.id || JSON.stringify([b.taskId,title,b.author,b.completedDate]))
            : JSON.stringify([title || b.id, b.author || '']);
        const old = books.get(key);
        if (!old) { books.set(key, b); continue; }
        const newer = (b.updatedAt || 0) > (old.updatedAt || 0);
        if (paused) {
            if (newer || (!old.updatedAt && b.currentProgress > old.currentProgress)) books.set(key, b);
        } else {
            const edited = b.editedAt || old.editedAt;
            const winner = edited ? ((b.editedAt || 0) > (old.editedAt || 0) ? b : old) : old;
            books.set(key, edited ? winner : { ...winner, quotes: notesUnion(old.quotes, b.quotes) });
        }
    }
    return [...books.values()].sort((a,b) => (b.completedDate || b.shelvedDate || '').localeCompare(a.completedDate || a.shelvedDate || ''));
}

export const mergeReadingHistoryList = (l, c, tomb, now, preserveIds) => mergeList(l, c, tomb, now, false, preserveIds);
export const mergeReadingShelvedList = (l, c, tomb, now, preserveIds) => mergeList(l, c, tomb, now, true, preserveIds);

export function mergeBookLists(l, c, tomb, merge) {
    const merged = {};
    for (const child of new Set([...Object.keys(c), ...Object.keys(l)])) {
        const left = Array.isArray(l[child]) ? l[child] : [];
        const right = Array.isArray(c[child]) ? c[child] : [];
        // Historical IDs can represent distinct editions or rereads. Keep
        // ambiguous records separate instead of deduplicating by title.
        merged[child] = merge(left, right, tomb[child], Date.now(), true);
    }
    return { merged, localChanged: JSON.stringify(merged) !== JSON.stringify(l), cloudChanged: JSON.stringify(merged) !== JSON.stringify(c) };
}
