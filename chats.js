'use strict';

/* Личные и групповые чаты. Данные живут в Supabase, а доступ к ним
   ограничен RLS-политиками из migrations/20261111130000_chats.sql. */
const Chats = (() => {
  let active = null, chats = [], channel = null, replyTo = null, pendingOwnEvents = 0;
  let chatQuery = '', chatQueryUser = null, openRequest = 0;
  const memberCache = new Map();
  const drafts = new Map();
  let channelUser = null, requestedChat = null, bannerTimer;
  const received = new Set();
  const chatVisible = id => !document.hidden && $('#app').dataset.tab === 'chats' && active?.id === id;
  function syncNavigation() {
    const conversation = $('#app').dataset.tab === 'chats' && !!active;
    $('#app').classList.toggle('conversation', conversation);
    $('#tabbar').hidden = conversation;
  }
  function saveDraft() {
    const input = $('input[maxlength="2000"]', el());
    if (active && input) {
      if (input.value) drafts.set(active.id, input.value); else drafts.delete(active.id);
    }
  }
  function setActive(chat) { saveDraft(); openRequest++; active = chat; syncNavigation(); }
  const backHeader = () => `<div class="chat-head"><button class="icon-btn" data-chat-back aria-label="Назад к чатам">${back}</button><b>Переписка</b></div>`;
  function dismissNotice() {
    clearTimeout(bannerTimer);
    document.querySelector('.message-notice')?.remove();
  }
  function notice(message, userId) {
    dismissNotice();
    const box = document.createElement('div');
    box.className = 'message-notice';
    box.setAttribute('role', 'region');
    box.setAttribute('aria-label', 'Новое сообщение');
    box.setAttribute('aria-live', 'polite');
    const verse = message.attachment?.type === 'verse' ? message.attachment.ref : '';
    const preview = verse ? `📖 ${verse}${message.body && message.body !== verse ? ' · ' + message.body : ''}` : message.body;
    box.innerHTML = `<button class="message-notice-open" aria-label="Открыть сообщение"><span class="message-notice-avatar">${I.talk}</span><span class="message-notice-copy"><b>Новое сообщение</b><small></small></span>${I.next}</button><button class="message-notice-close" aria-label="Скрыть уведомление">${I.close}</button>`;
    $('small', box).textContent = String(preview || 'Сообщение').slice(0, 180);
    $('.message-notice-open', box).onclick = () => { dismissNotice(); if (me()?.id === userId) navigate(message.chat_id); };
    $('.message-notice-close', box).onclick = dismissNotice;
    document.body.appendChild(box);
    bannerTimer = setTimeout(dismissNotice, 6500);
    // Содержимое показываем сразу; имя и аватар дополняем без задержки доставки.
    sb().from('profiles').select('id,display_name,avatar_color,avatar_url').eq('id', message.sender).maybeSingle().then(({ data }) => {
      if (!box.isConnected || me()?.id !== userId || !data) return;
      $('b', box).textContent = data.display_name || 'Новое сообщение';
      $('.message-notice-avatar', box).innerHTML = Social.avatar(data, 42);
    }).catch(() => {});
  }
  async function receive(message) {
    const uid = me()?.id;
    if (!uid || document.hidden || !document.documentElement.classList.contains('mode-app') || message.sender === uid || message.deleted_at || !Reminders.messagesOn()) return;
    if (received.has(String(message.id))) return;
    received.add(String(message.id));
    if (received.size > 200) received.delete(received.values().next().value);
    if (chatVisible(message.chat_id)) {
      await open(message.chat_id);
      if (me()?.id !== uid || document.hidden) return;
      if (!chatVisible(message.chat_id)) notice(message, uid);
    } else notice(message, uid);
    if (me()?.id === uid && !document.hidden) Reminders.acknowledge(message.id).catch(() => {});
  }
  function connect() {
    const uid = me()?.id || null;
    if (channelUser === uid) return;
    if (channel) sb()?.removeChannel(channel);
    channel = null; channelUser = uid; received.clear(); dismissNotice();
    setActive(null); requestedChat = null; memberCache.clear(); drafts.clear(); chats = [];
    if (!uid) return;
    // Supabase отбирает события всех чатов по RLS пользователя, включая новые чаты.
    channel = sb().channel(`message-notices:${uid}`).on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages' }, payload => {
      if (me()?.id !== uid) return;
      if (payload.new.sender === uid) { pendingOwnEvents = Math.max(0, pendingOwnEvents - 1); return; }
      receive(payload.new).catch(() => {});
    }).subscribe();
  }
  function navigate(id) {
    requestedChat = id;
    if ($('#app').dataset.tab === 'chats') render(); else openTab('chats');
  }

  const el = () => $('#chats');
  const icon = (d) => `<svg viewBox="0 0 24 24">${d}</svg>`;
  const compose = icon('<path d="M12 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-6M15 4l5 5M10 14l1-5 7-7 5 5-7 7-6 1z"/>');
  const plus = icon('<path d="M12 5v14M5 12h14"/>');
  const send = icon('<path d="M21 3 10 14m11-11-7 18-4-7-7-4z"/>');
  const back = icon('<path d="m15 5-7 7 7 7"/>');
  const fmt = (iso) => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const day = (iso) => new Date(iso).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
  const sb = () => Social.sb;
  const me = () => Social.me;
  const canUse = () => Social.enabled && !!sb() && !!me();
  let creating = false;
  const createError = (error) => {
    console.error('chat create', error);
    if (error?.code === 'PGRST202') return 'Создание чатов ещё не подключено на сервере';
    if (/Писать можно|приглашать только|название группы/i.test(error?.message || '')) return error.message;
    return 'Не удалось открыть чат. Проверьте подключение и попробуйте ещё раз';
  };

  async function load() {
    if (!canUse()) return [];
    const { data, error } = await sb().rpc('list_my_chats');
    if (error) throw error;
    chats = (data || []).map((c) => {
      const ms = c.members || []; memberCache.set(c.id, ms);
      return { ...c, last: c.last_at ? { body:c.last_body, created_at:c.last_at, sender:c.last_sender } : null };
    });
    store.set(`chatPreview:${me().id}`, chats);
    return chats;
  }
  async function members(chatId) {
    if (memberCache.has(chatId)) return memberCache.get(chatId);
    const { data } = await sb().from('chat_members').select('user_id,role,p:profiles!chat_members_user_id_fkey(id,display_name,username,avatar_color,avatar_url)').eq('chat_id', chatId);
    const result = data || []; memberCache.set(chatId, result); return result;
  }
  function title(c, ms) {
    if (c.kind === 'group') return c.title || 'Группа';
    return ms?.find((x) => x.user_id !== me().id)?.p?.display_name || 'Личный чат';
  }
  async function render() {
    if (!canUse()) {
      setActive(null);
      el().innerHTML = `<div class="page-head"><h1>Чаты</h1></div><div class="p-card"><div class="auth-ico">${I.talk}</div><h2>Общайтесь с друзьями</h2><p>Войдите в профиль, чтобы писать друзьям, создавать группы и получать уведомления о новых сообщениях.</p><button class="btn-auth tg" data-chat-login>Войти в профиль</button></div>`;
      return;
    }
    if (active && !requestedChat && $('[data-chat-back]', el())) return;
    setActive(null);
    const cached = store.get(`chatPreview:${me().id}`, []);
    const cachedJSON = JSON.stringify(cached);
    if (cached.length) { chats = cached; chats.forEach((c) => { if (c.members) memberCache.set(c.id, c.members); }); await drawList(); }
    else el().innerHTML = `<div class="page-head"><h1>Чаты</h1><p>Загружаем переписки…</p></div><div class="chat-loading"><i></i><i></i><i></i></div>`;
    try { await load(); if (active) return; if (requestedChat) { const id = requestedChat; requestedChat = null; await drawList(); await open(id); } else if (!cached.length || JSON.stringify(chats) !== cachedJSON) await drawList(); } catch (e) { if (!cached.length) el().innerHTML = '<div class="empty">Не удалось загрузить чаты.<br>Проверьте интернет и попробуйте снова.</div>'; }
  }
  function filterChatList() {
    const q = chatQuery.trim().toLocaleLowerCase('ru').replace(/^@/,'');
    let shown = 0;
    $$('.chat-row',el()).forEach(row=>{ row.hidden = !row.dataset.search.includes(q); if(!row.hidden)shown++; });
    const empty = $('.chat-search-empty',el()); if(empty)empty.hidden = shown > 0 || !q;
  }
  async function drawList() {
    clearEdgeParents(el());
    const uid = me()?.id;
    if(!uid)return;
    if(chatQueryUser!==uid){chatQueryUser=uid;chatQuery='';}
    const rows = await Promise.all(chats.map(async (c) => ({ c, ms: await members(c.id) })));
    if(me()?.id!==uid || active)return;
    const oldInput=$('.chat-search input',el()), wasFocused=document.activeElement===oldInput && !!oldInput;
    const caret=wasFocused?oldInput.selectionStart:null;
    el().innerHTML = `<div class="page-head chat-list-head"><div><h1>Чаты</h1><p>Личные и групповые переписки</p></div><button class="chat-create-small" data-chat-new aria-label="Новый чат" title="Новый чат">${compose}</button></div>
      ${rows.length?`<label class="chat-search">${I.search}<input type="search" placeholder="Поиск чатов" aria-label="Поиск чатов" value="${esc(chatQuery)}"></label>`:''}
      <div class="chat-list">${rows.length ? rows.map(({c,ms},i) => {
        const other = ms.find(x=>x.user_id!==uid)?.p || me();
        const unread=c.last&&(!c.last_read_at||new Date(c.last.created_at)>new Date(c.last_read_at))&&c.last.sender!==uid;
        const name=title(c,ms), search=(name+' '+(c.kind==='group'?'':other?.username||'')).toLocaleLowerCase('ru');
        const avatarHTML=c.kind==='group'?'<span class="chat-group-avatar"><svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3"/><path d="M3 19c.6-3 3-5 6-5s5.4 2 6 5"/><circle cx="17" cy="9" r="2.5"/><path d="M16 14c3 0 5 2 5 5"/></svg></span>':Social.avatar(other,44);
        return `<button class="chat-row${unread?' has-unread':''}" data-chat-open="${esc(c.id)}" data-search="${esc(search)}" aria-label="${esc(name+(unread?', непрочитанное сообщение':''))}">${avatarHTML}<span class="grow"><b>${esc(name)}</b><small>${c.last ? esc((c.last.sender===uid?'Вы: ':'')+(c.last.body||'Сообщение удалено')):'Пока нет сообщений'}</small></span><span class="chat-row-meta"><time>${c.last?fmt(c.last.created_at):''}</time>${unread?'<i class="unread" aria-hidden="true"></i>':''}</span></button>`;
      }).join(''):'<div class="chat-empty-state">'+I.talk+'<h2>Начните разговор</h2><p>Здесь появятся ваши переписки с друзьями.</p><button class="pill-btn" data-chat-new>Новый чат</button></div>'}</div><p class="chat-search-empty" hidden>Ничего не найдено</p>`;
    const input=$('.chat-search input',el());
    if(input){input.oninput=()=>{chatQuery=input.value;filterChatList();};filterChatList();if(wasFocused){input.focus({preventScroll:true});try{input.setSelectionRange(caret,caret);}catch{}}}
  }
  async function open(id) {
    const uid = me()?.id;
    const c = chats.find((v) => v.id === id); if (!c || !uid) return;
    saveDraft();
    const draft = drafts.get(id) || '';
    if (active?.id !== id) { replyTo = null; if ($('[data-chat-open]', el()) || $('.chat-list', el())) rememberEdgeParent(el()); }
    setActive(c);
    const request = openRequest;
    el().innerHTML = backHeader() + `<div class="chat-loading" role="status" aria-label="Загрузка переписки"><i></i><i></i><i></i></div>`;
    try {
      const ms = await members(id); const name = title(c, ms);
      const { data, error } = await sb().from('chat_messages').select('*').eq('chat_id', id).order('created_at', { ascending:false }).limit(50);
      if (error) throw error;
      if (me()?.id !== uid || active?.id !== id || request !== openRequest) return;
      const list = (data || []).reverse(); const shown = new Set(list.map((m) => String(m.id))); const replyIds = [...new Set(list.map((m) => m.reply_to && String(m.reply_to)).filter((replyId) => replyId && !shown.has(replyId)))]; let replySources = [];
      if (replyIds.length) { const { data: sources } = await sb().from('chat_messages').select('*').in('id', replyIds); replySources = sources || []; }
      if (me()?.id !== uid || active?.id !== id || request !== openRequest) return;
      el().innerHTML = `<div class="chat-head"><button class="icon-btn" data-chat-back aria-label="Назад к чатам">${back}</button>${Social.avatar(c.kind === 'group' ? me() : ms.find((x) => x.user_id !== me().id)?.p, 40)}<button class="grow chat-title" data-chat-info><b>${esc(name)}</b><small>${c.kind === 'group' ? `${ms.length} участников` : 'Личный чат'}</small></button></div>${c.kind === 'group' ? `<div class="chat-members">${ms.map((x) => esc(x.p.display_name)).join(', ')}</div>` : ''}<div class="chat-stream">${messagesHTML(list, replySources)}</div><form class="chat-compose" id="chat-compose"><div class="reply-bar" hidden></div><input maxlength="2000" autocomplete="off" placeholder="Сообщение" aria-label="Сообщение"><button aria-label="Отправить">${send}</button></form>`;
      $('input', el()).value = draft; updateReply();
      await sb().from('chat_members').update({ last_read_at: new Date().toISOString() }).eq('chat_id', id).eq('user_id', uid);
      const stream = $('.chat-stream', el()); if (stream) stream.scrollTop = stream.scrollHeight;
    } catch (error) {
      if (me()?.id !== uid || active?.id !== id || request !== openRequest) return;
      el().innerHTML = backHeader() + `<div class="chat-error" role="status">Не удалось загрузить переписку. Проверьте подключение.<button data-chat-retry>Попробовать снова</button></div>`;
      $('[data-chat-retry]', el()).onclick = () => open(id);
    }
  }
  function messagesHTML(list, replySources = []) {
    const byId = new Map([...list, ...replySources].map((m) => [String(m.id), m]));
    let prev = ''; return list.map((m) => { const d = day(m.created_at); const sep = d === prev ? '' : `<div class="chat-day">${d}</div>`; prev = d;
      const mine = m.sender === me().id; const art = m.attachment?.verse_id && typeof artForId === 'function' ? artForId(m.attachment.verse_id) : null; const verse = m.attachment?.type === 'verse' ? `<div class="verse-share chat-verse-card"${art ? ` style="--verse-img:url('${art.src}')"` : ''}><p>${esc(m.attachment.text)}</p><b>${esc(m.attachment.ref)}</b></div>` : ''; const extra = m.attachment?.type === 'verse' && m.body === m.attachment.ref ? '' : m.body; const replied = m.reply_to ? byId.get(String(m.reply_to)) : null; const replyText = replied?.deleted_at ? 'Сообщение удалено' : replied?.body || replied?.attachment?.ref || 'Сообщение'; const replyAuthor = replied?.sender === me().id ? 'Вы' : 'Собеседник'; const reply = m.reply_to ? `<div class="reply-quote"><b>${replyAuthor}</b><span>${esc(replyText.slice(0, 90))}</span></div>` : ''; const meta = `<span class="meta">${fmt(m.created_at)}${mine ? '<span class="read-ticks" aria-label="Отправлено"><i></i><i></i></span>' : ''}</span>`;
      if (m.deleted_at) return `${sep}<div class="bubble${mine ? ' mine' : ''} deleted" data-message="${m.id}">Сообщение удалено${meta}</div>`;
      if (verse && extra) return `${sep}<div class="bubble${mine ? ' mine' : ''} verse-message" data-message="${m.id}">${reply}${verse}</div><div class="bubble${mine ? ' mine' : ''}" data-message="${m.id}">${esc(extra)}${meta}</div>`;
      return `${sep}<div class="bubble${mine ? ' mine' : ''}${verse ? ' verse-message' : ''}" data-message="${m.id}">${reply}${verse}${extra ? esc(extra) : ''}${meta}</div>`;
    }).join('');
  }
  async function newChat() {
    if (!canUse()) { toast('Войдите в профиль, чтобы создать чат'); return; }
    const owner = me().id;
    openSheet('<h2>Новый чат</h2><p class="sheet-text" role="status">Загружаем друзей…</p>');
    const loadingSheet = $('#sheet');
    try {
      const { data: fr, error } = await sb().from('friendships').select('requester,addressee,rq:profiles!friendships_requester_fkey(*),ad:profiles!friendships_addressee_fkey(*)').eq('status', 'accepted');
      if (error) throw error;
      if (!loadingSheet.isConnected || loadingSheet.hidden || me()?.id !== owner) return;
      const friends = (fr || []).map((f) => f.requester === owner ? f.ad : f.rq).filter(Boolean);
      if (!friends.length) {
        openSheet(`<h2>Начните с друга</h2><p class="sheet-text">Найдите друга по имени или нику и отправьте заявку. Когда он её примет, вы сможете переписываться и создавать общие чаты.</p><button class="btn-auth chat-add-friend" data-chat-add-friend>Найти друга</button>`, sheet => {
          $('[data-chat-add-friend]', sheet).onclick = () => Social.addFriendSheet();
        });
        return;
      }
      openSheet(`<h2>Новый чат</h2><p class="sheet-text">Выберите друга или создайте группу. Писать могут только друзья.</p><button class="chat-new" data-chat-group>${plus}Создать группу</button><div class="group">${friends.map((p) => `<button class="row person" data-chat-direct="${p.id}">${Social.avatar(p)}<span class="grow"><b>${esc(p.display_name)}</b><small>@${esc(p.username)}</small></span></button>`).join('')}</div><p class="sheet-text small" data-chat-create-status role="status"></p>`, (sheet) => { sheet.onclick = (e) => { if (creating) return; const direct = e.target.closest('[data-chat-direct]'); if (direct) createDirect(direct.dataset.chatDirect); if (e.target.closest('[data-chat-group]')) groupSheet(friends); }; });
    } catch (error) {
      if (!loadingSheet.isConnected || loadingSheet.hidden) return;
      openSheet('<h2>Новый чат</h2><p class="sheet-text" role="alert">Не удалось загрузить друзей. Проверьте подключение.</p><div class="sheet-actions"><button class="wide" data-chat-retry>Повторить</button></div>', sheet => { $('[data-chat-retry]', sheet).onclick = newChat; });
    }
  }
  async function createDirect(uid) {
    return createChat('create_direct_chat', { other_user: uid });
  }
  async function createChat(rpc, params) {
    if (!canUse()) { toast('Войдите в профиль, чтобы создать чат'); return false; }
    if (creating) return false;
    creating = true;
    const owner = me().id, sheet = $('#sheet');
    const buttons = $$('[data-chat-direct], [data-chat-group], #group-form button[type=submit]', sheet);
    buttons.forEach(button => { button.disabled = true; });
    const status = $('[data-chat-create-status]', sheet);
    if (status) status.textContent = 'Открываем чат…';
    try {
      const { data: id, error } = await sb().rpc(rpc, params);
      if (error) throw error;
      if (!id) throw new Error('missing_chat_id');
      if (me()?.id !== owner) return false;
      await load();
      if (!chats.some(chat => chat.id === id)) throw new Error('chat_not_loaded');
      if (me()?.id !== owner) return false;
      if (sheet.isConnected && !sheet.hidden) closeSheet();
      setActive(null);
      await drawList();
      await open(id);
      return true;
    } catch (error) {
      const message = createError(error);
      if (status?.isConnected) status.textContent = message;
      toast(message);
      return false;
    } finally {
      creating = false;
      buttons.forEach(button => { if (button.isConnected) button.disabled = false; });
    }
  }
  function chatMenu(id) {
    openSheet(`<h2>Удалить чат?</h2><p class="sheet-text">Чат исчезнет из списка, а история очистится только у вас. Новый диалог с этим человеком начнётся с пустой переписки.</p><div class="sheet-actions"><button class="wide danger" data-chat-hide>Удалить чат</button><button class="wide" data-close-sheet>Отмена</button></div>`, (sheet) => {
      sheet.onclick = async (e) => {
        if (e.target.closest('[data-close-sheet]')) return closeSheet();
        if (!e.target.closest('[data-chat-hide]')) return;
        const { error } = await sb().rpc('hide_chat', { cid: id });
        if (error) {
          console.error('hide chat', error.code, error.message);
          return toast(error.code === 'PGRST202' ? 'Удаление чатов ещё не подключено на сервере' : 'Не удалось удалить чат. Попробуйте ещё раз');
        }
        chats = chats.filter((c) => c.id !== id);
        store.set(`chatPreview:${me().id}`, chats);
        closeSheet(); drawList();
      };
    });
  }
  function groupSheet(friends) {
    openSheet(`<h2>Новая группа</h2><form id="group-form" class="auth-form"><label>Название<input name="title" maxlength="80" required placeholder="Например, Домашняя группа"></label><small class="form-hint">Вы уже в группе. Выберите ещё минимум двух друзей.</small><div class="friend-pick">${friends.map((p) => `<label class="member-pick"><input type="checkbox" name="members" value="${p.id}">${Social.avatar(p,42)}<span>${esc(p.display_name)}</span></label>`).join('')}</div><button type="submit" class="primary as-btn">Создать группу</button><p class="sheet-text small" data-chat-create-status role="status"></p></form>`, (sheet) => { $('#group-form',sheet).onsubmit=(e)=>{e.preventDefault();const data=new FormData(e.target);const people=data.getAll('members');if(people.length<2)return toast('Выберите ещё минимум двух друзей');createGroup(data.get('title').trim(),people);}; });
  }
  async function createGroup(name, people) {
    return createChat('create_group_chat', { chat_title:name, invited:people });
  }
  async function notifyMessage(messageId) {
    const cfg = window.SVITOK_CONFIG || {};
    const token = await Social.accessToken();
    if (!token) return;
    // Серверная очередь сохранит сообщение для cron, если этот запрос оборвётся.
    await fetch(`${cfg.supabaseUrl}/functions/v1/notify`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', apikey: cfg.supabaseKey, Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action: 'chat', messageId }),
    });
  }
  async function sendMessage(form) { const input=$('input',form), body=input.value.trim(); if(!body||!active)return; input.value=''; const reply=replyTo; const tempId=`local-${Date.now()}`; const stream=$('.chat-stream',el()); const quote=reply ? `<div class="reply-quote"><b>Ответ</b><span>${esc(reply.text)}</span></div>` : ''; stream?.insertAdjacentHTML('beforeend',`<div class="bubble mine${reply ? ' reply-pop' : ''}" data-message="${tempId}">${quote}<div>${esc(body)}</div><span class="meta">${fmt(new Date().toISOString())}<span class="read-ticks"><i></i><i></i></span></span></div>`); stream?.scrollTo({top:stream.scrollHeight,behavior:'smooth'}); pendingOwnEvents++; const {data,error}=await sb().from('chat_messages').insert({chat_id:active.id,sender:me().id,body,reply_to:reply?.id || null}).select().single(); if(error){pendingOwnEvents=Math.max(0,pendingOwnEvents-1);$(`[data-message="${tempId}"]`,el())?.remove();toast('Не удалось отправить');return;} const bubble=$(`[data-message="${tempId}"]`,el());if(bubble)bubble.dataset.message=data.id;notifyMessage(data.id).catch(()=>{});replyTo=null;updateReply(); }
  async function sendVerse(it, userIds, note) {
    try { for (const userId of userIds) { const { data:id, error } = await sb().rpc('create_direct_chat', { other_user:userId }); if (error) throw error; const r = await sb().from('chat_messages').insert({ chat_id:id, sender:me().id, body:note || it.r, attachment:{type:'verse',ref:it.r,text:it.x,verse_id:it.id} }).select('id').single(); if (r.error) throw r.error; notifyMessage(r.data.id).catch(()=>{}); } return null; } catch (error) { console.error('share to chat', error); return error; }
  }
  async function info() { if (!active) return; const ms=await members(active.id); if(active.kind==='direct'){const other=ms.find((m)=>m.user_id!==me().id);if(other)return Social.viewProfile(other.user_id);} openSheet(`<h2>${esc(title(active,ms))}</h2><p class="sheet-text">Участники группы</p><div class="group">${ms.map((m)=>`<button class="row person" data-chat-person="${m.user_id}">${Social.avatar(m.p,40)}<span class="grow"><b>${esc(m.p.display_name)}</b><small>${m.role==='owner'?'Создатель':m.role==='admin'?'Администратор':'Участник'}</small></span>${I.next}</button>`).join('')}</div>`, (sheet)=>sheet.onclick=(e)=>{const b=e.target.closest('[data-chat-person]');if(b) Social.viewProfile(b.dataset.chatPerson);}); }
  function setReply(b) { if (!b?.dataset.message || b.classList.contains('deleted')) return; replyTo={id:b.dataset.message,text:b.innerText.slice(0,90)}; updateReply(); }
  function messageMenu(b) { if (!b?.dataset.message || b.classList.contains('deleted')) return; const mine=b.classList.contains('mine'); openSheet(`<h2>Сообщение</h2><div class="sheet-actions"><button class="wide" data-chat-reply>Ответить</button>${mine ? '<button class="wide danger" data-chat-delete>Удалить</button>' : ''}<button class="wide" data-close-sheet>Отмена</button></div>`, (sheet)=>sheet.onclick=(e)=>{if(e.target.closest('[data-close-sheet]'))return closeSheet();if(e.target.closest('[data-chat-reply]')){setReply(b);return closeSheet();}if(mine&&e.target.closest('[data-chat-delete]')){closeSheet();remove(b.dataset.message);}}); }
  async function remove(id) { openSheet(`<h2>Удалить сообщение?</h2><p class="sheet-text">Оно исчезнет у всех участников чата.</p><div class="sheet-actions"><button class="danger" data-confirm-delete>Удалить у всех</button><button class="wide" data-close-sheet>Отмена</button></div>`, (sheet)=>sheet.onclick=async(e)=>{if(e.target.closest('[data-close-sheet]'))return closeSheet();if(e.target.closest('[data-confirm-delete]')){const {error}=await sb().from('chat_messages').update({deleted_at:new Date().toISOString(),body:''}).eq('id',id).eq('sender',me().id);if(error)toast('Не удалось удалить');closeSheet();open(active.id);}}); }
  function init() { let listHold=null, listHeld=false; const cancelListHold=()=>{if(listHold)clearTimeout(listHold);listHold=null;}; const closestMessage=(y)=>[...$$('.chat-stream .bubble[data-message]',el())].sort((a,b)=>Math.abs((a.getBoundingClientRect().top+a.getBoundingClientRect().bottom)/2-y)-Math.abs((b.getBoundingClientRect().top+b.getBoundingClientRect().bottom)/2-y))[0]; el().addEventListener('click',(e)=>{if(e.target.closest('[data-chat-login]'))return openTab('profile');if(e.target.closest('[data-chat-new]'))return newChat();if(e.target.closest('[data-chat-back]')){setActive(null);return drawList().then(() => $('[data-chat-open]', el())?.focus({preventScroll:true}));}if(e.target.closest('[data-chat-info]'))return info();if(e.target.closest('[data-reply-cancel]')){replyTo=null;return updateReply();}const b=e.target.closest('[data-chat-open]');if(b&&!listHeld)return open(b.dataset.chatOpen);listHeld=false;}); el().addEventListener('submit',(e)=>{if(e.target.id==='chat-compose'){e.preventDefault();sendMessage(e.target);}}); let start=null, holdTimer=null, held=false; const cancelHold=()=>{if(holdTimer)clearTimeout(holdTimer);holdTimer=null;}; const resetSwipe=(b)=>{b?.classList.remove('swiping');if(b)b.style.transform='';}; el().addEventListener('touchstart',(e)=>{const row=e.target.closest('[data-chat-open]');if(row){listHeld=false;listHold=setTimeout(()=>{listHeld=true;chatMenu(row.dataset.chatOpen);},550);return;}const direct=e.target.closest('.bubble[data-message]');if(!direct&&!e.target.closest('.chat-stream'))return;const b=direct||closestMessage(e.touches[0].clientY);if(!b)return;held=false;start={x:e.touches[0].clientX,y:e.touches[0].clientY,b,direct:!!direct};if(direct)holdTimer=setTimeout(()=>{held=true;messageMenu(b);},550);},{passive:true});el().addEventListener('touchmove',(e)=>{cancelListHold();if(!start)return;const dx=e.touches[0].clientX-start.x,dy=e.touches[0].clientY-start.y;if(Math.abs(dy)>12||dx>0){resetSwipe(start.b);cancelHold();return;}if(dx<-6){cancelHold();start.b.classList.add('swiping');start.b.style.transform=`translateX(${Math.max(dx*.42,-42)}px)`;}},{passive:true});el().addEventListener('touchend',(e)=>{cancelListHold();cancelHold();if(start){const dx=e.changedTouches[0].clientX-start.x;const b=start.b;resetSwipe(b);if(!held&&dx<-55){setReply(b);b.classList.add('reply-selected');setTimeout(()=>b.classList.remove('reply-selected'),320);}}start=null;},{passive:true});el().addEventListener('touchcancel',()=>{cancelListHold();cancelHold();resetSwipe(start?.b);start=null;},{passive:true});el().addEventListener('contextmenu',(e)=>{const row=e.target.closest('[data-chat-open]');if(row){e.preventDefault();return chatMenu(row.dataset.chatOpen);}const b=e.target.closest('.bubble');if(!b?.dataset.message)return;e.preventDefault();messageMenu(b);}); document.addEventListener('visibilitychange',()=>{if(document.hidden)dismissNotice();else if(active&&chatVisible(active.id))open(active.id);}); }
  function updateReply(){const bar=$('.reply-bar',el());if(!bar)return;bar.hidden=!replyTo;bar.innerHTML=replyTo?`<span>↩ ${esc(replyTo.text)}</span><button type="button" data-reply-cancel>×</button>`:'';}
  return { init, render, sendVerse, createDirect, connect, navigate, syncNavigation };
})();
