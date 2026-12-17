import { isReading, readingId, grandKey, readingStatus } from '../shared/reading.js';
import { mergeReadingTaskItem, mergeReadingHistoryList, mergeReadingShelvedList } from '../src/utils/readingSync.js';

// Called inside the family's serialized KV writer or revision transaction.
// Only protect books written by the new client. No migration or award replay.
export function reconcileReading(previous, incoming) {
    if (!previous?.app_tasks_v2?.includes('"readingId"')) return;
    const read = (snapshot, key) => JSON.parse(snapshot[key] || '{}');
    const before = read(previous, 'app_tasks_v2');
    const books = read(incoming, 'app_tasks_v2');
    const deleted = read(incoming, 'app_deleted_tasks_v1');
    const deletedCheckins = read(incoming, 'app_deleted_checkins_v1');
    const removed = read(incoming, 'app_deleted_reading_books_v1');
    const oldRemoved = read(previous, 'app_deleted_reading_books_v1');
    const keys = ['app_reading_history_v1','app_reading_shelved_v1','app_wheel_history','app_star_history_v1','app_checkins_v2'];
    const [archive, paused, gold, stars, checks] = keys.map(k => read(incoming, k));
    const [oldArchive, oldPaused, oldGold, oldStars, oldChecks] = keys.map(k => read(previous, k));
    const profiles = JSON.parse(incoming.app_profiles_v1 || '[]');
    for (const { name } of profiles) {
        if (!Array.isArray(before[name])) continue;
        const protectedBooks = before[name].filter(t => isReading(t) && t.readingConfig?.readingId);
        if (!protectedBooks.length) continue;
        const list = books[name] || [];
        if (!Array.isArray(list)) continue;
        const ids = new Map(list.map((t,i) => [t.id,i]));
        const tomb = { ...oldRemoved[name], ...removed[name] };
        if (Object.keys(tomb).length) removed[name] = tomb;
        for (const old of protectedBooks) {
            const id = old.id;
            if (deleted[name]?.[id] || ['__proto__','constructor','prototype'].includes(id)) continue;
            const index = ids.get(id);
            if (index == null) list.push(old);
            else if (isReading(list[index])) list[index] = mergeReadingTaskItem(list[index], old);
            else continue;
            const prize = grandKey(name, readingId(old));
            if (readingStatus(old) === 'finished') {
                // The first accepted award (including zero) is authoritative.
                if (prize in oldGold) gold[prize] = oldGold[prize];
                else delete gold[prize];
            }
            const dates = oldChecks[name]?.[id];
            if (!dates) continue;
            if (!Object.hasOwn(checks,name)) Object.defineProperty(checks,name,{value:{},enumerable:true,writable:true});
            checks[name][id] ||= {};
            for (const [day, record] of Object.entries(dates)) {
                if (deletedCheckins[name]?.[id + '::' + day]) continue;
                const key = name + '-TASK-' + id + '-' + day;
                const star = name + '-STAR_CHECKIN-' + id + '-' + day;
                if (key in oldGold) gold[key] = oldGold[key];
                if (star in oldStars) stars[star] = oldStars[star];
                const current = checks[name][id][day];
                if (current == null || (old.readingConfig.mode === 'duration' && typeof current === 'number' && record > current)) {
                    checks[name][id][day] = record;
                }
            }
        }
        books[name] = list;
        const oldHistory = (oldArchive[name] || []).filter(b => b.readingId);
        const oldBookmarks = (oldPaused[name] || []).filter(b => b.readingId);
        // Leave unrelated legacy entries, including same-title books, untouched.
        const preserve = (incomingBooks, oldBooks, merge) => {
            const legacy = (incomingBooks || []).filter(b => !b.readingId);
            const current = (incomingBooks || []).filter(b => b.readingId);
            return [...merge(current, oldBooks, tomb), ...legacy];
        };
        if (oldHistory.length || archive[name]) archive[name] = preserve(archive[name], oldHistory, mergeReadingHistoryList);
        if (oldBookmarks.length || paused[name]) paused[name] = preserve(paused[name], oldBookmarks, mergeReadingShelvedList)
            .filter(b => !list.some(t => t.readingConfig?.resumedFrom === b.id));
    }
    const values = [archive, paused, gold, stars, checks, books, removed];
    [...keys,'app_tasks_v2','app_deleted_reading_books_v1'].forEach((key,i) => {
        if (Object.keys(values[i]).length || key in incoming) incoming[key] = JSON.stringify(values[i]);
    });
}
