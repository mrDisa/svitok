/* Проверки целостности текстов, слияния личных записей и конкурентной синхронизации.
   Запуск: node tools/test_daily.cjs. Сеть и реальные аккаунты не используются. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const ctx = vm.createContext({});
vm.runInContext(read('daily.js') + '\nthis.model = DevotionState;', ctx);
const { normalize, merge } = ctx.model;
const field = (value, at) => ({ value, at });
const entry = extra => ({ lesson: 'care', started: 1, ...extra });
const key = '2026-12-02';
let tests = 0;
function test(name, fn) { fn(); tests++; console.log(`✓ ${name}`); }

test('Все семь отрывков дословно совпадают с локальным текстом Библии', () => {
  const lessons = JSON.parse(read('data/daily-readings.json'));
  assert.equal(lessons.length, 7);
  assert.equal(new Set(lessons.map(x => x.id)).size, 7);
  for (const lesson of lessons) {
    const source = JSON.parse(read(`data/bible/${String(lesson.b+1).padStart(2,'0')}.json`));
    assert.deepEqual(lesson.verses, source.c[lesson.c-1].slice(lesson.v1-1, lesson.v2));
    for (const key of ['title','context','question','action']) assert.ok(typeof lesson[key] === 'string' && lesson[key].trim());
    assert.ok(fs.existsSync(path.join(root,`img/art/${lesson.art}.jpg`)));
  }
});
test('Мысль и вечерняя запись с разных устройств не перезаписывают друг друга', () => {
  const a = { [key]: entry({ thought:field('Мысль',3) }) }, b = { [key]:entry({ evening:field('Вечер',4) }) };
  assert.equal(merge(a,b)[key].thought.value,'Мысль');
  assert.equal(merge(a,b)[key].evening.value,'Вечер');
  assert.deepEqual(plain(merge(a,b)),plain(merge(b,a)));
});
test('Удаление текста сохраняется при конфликте со старым непустым полем', () => {
  const result = merge({ [key]: entry({ thought:field('',5) }) },{ [key]:entry({ thought:field('Старое',4) }) });
  assert.equal(result[key].thought.value,'');
});
test('Метка удаления не даёт старому устройству восстановить скрытую запись', () => {
  assert.equal(merge({[key]:entry({deleted:field(true,8)})},{[key]:entry({deleted:field(false,1)})})[key].deleted.value,true);
});
test('Слияние идемпотентно; равные часы разрешаются одинаково в обе стороны', () => {
  const a = {[key]:entry({thought:field('А',5)})}, b = {[key]:entry({thought:field('Б',5)})};
  assert.deepEqual(plain(merge(a,a)),a);
  assert.deepEqual(plain(merge(a,b)),plain(merge(b,a)));
});
test('Повреждённые записи отбрасываются; текст ограничен, неверный этап исправлен', () => {
  assert.deepEqual(plain(normalize({bad:{},[key]:entry({thought:field('x'.repeat(800),2),stage:field('bad',2)})})),{[key]:entry({thought:field('x'.repeat(600),2),stage:field('read',2)})});
});
test('Service Worker включает новые файлы и чтения в офлайн-оболочку', () => {
  for (const file of ['daily.js','daily.css','data/daily-readings.json']) assert.ok(read('sw.js').includes(`'${file}'`));
  const version = read('sw.js').match(/const VERSION = 'svitok-v(\d+)'/);
  assert.ok(version && Number(version[1]) >= 95, 'Версия офлайн-оболочки должна включать ежедневное чтение');
});

// Настоящие функции collect/push/pull Social с подменённым транспортом Supabase.
// Два клиента используют один сервер; один update намеренно сталкивается с новой версией.
const fakeView = {classList:{contains:()=>false}};
let remote = {data:{devotions:{}},updated_at:'2026-12-02T00:00:00.000Z'}, seq=1, conflict=null, fail=false;
const writes=[];
function fakeSB() {
  return { from(table) {
    assert.equal(table,'user_state');
    let action='select', body, filters={};
    const q={
      select(){return q;},eq(k,v){filters[k]=v;return q;},
      insert(v){action='insert';body=v;return q;},update(v){action='update';body=v;return q;},
      async maybeSingle(){
        if(fail)return {error:{code:'NETWORK'}};
        if(action==='select')return {data:plain(remote),error:null};
        if(action==='insert'&&remote)return {error:{code:'23505'}};
        if(conflict){const next=conflict;conflict=null;next();}
        if(action==='update'&&filters.updated_at!==remote.updated_at)return {data:null,error:null};
        remote={data:body.data,updated_at:`2026-12-02T00:00:${String(seq++).padStart(2,'0')}.000Z`};writes.push(plain(remote));
        return {data:{updated_at:remote.updated_at},error:null};
      }
    };return q;
  }};
}
function client(owner) {
  let records={}, status='';const storage=new Map();
  const Daily={ collect:()=>plain(records), merge, apply:v=>{records=merge(records,v);},synced:s=>{status=s;} };
  const store={get:(k,d)=>storage.has(k)?storage.get(k):d,set:(k,v)=>{storage.set(k,v);return true;}};
  const scope=vm.createContext({window:{},setTimeout,clearTimeout,Date,Map,Set,console,Daily,store,S:{},Goal:{mergeStreak:()=>({}),reload(){},canShowFreezeNotice:()=>false},$:()=>fakeView});
  const source=read('social.js').replace('    init, render,','    __test: { push, pull, collect, configure: (transport, profile) => { sb=transport; me=profile; } },\n    init, render,');
  vm.runInContext(source+'\nthis.social=Social;',scope);
  scope.social.__test.configure({...fakeSB(),rpc:async()=>({error:{code:"PGRST202"}})},{id:owner});
  return {api:scope.social.__test,set:v=>{records=v;},get:()=>records,status:()=>status};
}
function dailyClient() {
  const storage=new Map(), listeners={}, inputListeners={}, counts=[];
  const view={innerHTML:'',scrollTop:0,contains:()=>false,querySelector:()=>null,addEventListener:(type,fn)=>{inputListeners[type]=fn;}};
  const status={textContent:''}, app={dataset:{tab:'today'}}, identity={me:null};
  let saving=true;
  const scope=vm.createContext({
    Date,Map,Set,console,Social:identity,ART_BY_ID:new Map(),I:{book:'',text:'',heart:'',image:'',back:'',close:'',next:''},
    dayIndex:()=>Math.floor(Date.now()/86400000),
    esc:s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),
    store:{get:(k,d)=>storage.get(k)??d,set:(k,v)=>{if(!saving)return false;storage.set(k,plain(v));return true;}},
    $:selector=>selector==='#today'?view:selector==='#app'?app:selector==='#daily-save-status'?status:selector==='h1'?{focus(){}}:null,
    Goal:{count:id=>counts.push(id),weekActivity:()=>[]},
    document:{activeElement:null,addEventListener:(type,fn)=>{listeners[type]=fn;}},
    window:{addEventListener(){}},
    loadJSON:async()=>JSON.parse(read('data/daily-readings.json')),
  });
  const source=read('daily.js').replace('return { init, render, refreshWeek,','return { __test:{load,start,change,finish}, init, render, refreshWeek,');
  vm.runInContext(source+'\nthis.daily=Daily;',scope);
  return {api:scope.daily,identity,view,status,counts,storage,noStorage:()=>{saving=false;}};
}
(async()=>{
  const d=dailyClient();await d.api.__test.load();
  const now=new Date(),date=[now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-');
  d.api.__test.start(date);d.api.__test.change('thought','<script>test</script>');
  const activeScreen=d.view.innerHTML;d.api.identityChanged();assert.equal(d.view.innerHTML,activeScreen);
  tests++;console.log('✓ Фоновая проверка той же сессии не сбрасывает начатое чтение');
  d.api.__test.finish();const count=d.counts.length;
  const completed=d.api.collect()[date].completed;
  assert.ok(count>0);d.api.__test.finish();assert.equal(d.counts.length,count);
  assert.deepEqual(d.api.collect()[date].completed,completed);
  assert.deepEqual(plain(d.api.completedDays()),[date]);
  assert.ok(d.view.innerHTML.includes('&lt;script&gt;test&lt;/script&gt;'));
  assert.ok(!d.view.innerHTML.includes('<script>test</script>'));
  tests++;console.log('✓ Завершение без обязательных полей; повтор не начисляет стихи; HTML записи экранируется');
  d.identity.me={id:'alice'};d.api.identityChanged();assert.equal(Object.keys(d.api.collect()).length,0);
  d.api.__test.start(date);d.api.__test.change('thought','Личная мысль Алисы');
  d.identity.me={id:'bob'};d.api.identityChanged();assert.equal(Object.keys(d.api.collect()).length,0);
  d.api.__test.start(date);d.api.__test.change('thought','Личная мысль Боба');
  d.identity.me={id:'alice'};d.api.identityChanged();assert.equal(d.api.collect()[date].thought.value,'Личная мысль Алисы');
  d.identity.me=null;d.api.identityChanged();assert.equal(d.api.collect()[date].thought.value,'<script>test</script>');
  tests++;console.log('✓ Гость и два аккаунта на одном устройстве не видят личные записи друг друга');
  d.api.__test.start(date);d.noStorage();assert.equal(d.api.__test.change('thought','Не удалось записать'),false);
  assert.match(d.status.textContent,/Не удалось сохранить/);
  tests++;console.log('✓ Запрет хранилища не выдаётся за успешное сохранение');
  const a=client('same-owner'),b=client('same-owner');
  a.set({[key]:entry({thought:field('Из первого устройства',10)})});
  b.set({[key]:entry({evening:field('Из второго устройства',11)})});
  await a.api.push();
  conflict=()=>{remote={data:{devotions:merge(remote.data.devotions,b.get())},updated_at:'2026-12-02T00:00:50.000Z'};};
  await a.api.push();
  assert.equal(remote.data.devotions[key].thought.value,'Из первого устройства');
  assert.equal(remote.data.devotions[key].evening.value,'Из второго устройства');
  tests++;console.log('✓ Конкурентный update повторяется и сохраняет поля обоих устройств');
  await b.api.pull();
  assert.equal(b.get()[key].thought.value,'Из первого устройства');
  tests++;console.log('✓ Другое устройство получает объединённые записи');
  b.set(merge(b.get(),{[key]:entry({thought:field('Офлайн-правка',90)})}));
  await b.api.pull();
  assert.equal(remote.data.devotions[key].thought.value,'Офлайн-правка');
  tests++;console.log('✓ Офлайн-правка после перезапуска отправляется без флага dirty');
  const before=plain(b.get());fail=true;await b.api.push();fail=false;
  assert.deepEqual(plain(b.get()),before);assert.match(b.status(),/Не удалось/);
  tests++;console.log('✓ Ошибка сети оставляет локальные данные и сообщает о сбое');
  console.log(`Пройдено ${tests} проверок.`);
})().catch(error=>{console.error(error);process.exitCode=1;});
