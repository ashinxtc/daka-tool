import { test } from 'node:test';
import assert from 'node:assert/strict';
import { earlyBirdProgress, mergeEarlyBird, mergeWeekend } from '../shared/checkin-streaks.js';
import { historicalMornings, recordMorning } from '../src/utils/earlyBird.js';
import { mergeSyncSnapshots } from '../src/utils/syncMerge.js';
import { reconcileStreaks } from '../server/streak-sync.js';
import { claimsWorker, claimFamily } from './fixtures/claimFamily.js';

const day = n => '2026-12-' + n;
const at = (n, h = 8, m = 30) => new Date(2026, 11, n, h, m, 0);
const check = (n, stats = {}) => recordMorning(stats, day(n), at(n));
const pack = stats => ({ app_stats_v1: JSON.stringify({ 小宇: stats }) });

test('morning is strictly before local 09:00, today only, one day per child', () => {
    const empty = { total_spent: 35 };
    assert.equal(recordMorning(empty, day(21), at(21, 9, 0)), empty);
    assert.equal(recordMorning(empty, day(20), at(21)), empty);
    const one = recordMorning(empty, day(21), new Date(2026, 11, 21, 8, 59, 59));
    assert.equal(one.earlyBirdDays[day(21)], '08:59:59');
    const earlier = check(21, one);
    assert.equal(earlier.earlyBirdDays[day(21)], '08:30:00');
    assert.equal(earlier.earlyBirdCount, 1);
    assert.equal(earlier.total_spent, 35);
    assert.equal(check(21, earlier), earlier);
    assert.equal(earlyBirdProgress(one, day(22)), 1);
    assert.equal(earlyBirdProgress(one, day(23)), 0);
    assert.equal(check(23, one).earlyBirdStreak, 1);
});

test('old device cannot roll back six alternating days, even in reverse merge order', () => {
    let a = check(21), b = a;
    for (const n of [22, 23, 24, 25, 26]) {
        const next = check(n, mergeEarlyBird(a, b));
        const merged = mergeEarlyBird(next, b);
        assert.deepEqual(merged, mergeEarlyBird(b, next));
        assert.deepEqual(merged, mergeEarlyBird(merged, merged));
        assert.equal(merged.earlyBirdStreak, n - 20);
        assert.equal(merged.earlyBirdLastDate, day(n));
        [a, b] = [b, merged];
    }
    assert.deepEqual(Object.keys(b.earlyBirdDays), [21,22,23,24,25,26].map(day));
});

test('out-of-order days can qualify even after a gap, invalid dates and late times cannot', () => {
    const stats = mergeEarlyBird(check(22), { earlyBirdDays: {
        [day(21)]: null, [day(23)]: '07:31:00', [day(24)]: '09:00:00',
        [day(26)]: '07:00:00', '2026-02-30': '05:00:00'
    } });
    assert.equal(stats.earlyBirdBestStreak, 3);
    assert.equal(stats.earlyBirdStreak, 1);
    assert.deepEqual(Object.keys(stats.earlyBirdDays), [21,22,23,26].map(day));
    const leap = mergeEarlyBird({earlyBirdDays:{'2024-02-28':null, '2024-02-29':null, '2024-03-01':null}});
    assert.equal(leap.earlyBirdStreak, 3);
});

test('dated legacy progress carries over without assigning invented check-in times', () => {
    const old = { earlyBirdStreak:2, earlyBirdLastDate:'2026-12-31' };
    const current = recordMorning(old, '2027-01-01', new Date(2027,0,1,7));
    assert.equal(current.earlyBirdStreak, 3);
    assert.equal(current.earlyBirdDays['2026-12-31'], null);
    assert.equal(mergeEarlyBird(old, current).earlyBirdStreak, 3);
    assert.equal(check(25, {earlyBirdStreak: 2}).earlyBirdStreak, 1);
});

test('historic recovery requires a matching check-in and reliable same-day evidence before 9', () => {
    const records = { math: { [day(20)]:5, [day(21)]:[{m:5,t:+at(21)}], [day(22)]:3,
        [day(23)]:4, [day(24)]:[{m:5,t:+at(25)}], [day(25)]:3, [day(26)]:10 } };
    const claimed = n => ({ claimed:true, timestamp:+at(n) });
    const rewards = { [day(19)]:claimed(19), [day(22)]:claimed(22), [day(25)]:{claimed:true,timestamp:+at(25,9,0)} };
    const history = { ['小宇-TIME_REWARD-math-' + day(23) + '-3X-' + +at(23)]:3,
        ['小禾-HABIT-math-' + day(20) + '_' + +at(20)]:5 };
    const days = historicalMornings('小宇', records, rewards, history, day(26));
    assert.deepEqual(days, { [day(21)]:'08:30:00', [day(22)]:null, [day(23)]:null });
    assert.equal(mergeEarlyBird({earlyBirdDays:days}).earlyBirdStreak, 3);
});

test('weekend progress follows the latest weekend and resets across a missed weekend', () => {
    const first = {lastWeekendDate:day(12), weekendStreak:1};
    const second = {lastWeekendDate:day(19), weekendStreak:1};
    assert.deepEqual(mergeWeekend(second,first),{ ...second,weekendStreak:2 });
    assert.equal(mergeWeekend(first,{...first,lastWeekendDate:day(13)}).weekendStreak,1);
    assert.equal(mergeWeekend(first,{...first,lastWeekendDate:day(26)}).weekendStreak,1);
});

test('revision sync joins offline mornings without hiding unrelated conflicts', () => {
    const start = check(21);
    const local = { ...check(23, start), total_spent:10 };
    const remote = { ...check(22, start), total_spent:20 };
    const result = mergeSyncSnapshots(pack(start), pack(local), pack(remote));
    assert.equal(JSON.parse(result.data.app_stats_v1).小宇.earlyBirdStreak, 3);
    assert.equal(result.conflicts.length, 1);
    assert.match(JSON.stringify(result.conflicts), /total_spent/);
});

test('a deleted or replaced profile cannot inherit a retired child’s badge', () => {
    const prev = {app_profiles_v1:'[{"name":"小宇","id":"one"}]', ...pack(check(21)), app_achievements_v1:'{"小宇":{"early_bird":"2026-12-21"}}'};
    for (const next of [{app_profiles_v1:'[{"name":"小宇","id":"two"}]'},
        {app_profiles_v1:prev.app_profiles_v1, app_deleted_profiles_v1:'{"小宇":123}'}]) {
        const original = structuredClone(next);
        reconcileStreaks(prev,next);
        assert.deepEqual(next, original);
    }
});

for (const kv of [true,false]) test((kv ? 'KV' : 'revision') + ' Worker protects streak and badge on stale upload without replaying money', async t => {
    const mf = claimsWorker(false, kv);
    t.after(() => mf.dispose());
    const f = await claimFamily(mf,false);
    const send = async (snapshot, revision) => {
        const r = await f.send('/','child',snapshot,{'If-Match':'"'+revision+'"','Idempotency-Key':crypto.randomUUID()});
        assert.equal(r.status,200,await r.text());
    };
    const first = check(21), three = check(23,check(22,first));
    const earned = JSON.parse(f.data.app_achievements_v1);
    earned.小宇.early_bird = day(23);
    await send({...f.data, ...pack(three), app_achievements_v1:JSON.stringify(earned)},1);
    const stale = {...f.data, ...pack({...first,total_spent:18})};
    if (kv) stale._syncTs = 1234;
    await send(stale,2);
    const data = await (await f.send('/','child')).json();
    if (kv) {
        const {ts} = await (await f.send('/ts','child')).json();
        assert.ok(ts > stale._syncTs);
        assert.equal(data._syncTs,ts);
    }
    assert.deepEqual(JSON.parse(data.app_stats_v1).小宇, {...three, total_spent:18});
    assert.deepEqual(JSON.parse(data.app_achievements_v1), earned);
    assert.equal(data.app_wheel_history, f.data.app_wheel_history);
});

test('concurrent uploads of the same morning keep one day, the earlier time and the original badge', async t => {
    const mf = claimsWorker(false,true);
    t.after(() => mf.dispose());
    const f = await claimFamily(mf,false);
    const start = check(22,check(21));
    const write = (device,minute) => f.send('/',device,{
        ...f.data, ...pack(recordMorning(start,day(23),at(23,8,minute))),
        app_achievements_v1:JSON.stringify({小宇:{early_bird:day(23)}})
    });
    const responses = await Promise.all([write('child',48), write('tablet',12)]);
    assert.deepEqual(responses.map(r=>r.status),[200,200]);
    const data = await (await f.send('/','child')).json();
    const stats = JSON.parse(data.app_stats_v1).小宇;
    assert.deepEqual(stats.earlyBirdDays,{[day(21)]:'08:30:00',[day(22)]:'08:30:00',[day(23)]:'08:12:00'});
    assert.equal(stats.earlyBirdStreak,3);
    assert.equal(stats.earlyBirdCount,3);
    assert.deepEqual(JSON.parse(data.app_achievements_v1).小宇,{early_bird:day(23)});
    assert.equal(data.app_wheel_history,f.data.app_wheel_history);
});
