// Family snapshots store one JSON string per app key. An explicit deletion
// belongs to one child and one immutable task ID, never to a display name.
export const DELETED_TASKS = 'app_deleted_tasks_v1';
export const TASK_DATA_KEYS = [DELETED_TASKS, 'app_tasks_v2', 'app_checkins_v2',
    'app_repaired_checkins_v1', 'app_wheel_history', 'app_star_history_v1', 'app_stars_v1'];

const read = (snapshot, key) => JSON.parse(snapshot?.[key] || '{}');
const profiles = snapshot => new Map(JSON.parse(snapshot?.app_profiles_v1 || '[]').map(p => [p.name, p.id]));

// Preserve deletion intent even after a long offline period. Creating a task,
// including one with the same name, assigns it a fresh ID.
export function mergeTaskDeletions(older, current) {
    if (!older?.[DELETED_TASKS] && !current?.[DELETED_TASKS]) return null;
    const before = profiles(older), after = profiles(current);
    const removed = read(current, 'app_deleted_profiles_v1');
    const result = Object.create(null);
    for (const source of [older, current]) {
        for (const [child, marks] of Object.entries(read(source, DELETED_TASKS))) {
            if (!child || child === '测试员' || child === 'TESTER' || !marks || typeof marks !== 'object' || Array.isArray(marks)) continue;
            if (source !== current) {
                if (removed[child] || (before.get(child) && removed[before.get(child)])) continue;
                if (before.get(child) && after.get(child) && before.get(child) !== after.get(child)) continue;
                if (before.has(child) && current?.app_profiles_v1 && !after.has(child)) continue;
            }
            for (const [id, time] of Object.entries(marks)) {
                if (!id || !Number.isSafeInteger(time) || time <= 0) continue;
                const group = result[child] ??= Object.create(null);
                group[id] = Math.max(time, group[id] || 0);
            }
        }
    }
    return Object.keys(result).length ? result : null;
}

// Reject the whole stale upload before it overwrites unrelated, newer records.
// Both protocols can then pull and merge the outstanding local edits.
export function hasStaleTasks(previous, incoming) {
    const deleted = mergeTaskDeletions(previous, incoming);
    return deleted !== null && Object.keys(taskDeletionWrites(incoming, deleted)).length > 0;
}

// Strip only the records the original delete command owns. Match the full
// ledger stem before the date so an ID such as "eyes" cannot touch "eyes-am".
export function taskDeletionWrites(snapshot, deleted) {
    const writes = {};
    if (!deleted) return writes;
    const saved = read(snapshot, DELETED_TASKS);
    const gold = new Set(), stars = new Map();
    let newMarks = false;
    const tasks = read(snapshot, 'app_tasks_v2');
    const checks = read(snapshot, 'app_checkins_v2');
    const repairs = read(snapshot, 'app_repaired_checkins_v1');
    let taskChanged = false, checksChanged = false, repairsChanged = false;
    for (const [child, ids] of Object.entries(deleted)) {
        const list = tasks[child];
        if (Array.isArray(list)) {
            tasks[child] = list.filter(t => !Object.hasOwn(ids, String(t.id)));
            if (tasks[child].length !== list.length) taskChanged = true;
        }
        for (const [id, time] of Object.entries(ids)) {
            if (saved[child]?.[id] !== time) newMarks = true;
            if (Object.hasOwn(checks[child] || {}, id)) {
                delete checks[child][id];
                checksChanged = true;
            }
            if (Object.hasOwn(repairs[child] || {}, id)) {
                delete repairs[child][id];
                repairsChanged = true;
            }
            for (const kind of ['TASK', 'HABIT', 'TIME_REWARD']) gold.add(child + '-' + kind + '-' + id);
            for (const kind of ['STAR_CHECKIN', 'STAR_HABIT']) stars.set(child + '-' + kind + '-' + id, child);
        }
    }
    if (newMarks) {
        const updates = Object.entries(deleted).map(([child, ids]) => [child, { ...saved[child], ...ids }]);
        writes[DELETED_TASKS] = JSON.stringify({ ...saved, ...Object.fromEntries(updates) });
    }
    if (taskChanged) writes.app_tasks_v2 = JSON.stringify(tasks);
    if (checksChanged) writes.app_checkins_v2 = JSON.stringify(checks);
    if (repairsChanged) writes.app_repaired_checkins_v1 = JSON.stringify(repairs);

    for (const [key, stems] of [['app_wheel_history', gold], ['app_star_history_v1', stars]]) {
        if (!snapshot[key]) continue;
        const history = read(snapshot, key);
        let changed = false;
        const affected = new Set();
        for (const entry of Object.keys(history)) {
            const stem = entry.replace(/-\d{4}-\d{2}-\d{2}(?:_\d+|-[\d.]+X-\d+)?$/, '');
            if (stem !== entry && stems.has(stem)) {
                if (stems === stars) affected.add(stars.get(stem));
                delete history[entry];
                changed = true;
            }
        }
        if (changed) writes[key] = JSON.stringify(history);
        if (affected.size && snapshot.app_stars_v1) {
            const totals = read(snapshot, 'app_stars_v1');
            for (const child of affected) {
                const sum = Object.entries(history).reduce((n, [id, value]) => id.startsWith(child + '-STAR_') ? n + value : n, 0);
                totals[child] = Math.max(0, sum);
            }
            writes.app_stars_v1 = JSON.stringify(totals);
        }
    }
    return writes;
}
