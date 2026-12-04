import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Запускаем настоящий модуль с управляемой загрузкой: проверяем возврат во время запроса.
function setup({fail = false, delayed = false} = {}) {
  const classes = new Set(), handlers = {}, input = {value:''};
  const app = {dataset:{tab:'chats'},classList:{toggle(name,on){on?classes.add(name):classes.delete(name);}}};
  const tabbar = {hidden:false};
  const root = {innerHTML:'',addEventListener(type,fn){handlers[type]=fn;}};
  const member = {user_id:'friend',p:{display_name:'Анна'}};
  const chat = {id:'chat',kind:'direct',members:[member]};
  let release, user = {id:'me'};
  const pending = new Promise(resolve=>{release=resolve;});
  const query = {select(){return this;},eq(){return this;},order(){return this;},update(){return this;},
    async limit(){if(delayed)await pending;if(fail)return {error:new Error('offline')};return {data:[]};}};
  const retry = {}, addFriend = {}, sheet = {hidden:false,isConnected:true,innerHTML:''}, stream = {scrollHeight:100};
  let searches = 0;
  const social = {addFriendSheet(){searches++;},enabled:true,get me(){return user;},avatar:()=>'',sb:{from:()=>query,rpc:async()=>({data:[chat]})}};
  const $ = (selector,parent) => {
    if(selector==='#sheet')return sheet;if(selector==='[data-chat-add-friend]')return addFriend;
    if(selector==='#app')return app;if(selector==='#tabbar')return tabbar;if(selector==='#chats')return root;
    if(parent===root){
      if(selector==='input' || selector==='input[maxlength="2000"]')return root.innerHTML.includes('chat-compose')?input:null;
      if(selector==='[data-chat-back]')return root.innerHTML.includes('data-chat-back')?{}:null;
      if(selector==='[data-chat-open]' || selector==='.chat-list')return root.innerHTML.includes('chat-list')?{focus(){}}:null;
      if(selector==='[data-chat-retry]')return retry;
      if(selector==='.chat-stream')return stream;
      if(selector==='.reply-bar')return {hidden:true};
    }
    return null;
  };
  const ctx=vm.createContext({Social:social,$,$$:()=>[],I:{},esc:String,store:{get:()=>[],set(){}},
    openSheet(html,setup){sheet.innerHTML=html;setup?.(sheet);},clearEdgeParents(){},rememberEdgeParent(){},document:{activeElement:null,addEventListener(){}},clearTimeout(){},setTimeout(){}});
  vm.runInContext(fs.readFileSync(new URL('../chats.js',import.meta.url),'utf8')+'\nthis.chats=Chats;',ctx);
  ctx.chats.init();
  const click=selector=>handlers.click({target:{closest:s=>s===selector?{dataset:{chatOpen:'chat'}}:null}});
  return {app,tabbar,classes,root,input,sheet,addFriend,get searches(){return searches;},release,click,retry,chats:ctx.chats,
    async load(){await ctx.chats.render();},signOut(){user=null;return ctx.chats.render();}};
}
test('список показывает меню, диалог скрывает его, возврат восстанавливает',async()=>{
  const n=setup();await n.load();assert.equal(n.tabbar.hidden,false);
  await n.click('[data-chat-open]');assert.equal(n.tabbar.hidden,true);assert.ok(n.classes.has('conversation'));
  await n.click('[data-chat-back]');assert.equal(n.tabbar.hidden,false);assert.equal(n.classes.has('conversation'),false);
});
test('ошибка загрузки оставляет доступный возврат и повторную попытку',async()=>{
  const n=setup({fail:true});await n.load();await n.click('[data-chat-open]');
  assert.match(n.root.innerHTML,/data-chat-back/);assert.match(n.root.innerHTML,/data-chat-retry/);
  await n.click('[data-chat-back]');assert.equal(n.tabbar.hidden,false);
});
test('возврат во время загрузки не открывает диалог повторно',async()=>{
  const n=setup({delayed:true});await n.load();const opening=n.click('[data-chat-open]');
  await n.click('[data-chat-back]');n.release();await opening;
  assert.equal(n.tabbar.hidden,false);assert.match(n.root.innerHTML,/chat-list/);assert.doesNotMatch(n.root.innerHTML,/chat-compose/);
});
test('смена раздела и выход из аккаунта восстанавливают меню',async()=>{
  const n=setup();await n.load();await n.click('[data-chat-open]');
  n.app.dataset.tab='profile';n.chats.syncNavigation();assert.equal(n.tabbar.hidden,false);
  n.app.dataset.tab='chats';n.chats.syncNavigation();assert.equal(n.tabbar.hidden,true);
  await n.signOut();assert.equal(n.tabbar.hidden,false);assert.match(n.root.innerHTML,/Войти в профиль/);
});

test('черновик сохраняется при возврате к списку и повторном открытии',async()=>{
  const n=setup();await n.load();await n.click('[data-chat-open]');
  n.input.value='Хочу обсудить этот отрывок';await n.click('[data-chat-back]');
  n.input.value='';await n.click('[data-chat-open]');assert.equal(n.input.value,'Хочу обсудить этот отрывок');
});

test('новый чат без друзей предлагает поиск вместо недоступной группы',async()=>{
  const n=setup();await n.load();await n.click('[data-chat-new]');
  assert.match(n.sheet.innerHTML,/Найти друга/);assert.doesNotMatch(n.sheet.innerHTML,/data-chat-group/);
  n.addFriend.onclick();assert.equal(n.searches,1);
});
