import { dateObjToLocalKey } from './date.js';
import { mergeEarlyBird } from '../../shared/checkin-streaks.js';

const clockTime = date => date.toTimeString().slice(0, 8);

export function recordMorning(stats, date, at) {
    if (at.getHours() >= 9 || date !== dateObjToLocalKey(at)) return stats;
    const time = clockTime(at);
    if (stats.earlyBirdDays?.[date] && stats.earlyBirdDays[date] <= time) return stats;
    return { ...stats, ...mergeEarlyBird(stats, { earlyBirdDays: { [date]: time } }) };
}

// Only a timestamp matching the original local date can establish a morning.
// A reward collected before 09:00 is an upper bound, not a check-in timestamp.
export function historicalMornings(child, records, firstBlood, history, today) {
    const days = {}, completed = new Set();
    const check = (date, timestamp, exact) => {
        if (!Number.isSafeInteger(timestamp) || timestamp <= 0 || date >= today) return;
        const at = new Date(timestamp);
        if (dateObjToLocalKey(at) !== date || at.getHours() >= 9) return;
        if (exact) {
            const time = clockTime(at);
            if (!days[date] || days[date] > time) days[date] = time;
        } else if (!(date in days)) days[date] = null;
    };
    const done = value => typeof value === 'number' ? value > 0 :
        Array.isArray(value) && value.some(entry => entry && typeof entry.m === 'number');
    for (const task of Object.values(records || {})) {
        for (const [date, value] of Object.entries(task || {})) {
            if (date >= today || !done(value)) continue;
            completed.add(date);
            if (Array.isArray(value)) for (const entry of value) {
                if (entry?.m > 0) check(date, entry.t, true);
            }
        }
    }
    for (const date of completed) {
        const reward = firstBlood?.[date];
        if (reward?.claimed === true) check(date, reward.timestamp, false);
    }
    for (const key of Object.keys(history || {})) {
        if (!key.startsWith(child + '-')) continue;
        const tail = key.slice(child.length + 1);
        const match = /^(?:TIME_REWARD-(.+)-(\d{4}-\d\d-\d\d)-[\d.]+X-|HABIT-(.+)-(\d{4}-\d\d-\d\d)_)(\d+)$/.exec(tail);
        if (!match) continue;
        const [, task, day, habit, habitDay, ts] = match;
        const date = day || habitDay;
        if (done(records?.[task || habit]?.[date])) check(date, Number(ts), Boolean(habit));
    }
    return days;
}
