import { test, expect, chromium, devices } from '@playwright/test';
import { claimFamily, claimsWorker } from '../fixtures/claimFamily.js';
import { calculateGold } from '../../shared/gold-balance.js';

const child = '小宇';
const habit = { name: '眼保健操', frequencyType: 'habit', reward: 1, habitConfig: { isHabit: true, mode: 'check' } };
const keys = ['app_tasks_v2', 'app_checkins_v2', 'app_repaired_checkins_v1', 'app_wheel_history', 'app_star_history_v1', 'app_deleted_tasks_v1', 'app_stars_v1'];

function inspect(snapshot) {
    const [tasks, checks, repaired, gold, stars, deleted, totalStars] = keys.map(key => JSON.parse(snapshot[key] ?? 'null'));
    return {
        ids: tasks[child].map(t => t.id),
        deleted: Object.keys(deleted?.[child] || {}),
        checks, repaired, gold, stars, storedStars: totalStars?.[child] ?? null,
        balance: calculateGold(checks, gold, child, {}, tasks),
        starCount: Object.entries(stars).reduce((sum, [id, value]) => sum + (id.startsWith(child + '-STAR_') ? value : 0), 0),
    };
}

for (const inFlight of [false, true]) test('duplicate deletion survives ' +
    (inFlight ? 'an overlapping tablet upload and retry' : 'a stale tablet reopening and uploading'), async ({ browser, browserName, baseURL }) => {
    test.setTimeout(90000);
    const worker = claimsWorker(false, true);
    const contexts = [];
    const errors = [];
    const duplicate = inFlight ? 'spare' : 'eyes';
    let desktopBrowser, release, holdPost;
    const paused = new Promise(resolve => { release = resolve; });
    try {
        const f = await claimFamily(worker, false);
        const seed = {
            app_tasks_v2: { [child]: [{ ...habit, id: 'eyes-am' }, { ...habit, id: duplicate }] },
            app_checkins_v2: { [child]: { 'eyes-am': { '2026-12-21': 1, '2026-12-22': 1 } } },
            app_repaired_checkins_v1: { [child]: { 'eyes-am': { '2026-12-21': true } } },
            app_wheel_history: { [child + '-HABIT-eyes-am-2026-12-21_1797836600000']: 1, [child + '-HABIT-eyes-am-2026-12-22_1797922900000']: 1 },
            app_stars_v1: { [child]: 2 },
            app_star_history_v1: { [child + '-STAR_HABIT-eyes-am-2026-12-21']: 1, [child + '-STAR_HABIT-eyes-am-2026-12-22']: 1 },
            app_global_dates: { start: '2026-12-01', end: '2027-01-31' },
            app_profiles_v1: [{ name: child, id: 'yu', theme: 'sky' }],
            app_achievements_v1: { [child]: { first_blood: '2026-12-21', daily_done: '2026-12-21', curious: '2026-12-21' } },
        };
        for (const [k, v] of Object.entries(seed)) f.data[k] = JSON.stringify(v);
        f.data._syncTs = 1;
        // A stale upload must not undo yesterday's check-in on the original habit.
        const tabletSeed = inFlight ? {
            ...f.data,
            app_checkins_v2: JSON.stringify({ [child]: { 'eyes-am': { '2026-12-21': 1 } } }),
            app_wheel_history: JSON.stringify({ [child + '-HABIT-eyes-am-2026-12-21_1797836600000']: 1 }),
            app_star_history_v1: JSON.stringify({ [child + '-STAR_HABIT-eyes-am-2026-12-21']: 1 }),
            app_stars_v1: JSON.stringify({ [child]: 1 }),
        } : f.data;
        const kv = await worker.getKVNamespace('DAKA_SYNC');
        await kv.put('sync:' + f.code, JSON.stringify(tabletSeed));
        const snapshot = async () => inspect(await (await f.send('/', 'child')).json());
        const read = async p => inspect(await p.evaluate(keys => Object.fromEntries(keys.map(k => [k, window.storage.getItem(k)])), keys));
        const initial = inspect(f.data);
        const expected = { ...initial, ids: ['eyes-am'], deleted: [duplicate] };
        async function open(engine, device) {
            const ctx = await engine.newContext({ ...devices[device], baseURL, timezoneId: 'Asia/Shanghai', locale: 'zh-CN', serviceWorkers: 'block' });
            contexts.push(ctx);
            const p = await ctx.newPage();
            p.on('pageerror', err => errors.push(err.message));
            await ctx.route('**/*', async route => {
                const req = route.request(), url = new URL(req.url());
                if (url.hostname === '127.0.0.1' && !url.pathname.startsWith('/api/')) return route.continue();
                if (url.hostname !== 'sync.daka-tool.top' || url.searchParams.get('code') !== f.code) return route.abort();
                if (holdPost && device === 'iPad (gen 7)' && req.method() === 'POST' && url.pathname === '/') {
                    holdPost();
                    holdPost = null;
                    await paused;
                }
                const res = await worker.dispatchFetch(url.href, { method: req.method(), headers: req.headers(), body: req.postData() ?? undefined });
                return route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: await res.text() });
            });
            await p.clock.setFixedTime(new Date('2026-12-23T12:00:00+08:00'));
            await p.addInitScript(({ data, code }) => {
                if (location.hostname !== '127.0.0.1') return;
                if (localStorage.getItem('seeded')) return;
                localStorage.setItem('seeded', '1');
                for (const [key, value] of Object.entries(data)) localStorage.setItem(key, value);
                localStorage.setItem('device_graphics_quality_v1', 'economy');
                localStorage.setItem('app_sync_code', JSON.stringify(code));
            }, { data: device === 'iPad (gen 7)' ? tabletSeed : f.data, code: f.code });
            return p;
        }
        const visit = async p => {
            const pull = p.waitForResponse(r => r.request().method() === 'GET' && new URL(r.url()).pathname === '/' &&
                new URL(r.url()).searchParams.get('code') === f.code && r.ok());
            await p.goto('/');
            await pull;
            const award = p.getByRole('button', { name: /恭领敕赏/ });
            if (await award.isVisible()) await award.click();
            await p.getByRole('button', { name: '添加 / 调整任务与目标' }).click({ timeout: 10000 });
            await expect(p.getByRole('heading', { name: '任务管理' })).toBeVisible();
        };
        const rows = p => p.getByRole('list', { name: '进行中的任务' }).getByRole('listitem');
        desktopBrowser = browserName === 'chromium' ? browser : await chromium.launch();
        const pc = await open(desktopBrowser, 'Desktop Chrome');
        const tablet = await open(browser, 'iPad (gen 7)');
        await visit(tablet);
        await expect(rows(tablet)).toHaveCount(2);
        expect(await read(tablet)).toEqual(inspect(tabletSeed));
        let rejected;
        if (inFlight) {
            const started = new Promise(resolve => { holdPost = resolve; });
            rejected = tablet.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/' && r.status() === 409);
            await tablet.evaluate(() => window.triggerSyncUpload(true));
            await started;
            await kv.put('sync:' + f.code, JSON.stringify({ ...f.data, _syncTs: 2 }));
        } else {
            await tablet.goto('about:blank');
        }
        await visit(pc);
        pc.once('dialog', dialog => dialog.accept());
        await rows(pc).filter({ hasText: '暂无打卡记录' }).getByRole('button', { name: '删除', exact: true }).click();
        await expect(rows(pc)).toHaveCount(1);
        await expect.poll(snapshot, { timeout: 15000 }).toEqual(expected);
        expect(await read(pc)).toEqual(expected);
        await pc.goto('about:blank');

        if (inFlight) {
            release();
            expect((await (await rejected).json()).code).toBe('TASKS_CHANGED');
        } else {
            await visit(tablet);
        }
        await expect(rows(tablet)).toHaveCount(1);
        await expect.poll(() => read(tablet)).toEqual(expected);
        const upload = tablet.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/' && r.ok());
        await tablet.evaluate(() => window.triggerSyncUpload(true));
        await upload;
        expect(await snapshot()).toEqual(expected);
        await tablet.goto('about:blank');
        for (const p of [pc, tablet]) {
            await visit(p);
            await expect(rows(p)).toHaveCount(1);
            expect(await read(p)).toEqual(expected);
        }
        expect(await snapshot()).toEqual(expected);
        expect(errors).toEqual([]);
    } finally {
        release();
        await Promise.allSettled(contexts.map(ctx => ctx.close()));
        if (desktopBrowser && desktopBrowser !== browser) await desktopBrowser.close();
        await worker.dispose();
    }
});
