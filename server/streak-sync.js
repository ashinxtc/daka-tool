import { mergeEarlyBird, mergeWeekend } from '../shared/checkin-streaks.js';

// Serialized family uploads may originate from an older child or parent tab.
// Preserve only streak facts for the same active profile, never an old balance.
export function reconcileStreaks(previous, incoming) {
    if (!previous || (!/earlyBird|weekendStreak/.test(previous.app_stats_v1) &&
        !/early_bird|weekend_warrior/.test(previous.app_achievements_v1))) return false;
    const read = (data, key) => JSON.parse(data[key] || '{}');
    const before = JSON.parse(previous.app_profiles_v1 || '[]');
    const deleted = read(incoming, 'app_deleted_profiles_v1');
    const oldStats = read(previous, 'app_stats_v1'), stats = read(incoming, 'app_stats_v1');
    const oldBadges = read(previous, 'app_achievements_v1'), badges = read(incoming, 'app_achievements_v1');
    let updatedStats = false, updatedBadges = false;
    for (const {name, id} of JSON.parse(incoming.app_profiles_v1 || '[]')) {
        if (!name || name === '测试员' || name === 'TESTER' || deleted[name] || (id && deleted[id])) continue;
        if (!before.some(p => p.name === name && (!p.id || !id || p.id === id))) continue;
        const old = oldStats[name] || {}, next = stats[name] || {};
        const streaks = { ...mergeEarlyBird(old, next), ...mergeWeekend(old, next) };
        if (Object.keys(streaks).length) {
            stats[name] = { ...next, ...streaks };
            updatedStats = true;
        }
        for (const badge of ['early_bird', 'weekend_warrior']) {
            const earned = oldBadges[name]?.[badge];
            if (earned && earned !== badges[name]?.[badge]) {
                badges[name] = { ...badges[name], [badge]: earned };
                updatedBadges = true;
            }
        }
    }
    const statsText = updatedStats ? JSON.stringify(stats) : incoming.app_stats_v1;
    const changed = statsText !== incoming.app_stats_v1 || updatedBadges;
    if (updatedStats) incoming.app_stats_v1 = statsText;
    if (updatedBadges) incoming.app_achievements_v1 = JSON.stringify(badges);
    return changed;
}
