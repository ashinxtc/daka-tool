// Date keys are local calendar dates. UTC is used only to measure the distance
// between dates, so DST and the Worker's timezone cannot shift a child's day.
const dayNumber = key => {
    if (typeof key !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return NaN;
    const ms = Date.parse(key + 'T00:00:00Z');
    return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === key ? ms / 86400000 : NaN;
};
const count = n => Number.isSafeInteger(n) && n > 0 ? n : 0;
const morning = value => typeof value === 'string' && /^0[0-8]:[0-5]\d:[0-5]\d$/.test(value);

// A null entry means that the day is confirmed but the exact check-in time
// was not recorded. Never substitute midnight or a reward's claim time.
export function mergeEarlyBird(left = {}, right = {}) {
    const times = new Map();
    const anchors = new Map();
    for (const stats of [left, right]) {
        for (const [key, time] of Object.entries(stats.earlyBirdDays || {})) {
            if (!Number.isFinite(dayNumber(key)) || (time !== null && !morning(time))) continue;
            if (!times.has(key) || (time && (!times.get(key) || time < times.get(key)))) times.set(key, time);
        }
        // Old clients only have a date and a streak. Keep the two together.
        const last = stats.earlyBirdLastDate, streak = count(stats.earlyBirdStreak);
        if (streak && Number.isFinite(dayNumber(last))) {
            if (!times.has(last)) times.set(last, null);
            anchors.set(last, Math.max(anchors.get(last) || 0, streak));
        }
    }
    if (!times.size) return {};
    const dates = [...times.keys()].sort();
    let previous = NaN, streak = 0, best = Math.max(count(left.earlyBirdBestStreak), count(right.earlyBirdBestStreak));
    for (const key of dates) {
        const day = dayNumber(key);
        streak = Math.max(anchors.get(key) || 0, day === previous + 1 ? streak + 1 : 1);
        best = Math.max(best, streak);
        previous = day;
    }
    return {
        earlyBirdDays: Object.fromEntries(dates.map(key => [key, times.get(key)])),
        earlyBirdStreak: streak, earlyBirdLastDate: dates[dates.length - 1], earlyBirdBestStreak: best,
        earlyBirdCount: Math.max(count(left.earlyBirdCount), count(right.earlyBirdCount), dates.length)
    };
}

export function earlyBirdProgress(stats, today) {
    const gap = dayNumber(today) - dayNumber(stats?.earlyBirdLastDate);
    return gap === 0 || gap === 1 ? count(stats?.earlyBirdStreak) : 0;
}

// Keep the most recent weekend and its own streak together on stale uploads.
export function mergeWeekend(left = {}, right = {}) {
    const entries = [left, right].filter(s => count(s.weekendStreak) && Number.isFinite(dayNumber(s.lastWeekendDate)));
    if (!entries.length) return {};
    entries.sort((a,b) => dayNumber(a.lastWeekendDate) - dayNumber(b.lastWeekendDate));
    const last = entries[entries.length - 1], first = entries[0];
    const gap = dayNumber(last.lastWeekendDate) - dayNumber(first.lastWeekendDate);
    const prior = gap <= 1 ? first.weekendStreak : gap >= 6 && gap <= 8 ? first.weekendStreak + 1 : 0;
    return { lastWeekendDate: last.lastWeekendDate, weekendStreak: Math.max(last.weekendStreak, prior) };
}
