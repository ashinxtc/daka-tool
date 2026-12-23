import { test, expect } from '@playwright/test';

const child = '小宇';
const time = (day, clock = '08:30:00') => new Date('2026-12-' + day + 'T' + clock + '+08:00');
const tasks = [
    {id:'math', name:'口算一页', frequencyType:'daily_must', reward:2},
    {id:'card', name:'认字', frequencyType:'daily_must', reward:1},
    {id:'book', name:'读物', frequencyType:'reading', reward:2,
        readingConfig:{isReading:true, bookTitle:'读物', mode:'pages', totalPages:120, currentProgress:36}},
    {id:'habit', name:'早操', frequencyType:'habit', reward:0, habitConfig:{isHabit:true, mode:'check'}}
];

async function start(page, day, extra = {}) {
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        return url.hostname === '127.0.0.1' && !url.pathname.startsWith('/api/') ? route.continue() : route.abort();
    });
    await page.clock.setFixedTime(time(day));
    await page.addInitScript(data => {
        if (localStorage.getItem('seeded')) return;
        localStorage.setItem('seeded','1');
        localStorage.setItem('device_graphics_quality_v1','economy');
        for (const [k,v] of Object.entries(data)) localStorage.setItem(k,JSON.stringify(v));
    }, {
        app_profiles_v1:[{id:'yu', name:child, theme:'sky'}], app_tasks_v2:{[child]:tasks},
        app_global_dates:{start:'2026-12-01',end:'2027-01-31'},
        app_checkins_v2:{}, app_wheel_history:{}, app_notified_levels:{[child]:100},
        app_achievements_v1:{[child]:{first_blood:'2026-12-01'}},
        app_evil_auto_trigger:false, app_gamification_config_v1:{firstBloodEnabled:false, comboEnabled:false, timeRewardEnabled:false},
        ...extra
    });
    await page.goto('/');
    await expect(page.locator('main')).toBeVisible();
}

async function progress(page) {
    return page.evaluate(child => {
        const read = k => JSON.parse(window.storage.getItem(k) || 'null');
        return {
            stats:read('app_stats_v1')?.[child] ?? null,
            checks:read('app_checkins_v2')?.[child] ?? {},
            badge:read('app_achievements_v1')?.[child]?.early_bird ?? null,
            milestones:(read('app_milestones_v1') || []).filter(m => m.member === child && m.title?.includes('早起的鸟儿')).length
        };
    }, child);
}

async function enterMinutes(page) {
    const row = page.locator('tr').filter({hasText:'口算一页'}).first();
    await page.getByRole('button',{name:'本月', exact:true}).first().click();
    await expect(row).toBeVisible();
    const index = await page.locator('thead tr').first().evaluate(row =>
        Array.from(row.children).findIndex(c => /今天|今·/.test(c.textContent)));
    expect(index).toBeGreaterThan(0);
    const cell = row.locator('td').nth(index).locator('button').first();
    await cell.evaluate(el => el.scrollIntoView({block:'center',inline:'center',behavior:'instant'}));
    await cell.click();
    await page.locator('input[placeholder="30"]:visible').first().fill('15');
}

test('a save during sync survives reload, reading and a zero-gold habit finish the streak', async ({page}) => {
    test.setTimeout(60000);
    await start(page,21);
    await enterMinutes(page);
    await page.evaluate(() => {
        window._syncReloading = true;
        window.dispatchEvent(new Event('_syncDataMerged'));
    });
    await page.getByRole('button',{name:/确认打卡/}).last().click();
    await expect.poll(() => progress(page)).toMatchObject({stats:{earlyBirdStreak:1}, checks:{math:{'2026-12-21':15}}});
    await page.clock.setFixedTime(time(22));
    await page.reload();
    const section = page.getByRole('region',{name:'伴读书阁专栏'});
    await expect(section).toBeVisible();
    const show = section.getByRole('button',{name:'展开在读书目'});
    if (await show.isVisible()) await show.click();
    await page.getByRole('button',{name:'记录今日阅读进度'}).first().click();
    const dialog = page.getByRole('dialog',{name:'记录伴读'});
    await dialog.getByRole('spinbutton').fill('42');
    await dialog.locator('[type=submit]').click();
    await expect.poll(() => progress(page)).toMatchObject({stats:{earlyBirdStreak:2}, badge:null});
    await page.clock.setFixedTime(time(23,'08:59:59'));
    await page.reload();
    await page.getByTestId('habit-floating-btn').click();
    await page.getByText('点击打卡',{exact:true}).first().click();
    const expected = {stats:{earlyBirdStreak:3}, badge:'2026-12-23', milestones:1};
    await expect.poll(() => progress(page)).toMatchObject(expected);
    await page.reload();
    await expect.poll(() => progress(page)).toMatchObject(expected);
    await page.locator('button[title="成就墙"]:visible').first().click();
    await expect(page.getByText('早起的鸟儿',{exact:true})).toBeVisible();
});

test('an offline day arriving on sync unlocks once without another check-in', async ({page}) => {
    await start(page,24,{app_stats_v1:{[child]:{
        earlyBirdDays:{'2026-12-21':'07:10:00','2026-12-23':'08:45:00'},
        earlyBirdStreak:1,earlyBirdLastDate:'2026-12-23'
    }}});
    await page.evaluate(async child => {
        const { commitDurable, flushPendingState } = await import('/src/utils/storage.js');
        flushPendingState();
        const cloud = {app_stats_v1:JSON.stringify({[child]:{earlyBirdDays:{'2026-12-22':'08:00:00'}}})};
        const result = window._resolveSyncMerge(cloud,window.storage.getAllSyncData(),{},0);
        commitDurable(result.writes);
        window.dispatchEvent(new Event('_syncDataMerged'));
    },child);
    const expected = {stats:{earlyBirdStreak:3,earlyBirdLastDate:'2026-12-23'},badge:'2026-12-24',milestones:1};
    await expect.poll(() => progress(page)).toMatchObject(expected);
    await page.reload();
    await expect.poll(() => progress(page)).toMatchObject(expected);
});

test('editing an existing duration before 9 cannot mint morning credit', async ({page}) => {
    await start(page,21,{app_checkins_v2:{[child]:{math:{'2026-12-21':5}}}});
    await enterMinutes(page);
    await page.getByRole('button',{name:/保存修改/}).last().click();
    await expect.poll(() => progress(page)).toMatchObject({checks:{math:{'2026-12-21':15}}});
    expect((await progress(page)).stats?.earlyBirdLastDate).toBeUndefined();
});
