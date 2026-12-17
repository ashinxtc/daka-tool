import test from 'node:test';
import assert from 'node:assert/strict';
import { claimsWorker, claimFamily } from './fixtures/claimFamily.js';
import { isActiveReading, needsArchiveReview, readingStatus, bookTitle, readingRevision, readingAward, readingMeter,
    progressChange, isReadToday, changeReadingTask, finishEntry, pausedEntry, resumeReading, grandKey } from '../shared/reading.js';
import { mergeReadingTaskItem, mergeReadingHistoryList } from '../src/utils/readingSync.js';
import { calculateGold } from '../shared/gold-balance.js';
import { reconcileReading } from '../server/reading-sync.js';

const day = '2026-12-17', child = '小宇';
const make = (id = 'a', cfg = {}) => ({
    id, name: '旧任务名', frequencyType: 'reading', reward: 3, startDate: day,
    readingConfig: { isReading: true, bookTitle: '昆虫记', totalPages: 200, totalChapters: 8,
        dailyTargetMinutes: 25, targetCount: 2, currentProgress: 0, notes: [], ...cfg }
});

test('legacy transitions, completed slots and pauses stay out of the in-progress list', () => {
    const done = make('b', { needsNextBook: true, lastFinishedBook: {completedDate:day} });
    const paused = make('b', { needsNextBook: true, lastFinishedBook: null });
    const swapped = make('b', { needsNextBook:false, lastFinishedBook:{completedDate:day} });
    assert.equal(readingStatus(done), 'finished');
    assert.equal(readingStatus(paused), 'paused');
    assert.deepEqual([done, paused, swapped].filter(t => isActiveReading(t,day)), [swapped]);
    assert.equal(bookTitle(swapped), '昆虫记');
    assert.equal(isReadToday(swapped, {[day]:20}, day), false);
    assert.notEqual(readingRevision(done), readingRevision(swapped));
    assert.equal(isReadToday(swapped, {}, day), false);
});

test('page and chapter completion requires a real increase to the exact target', () => {
    for (const input of ['', 0, -1, 100, 99, 100.5, 201]) {
        assert.equal(progressChange(make('a', {currentProgress:100}),input).valid, false);
    }
    assert.equal(progressChange(make(),199).finished,false);
    assert.equal(readingMeter({...make().readingConfig,currentProgress:199}).pct,99);
    assert.equal(progressChange(make(),200).finished,true);
    assert.equal(progressChange(make('b',{mode:'chapters'}),8).finished,true);
    assert.equal(progressChange(make('c',{mode:'count',currentProgress:1}),1).finished,true);
});

test('daily minutes reset independently from cumulative minutes and completion is explicit', () => {
    const t = make('d',{mode:'duration',currentProgress:400});
    assert.equal(readingMeter(t.readingConfig,{[day]:25},day).pct,100);
    assert.equal(readingMeter(t.readingConfig,{[day]:25},'2026-12-18').cur,0);
    assert.deepEqual(progressChange(t,25), {valid:true,next:425,increment:25,finished:false});
    assert.equal(progressChange(t,25,true).finished,true);
});

test('old full progress with no receipt requires review, a reached daily goal does not', () => {
    assert.equal(needsArchiveReview(make('old',{currentProgress:8,mode:'chapters'})),true);
    assert.equal(needsArchiveReview(make('old',{currentProgress:25,mode:'duration'})),false);
    assert.equal(needsArchiveReview(make('old',{currentProgress:200,needsNextBook:true})),false);
});

test('zero, due date, overdue, and already paid awards are not replaced by the default', () => {
    const cfg = { grandReward:0, overdueGrandReward:12, deadlineDate:day };
    assert.equal(readingAward(make('a',cfg),day).reward,0);
    assert.equal(readingAward(make('a',cfg),'2026-12-18').reward,12);
    assert.equal(readingAward(make('a',{...cfg,grandRewardClaimed:true}),'2026-12-18').reward,0);
});

test('pause and resume preserve identity, progress, deadline, notes and the other active book', () => {
    const other = make('a',{currentProgress:36});
    const task = make('b',{currentProgress:68,deadlineDate:day,notes:['笔记']});
    const paused = changeReadingTask(task,{status:'paused'});
    const entry = pausedEntry(paused,day);
    const resumed = resumeReading([other,paused],entry,day);
    assert.equal(resumed.id,'b');
    assert.equal(resumed.readingConfig.currentProgress,68);
    assert.deepEqual(resumed.readingConfig.notes,['笔记']);
    assert.equal(resumed.readingConfig.deadlineDate,day);
    assert.equal(isActiveReading(resumed,day),true);
    assert.equal(mergeReadingTaskItem(paused,resumed).earlyCompleted,false);
    assert.equal(other.readingConfig.currentProgress,36);
    assert.equal(resumeReading([other],entry,day),null);
    const orphan = {id:'lost',taskId:'a',bookTitle:'古书',currentProgress:38};
    for (const tasks of [[],[other]]) {
        const restored=resumeReading(tasks,orphan,day);
        assert.notEqual(restored.id,other.id);
        assert.equal(restored.readingConfig.currentProgress,38);
    }
});

test('same-title readings and their quotes stay separate, removal targets exactly one id', () => {
    const entries = ['a','b'].map(id => finishEntry(changeReadingTask(make(id),{
        status:'finished', currentProgress:200, notes:[id], deadlineDate:day, paidReward:30
    }),day));
    const merged=mergeReadingHistoryList(entries,[entries[0]]);
    assert.equal(merged.length,2);
    assert.deepEqual(merged.map(b=>b.quotes),[['a'],['b']]);
    assert.deepEqual(mergeReadingHistoryList([],merged,{book_a:Date.now()}),[entries[1]]);
    const old = make('a',{bookTitle:'旧书',notes:['旧书']});
    assert.deepEqual(mergeReadingTaskItem(old,make('a',{notes:['新书']})).readingConfig.notes,['新书']);
});

function completed(data,note,amount) {
    const t=changeReadingTask(make(), {status:'finished',completedDate:day,deadlineDate:day,
        paidReward:amount,currentProgress:200,notes:[note],grandRewardClaimed:true});
    return {...data,app_tasks_v2:JSON.stringify({[child]:[t]}),
        app_reading_history_v1:JSON.stringify({[child]:[finishEntry(t,day)]}),
        app_checkins_v2:JSON.stringify({[child]:{a:{[day]:[{m:0,u:0,t:0}]}}}),
        app_star_history_v1:JSON.stringify({[child+'-STAR_CHECKIN-a-'+day]:3}),
        app_wheel_history:JSON.stringify({...JSON.parse(data.app_wheel_history),
            [grandKey(child,'a')]:amount,[child+'-TASK-a-'+day]:3})};
}

test('serialized production Worker keeps one prize, one daily award, and both notes after concurrent completions and a stale write', async t => {
    const worker=claimsWorker(false,true);
    t.after(()=>worker.dispose());
    const {send,data}=await claimFamily(worker,false);
    const inputs=[completed(data,'电脑',30),completed(data,'平板',12)];
    const responses=await Promise.all(inputs.map((v,i)=>send('/',i?'tablet':'child',v)));
    assert.deepEqual(responses.map(r=>r.status),[200,200]);
    const first = await (await send('/','child')).json();
    const firstAward = JSON.parse(first.app_wheel_history)[grandKey(child,'a')];
    assert.ok([12,30].includes(firstAward));
    const stale = {...data,app_tasks_v2:JSON.stringify({[child]:[make()]})};
    assert.equal((await send('/','child',stale)).status,200);
    const saved=await (await send('/','tablet')).json();
    const history=JSON.parse(saved.app_wheel_history);
    const books=JSON.parse(saved.app_reading_history_v1)[child];
    const tasks=JSON.parse(saved.app_tasks_v2);
    assert.equal(books.length,1);
    assert.deepEqual(books[0].quotes.sort(),['平板','电脑'].sort());
    assert.equal(books[0].grandReward,firstAward);
    assert.equal(readingStatus(tasks[child][0]),'finished');
    assert.deepEqual(Object.entries(history).filter(([k])=>k.includes('READING_GRAND')),[[grandKey(child,'a'),firstAward]]);
    assert.equal(calculateGold(JSON.parse(saved.app_checkins_v2),history,child,{},tasks),3280+firstAward+3);
    assert.equal(history['小禾-BASE-1792000000000'],200);
    assert.equal(saved.app_authorized_parents_v1,data.app_authorized_parents_v1);
});

test('ordinary snapshots are untouched and a removed child is not restored', () => {
    const other = {app_tasks_v2:'{}',app_profiles_v1:'[]',app_wheel_history:'{}'};
    const next = structuredClone(other);
    reconcileReading(other,next);
    assert.deepEqual(next,other);
    reconcileReading(completed(other,'笔记',30),next);
    assert.deepEqual(next,other);
});
