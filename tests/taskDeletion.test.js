import test from 'node:test';
import assert from 'node:assert/strict';
import { claimFamily, claimsWorker } from './fixtures/claimFamily.js';
import { mergeSyncSnapshots } from '../src/utils/syncMerge.js';
import { mergeTaskDeletions, taskDeletionWrites, hasStaleTasks } from '../shared/task-deletions.js';
import { calculateGold } from '../shared/gold-balance.js';

const pack = obj => Object.fromEntries(Object.entries(obj).map(([key, value]) => [key, JSON.stringify(value)]));
const habit = id => ({ id, name: '眼保健操', frequencyType: 'habit', reward: 1 });
const keep = habit('eyes-am'), drop = habit('eyes');
const seed = pack({
    app_profiles_v1: [{ id:'yu', name:'小宇' }, { id:'he', name:'小禾' }],
    app_tasks_v2: { 小宇: [keep, drop], 小禾: [drop] },
    app_checkins_v2: { 小宇: { 'eyes-am': { '2026-11-01':1, '2026-11-02':1 } }, 小禾: { eyes: { '2026-11-01':1 } } },
    app_repaired_checkins_v1: { 小宇: { 'eyes-am': { '2026-11-02':true } } },
    app_wheel_history: { '小宇-HABIT-eyes-am-2026-11-01_123':1, '小宇-HABIT-eyes-am-2026-11-02_456':1,
        '小禾-HABIT-eyes-2026-11-01_890':1, '小宇-BASE-123':67 },
    app_star_history_v1: { '小宇-STAR_HABIT-eyes-am-2026-11-01':1, '小宇-STAR_HABIT-eyes-am-2026-11-02':1,
        '小禾-STAR_HABIT-eyes-2026-11-01':1 },
    app_stars_v1: { 小宇:2, 小禾:1 },
});
const deleted = { 小宇: { eyes: 1234 } };
const expected = { ...seed, ...pack({ app_tasks_v2:{ 小宇:[keep], 小禾:[drop] }, app_deleted_tasks_v1:deleted }) };
const amount = data => calculateGold(JSON.parse(data.app_checkins_v2), JSON.parse(data.app_wheel_history),
    '小宇', {}, JSON.parse(data.app_tasks_v2));

test('deleting a blank habit leaves every original record and sibling untouched, including prefix IDs', () => {
    const writes = taskDeletionWrites(seed, deleted);
    assert.deepEqual(Object.keys(writes).sort(), ['app_deleted_tasks_v1','app_tasks_v2']);
    assert.deepEqual({ ...seed, ...writes }, expected);
    assert.equal(amount(expected), amount(seed));
    assert.deepEqual(taskDeletionWrites(expected, deleted), {});
});

test('a very old deletion wins over stale check-ins, repairs and rewards, in either merge direction', () => {
    const stale = { ...seed };
    for (const key of ['app_checkins_v2','app_repaired_checkins_v1']) {
        const value = JSON.parse(seed[key]);
        value.小宇.eyes = { '2026-11-02':1 };
        stale[key] = JSON.stringify(value);
    }
    stale.app_wheel_history = JSON.stringify({ ...JSON.parse(seed.app_wheel_history),
        '小宇-TASK-eyes-2026-11-02':1, '小宇-TASK-eyes-2026-11-02_123':1,
        '小宇-HABIT-eyes-2026-11-02_456':1, '小宇-TIME_REWARD-eyes-2026-11-02-2.5X-789':2 });
    stale.app_star_history_v1 = JSON.stringify({ ...JSON.parse(seed.app_star_history_v1),
        '小宇-STAR_HABIT-eyes-2026-11-02':1, '小宇-STAR_CHECKIN-eyes-2026-11-02_123':1 });
    stale.app_stars_v1 = JSON.stringify({ 小宇:4, 小禾:1 });
    for (const [l, r] of [[stale, expected], [expected, stale]]) {
        const {data, conflicts} = mergeSyncSnapshots(seed, l, r);
        assert.deepEqual(conflicts, []);
        assert.deepEqual(data, expected);
    }
});

test('concurrent deletions merge by ID, even for the last task, without losing a new same-name task', () => {
    const fresh = habit('new');
    const a = pack({ app_tasks_v2:{ 小宇:[drop] }, app_deleted_tasks_v1:{ 小宇:{ 'eyes-am':2, previous:1 } } });
    const b = pack({ app_tasks_v2:{ 小宇:[keep] }, app_deleted_tasks_v1:{ 小宇:{ eyes:1, previous:2 } } });
    const base = pack({ app_tasks_v2:{ 小宇:[drop,keep] } });
    const merged = mergeSyncSnapshots(base,a,b);
    assert.deepEqual(merged.conflicts, []);
    assert.deepEqual(JSON.parse(merged.data.app_deleted_tasks_v1), { 小宇:{ eyes:1, 'eyes-am':2, previous:2 } });
    assert.deepEqual(JSON.parse(merged.data.app_tasks_v2), { 小宇:[] });
    const next = mergeSyncSnapshots(base, pack({ app_tasks_v2:{ 小宇:[keep,drop,fresh] } }), merged.data);
    assert.deepEqual(next.conflicts, []);
    assert.deepEqual(JSON.parse(next.data.app_tasks_v2), { 小宇:[fresh] });
    assert.equal(hasStaleTasks(merged.data, next.data), false);
    assert.equal(mergeTaskDeletions(expected, pack({app_profiles_v1:[{ name:'小宇', id:'new' }]})), null);
});

test('local demo data never creates a cloud deletion and explicit profile removal drops old markers', () => {
    const demo = pack({ app_deleted_tasks_v1: { 测试员:{ eyes:1 }, TESTER:{ eyes:2 } } });
    assert.equal(mergeTaskDeletions(demo,seed), null);
    assert.equal(hasStaleTasks(demo,seed), false);
    assert.equal(hasStaleTasks(expected,pack({app_deleted_profiles_v1:{小宇:5555}})), false);
    assert.equal(hasStaleTasks(expected,seed), true);
});

for (const kv of [true, false]) test((kv ? 'KV' : 'revision') + ' Worker blocks old tablet snapshots even with a newer clock or copied deletion marker', async t => {
    const worker = claimsWorker(false, kv);
    t.after(() => worker.dispose());
    const f = await claimFamily(worker,false);
    const send = (who, data, revision) => f.send('/',who,data,{'If-Match':'"'+revision+'"','Idempotency-Key':crypto.randomUUID()});
    const original = { ...f.data, ...seed, _syncTs:5000 };
    const pc = { ...f.data, ...expected, _syncTs:3000 };
    for (const [value, rev] of [[original,1],[pc,2]]) {
        const r = await send('child',value,rev);
        assert.equal(r.status,200,await r.text());
    }
    const read = async () => (await f.send('/','tablet')).json();
    const after = await read();
    if (kv) assert.ok(after._syncTs > original._syncTs);
    for (const old of [original, {...original,app_deleted_tasks_v1:pc.app_deleted_tasks_v1}, {...pc,app_deleted_tasks_v1:'{}'}]) {
        const res = await send('tablet',{...old,_syncTs:9000},3);
        assert.equal(res.status,409);
        assert.equal((await res.json()).code,kv ? 'TASKS_CHANGED' : 'REVISION_CONFLICT');
        assert.deepEqual(await read(),after);
    }
    const fresh = { ...after, app_user_city_v1:JSON.stringify('泉州') };
    const r = await send('tablet',fresh,3);
    assert.equal(r.status,200,await r.text());
    const saved = await read();
    for (const [key, raw] of Object.entries(expected)) assert.deepEqual(JSON.parse(saved[key]),JSON.parse(raw),key);
    assert.equal(amount(saved),amount(original));
    assert.equal(saved.app_user_city_v1,fresh.app_user_city_v1);
});
