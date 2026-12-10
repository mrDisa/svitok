import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function goalSession(data = new Map(), Date = globalThis.Date, toasts = [], dailyDates = []) {
  const source = fs.readFileSync(new URL('../onboarding.js',import.meta.url),'utf8');
  const ctx = vm.createContext({
    store:{get:(k,d)=>data.get(k)??d,set:(k,v)=>data.set(k,v)},Date,document:{hidden:false},
    Daily:{completedDays:()=>dailyDates},
    $:s=>s === '#onb' ? {hidden:true} : null,toast:msg=>toasts.push(msg),
  });
  vm.runInContext(source.slice(0,source.indexOf('const PushOnboarding'))+'\nthis.goal=Goal;',ctx);
  return ctx.goal;
}
test('один стих учитывается один раз за сессию, даже после перечитывания прогресса', () => {
  const goal=goalSession();goal.count('verse-a');goal.count('verse-a');
  assert.equal(goal.stats().n,1);
  goal.reload();goal.count('verse-a');goal.count('verse-b');
  assert.equal(goal.stats().n,2);
});
test('новый запуск допускает повторное чтение; стих без ID не засчитывается', () => {
  const data=new Map();const a=goalSession(data);a.count('verse-a');a.count();
  assert.equal(a.stats().n,1);
  const b=goalSession(data);b.count('verse-a');assert.equal(b.stats().n,2);
});
test('карточка активного плана открывает обзор, чтение запускается отдельной кнопкой', () => {
  const source=fs.readFileSync(new URL('../plans.js',import.meta.url),'utf8');
  const data=new Map([['plans',{john21:{started:Date.now(),done:[0]}}]]);
  const root={innerHTML:'',scrollTop:0};const opened=[];
  const books=JSON.parse(fs.readFileSync(new URL('../data/books.json',import.meta.url),'utf8'));
  const ctx=vm.createContext({
    store:{get:(k,d)=>data.get(k)??d,set:(k,v)=>data.set(k,v)}, BOOKS:books,
    bibleEl:()=>root,bibleRoute:{},animateBibleRoute(){},esc:String,plural:()=>'',I:{back:'',next:''},$:()=>null,
    openChapter:(...args)=>opened.push(args),chLabel:()=>'',
  });
  vm.runInContext(source+'\nthis.plans=Plans;',ctx);
  function click(selector, dataset){return ctx.plans.onClick({target:{closest:s=>s===selector?{dataset}:null}});}
  click('[data-plan-read]',{planRead:'john21'});
  assert.match(root.innerHTML,/Евангелие от Иоанна/);assert.match(root.innerHTML,/data-plan-day="1"/);
  assert.equal(opened.length,0);assert.equal(ctx.bibleRoute.view,'plan');
  click('[data-plan-day]',{planId:'john21',planDay:'1'});
  assert.deepEqual(opened,[[42,2]]);
});

test('возврат к уже просмотренной карточке ленты не увеличивает счётчик второй раз', () => {
  const goal=goalSession();let clock=0;
  const card=key=>({dataset:{key},classList:{add(){},remove(){}}});
  const a=card('a'),b=card('b');const cards=[a,b,...Array.from({length:6},(_,i)=>card('extra'+i))];
  const ctx=vm.createContext({
    activeCard:null,activeSince:0,returnVerseCard:null,performance:{now:()=>clock},Goal:goal,currentTopic:'hope',
    cardItems:new Map([['a',{id:'verse-a'}],['b',{id:'verse-b'}]]),
    S:{hinted:true},feedEl:()=>({}),$$:()=>cards,syncScenes(){},
  });
  const source=fs.readFileSync(new URL('../app.js',import.meta.url),'utf8');
  vm.runInContext(source.slice(source.indexOf('function onCardActive('),source.indexOf('function toggleLike(')),ctx);
  ctx.onCardActive(a);clock=3000;ctx.onCardActive(b);assert.equal(goal.stats().n,1);
  clock=6000;ctx.onCardActive(a);clock=9000;ctx.onCardActive(b);
  assert.equal(goal.stats().n,2);
});

test('история серии сохраняет рекорд и объединяет дни с другого устройства', () => {
  const d = new Date(), key = n => { const t = new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); return [t.getFullYear(),t.getMonth()+1,t.getDate()].join('-'); };
  const data = new Map([['streak',{last:key(-2),count:4}]]);
  const goal = goalSession(data);
  assert.equal(goal.stats().streak,4);
  assert.equal(goal.stats().best,4);
  const merged = goal.mergeStreak({days:[key(-3),key(-2)],best:2},{days:[key(-1),key(0)],best:2});
  assert.equal(merged.count,4);
  assert.equal(merged.best,4);
  assert.equal(merged.days.length,4);
  assert.equal((goal.calendarHTML().match(/class="reading-cell/g)||[]).length,28);
});

test('защита воскресенья доступна независимо от защиты новой недели', () => {
  let localDay = 7;
  class Date extends globalThis.Date {
    constructor(...args) { super(...(args.length ? args : [2026, 11, localDay, 12])); }
  }
  const toasts = [], data = new Map([['onboarded',true], ['goal',5], ['streak',{last:'2026-12-5',count:14}]]);
  const goal = goalSession(data, Date, toasts);
  goal.checkGuestFreezeNotice();
  goal.checkGuestFreezeNotice();
  assert.equal(toasts.filter(msg => msg.includes('серия сохранена')).length,1);
  assert.equal(goal.stats().streak,14);
  assert.equal(goal.stats().freezeAvailable,true);
  assert.equal(goal.dayDetails('2026-12-6').protected,true);
  assert.equal(goal.dayDetails('2026-12-6').done,false);
  assert.match(goal.calendarHTML('2026-12-6'),/is-protected/);
  for (const id of ['a','b','c','d','e']) goal.count(id);
  assert.equal(goal.stats().streak,15);
  localDay = 9;
  assert.equal(goal.stats().streak,15);
  assert.equal(goal.stats().freezeAvailable,false);
  for (const id of ['a','b','c','d','e']) goal.count(id);
  localDay = 11;
  assert.equal(goal.stats().streak,0);
  assert.equal(goal.stats().best,16);
  assert.equal(goal.dayDetails('2026-12-10').protected,false);
  localDay = 15;
  assert.equal(goal.stats().streak,0);
  assert.equal(goal.stats().freezeAvailable,true);
});

test('защита аккаунта появляется только после серверного подтверждения', () => {
  class Date extends globalThis.Date {
    constructor(...args) { super(...(args.length ? args : [2026, 11, 10, 12])); }
  }
  const data = new Map([['streak',{last:'2026-12-8',count:4}]]);
  const goal = goalSession(data, Date);
  goal.setFreezeAccount('alice');
  assert.equal(goal.stats().streak,0);
  assert.equal(goal.stats().freezeAvailable,null);
  goal.setFreezeAccount('alice',{today:'2026-12-10',last:'2026-12-8',count:4,best:4,protected:['2026-12-9'],notice:true});
  assert.equal(goal.stats().streak,4);
  assert.equal(goal.stats().freezeAvailable,false);
  assert.equal(goal.dayDetails('2026-12-9').protected,true);
  assert.equal(data.get('streakFreeze:alice').notice,undefined);
  goal.setFreezeAccount('bob');
  assert.equal(goal.dayDetails('2026-12-9').protected,false);
});

test('неделя совпадает с календарём и считает чтение и цель по одному разу за день', () => {
  let day = 11;
  class Date extends globalThis.Date {
    constructor(...args) { super(...(args.length ? args : [2026, 11, day, 12])); }
  }
  const dates = ['2026-12-07', '2026-12-09', '2026-12-12'];
  const data = new Map([
    ['streak',{days:['2026-12-7']}],
    ['guestStreakFreeze',{from:'2026-12-10',protected:['2026-12-10']}],
  ]);
  const goal = goalSession(data, Date, [], dates);
  const states = () => Array.from(goal.weekActivity(), entry => entry.state);
  assert.deepEqual(states(), ['done','missed','done','protected','today','future','future']);
  assert.equal(goal.dayDetails('2026-12-9').readingDone,true);
  assert.equal(goal.dayDetails('2026-12-9').done,false);
  assert.match(goal.calendarHTML(), /class="reading-cell is-read" data-f="reading-day" data-date="2026-12-9"/);
  dates.push('2026-12-11');
  assert.deepEqual(states(), ['done','missed','done','protected','done','future','future']);
  day = 14;
  assert.deepEqual(states(), ['today','future','future','future','future','future','future']);
});
test('пропущенные дни не исчезают при чтении следующих дней', () => {
  const source = fs.readFileSync(new URL('../plans.js',import.meta.url),'utf8');
  const now = new Date(), start = new Date(now.getFullYear(),now.getMonth(),now.getDate()-3,12).getTime();
  const data = new Map([['plans',{john21:{started:start,done:[0,2]}}]]);
  const root={innerHTML:'',scrollTop:0}; const opened=[];
  const books=JSON.parse(fs.readFileSync(new URL('../data/books.json',import.meta.url),'utf8'));
  const ctx=vm.createContext({store:{get:(k,d)=>data.get(k)??d,set:(k,v)=>data.set(k,v)},BOOKS:books,bibleEl:()=>root,bibleRoute:{},animateBibleRoute(){},esc:String,plural:()=>'',I:{back:'',next:''},$:()=>null,openChapter:(...a)=>opened.push(a),chLabel:()=>''});
  vm.runInContext(source+'\nthis.plans=Plans;',ctx);
  ctx.plans.renderPlan('john21');
  assert.match(root.innerHTML,/Пропущенные дни · 1/);
  assert.match(root.innerHTML,/Пропущен/);
  assert.match(root.innerHTML,/Сегодня/);
  ctx.plans.onClick({target:{closest:s=>s==='[data-plan-day]'?{dataset:{planId:'john21',planDay:'1'}}:null}});
  assert.deepEqual(opened,[[42,2]]);
  assert.deepEqual(data.get('plans').john21.done,[0,2]);
});

test('календарь хранит известное число стихов, показывает серию выбранного дня и не выдумывает старые данные', () => {
  const d = new Date(), key = n => { const t = new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); return [t.getFullYear(),t.getMonth()+1,t.getDate()].join('-'); };
  const data = new Map([['goal',5],['streak',{last:key(-1),count:2}]]);
  const goal = goalSession(data);
  assert.equal(goal.dayDetails(key(-1)).series,2);
  assert.equal(goal.dayDetails(key(-1)).n,null);
  goal.count('a'); goal.count('b');
  assert.equal(goal.dayDetails(key(0)).n,2);
  assert.equal(goal.dayDetails(key(0)).done,false);
  for (const v of ['c','d','e']) goal.count(v);
  assert.equal(goal.dayDetails(key(0)).series,3);
  assert.equal(goal.dayDetails(key(0)).goal,5);
  assert.equal(goalSession(data).dayDetails(key(0)).n,5);
  assert.equal(goal.dayDetails(key(1)),null);
  const html = goal.calendarHTML(key(-1));
  assert.ok(html.includes('data-date="'+key(-1)+'" aria-pressed="true"'));
  assert.match(html,/2 дня подряд на эту дату/);
  assert.match(html,/Количество стихов не записано/);
});
