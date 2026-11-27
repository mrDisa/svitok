import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function goalSession(data = new Map()) {
  const source = fs.readFileSync(new URL('../onboarding.js',import.meta.url),'utf8');
  const ctx = vm.createContext({store:{get:(k,d)=>data.get(k)??d,set:(k,v)=>data.set(k,v)},$:()=>null,toast(){}});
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
    activeCard:null,activeSince:0,performance:{now:()=>clock},Goal:goal,currentTopic:'hope',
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
  assert.equal(goal.stats().streak,0);
  assert.equal(goal.stats().best,4);
  const merged = goal.mergeStreak({days:[key(-3),key(-2)],best:2},{days:[key(-1),key(0)],best:2});
  assert.equal(merged.count,4);
  assert.equal(merged.best,4);
  assert.equal(merged.days.length,4);
  assert.equal((goal.calendarHTML().match(/class="reading-cell/g)||[]).length,28);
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
