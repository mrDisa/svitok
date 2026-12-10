'use strict';

/* ======================================================================
   Друзья: вход (Telegram / почта), профиль, друзья, отправка стихов.
   Сервер — Supabase. Без входа приложение работает как раньше.
   Использует общие помощники из app.js: $, $$, esc, toast, openSheet,
   closeSheet, openTab, openChapter, copyText, appUrl, I.
   ====================================================================== */
const Social = (() => {
  const CFG = window.SVITOK_CONFIG || {};
  const enabled = !!(CFG.supabaseUrl && CFG.supabaseKey && window.supabase);
  const COLORS = ['#e9bb6f', '#ff7a7a', '#7ad0ff', '#9be38f', '#c99bff', '#ff9fd2', '#6fe0c8', '#ffb36b'];
  let sb = null;
  let me = null;          // профиль
  let user = null;        // auth user
  let friends = [];       // [{f: friendship, p: другой профиль}]
  let incoming = [];      // заявки мне
  let outgoing = [];      // мои заявки
  let inbox = [];         // стихи мне
  let pendingAdd = null;  // ник из ссылки-приглашения
  let pollTimer = null;
  let publicProfile = null;
  let friendsPage = null;
  const profileHistory = [];
  let friendsRequest = 0;
  let profileRequest = 0;

  const ICON = {
    people: '<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.2"/><path d="M3 19c.6-3.2 3-5 6-5s5.4 1.8 6 5"/><circle cx="17" cy="9" r="2.5"/><path d="M16.5 14c2.3.2 4 1.7 4.5 4.5"/></svg>',
    send: '<svg viewBox="0 0 24 24"><path d="M21 3L10 14M21 3l-7 18-4-7-7-4z"/></svg>',
    plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
    tg: '<svg viewBox="0 0 24 24"><path d="M21 4L3 11l6 2 2 6 3-4 5 4z" fill="currentColor" stroke="none"/></svg>',
    mail: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/></svg>',
    edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>',
    person: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 20.5c1-4 4.3-6.5 8-6.5s7 2.5 8 6.5"/></svg>',
    link: '<svg viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>',
    menu: '<svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
  };

  const el = () => $('#profile');
  const AVATAR_PREFIX = `${CFG.supabaseUrl}/storage/v1/object/public/avatars/`;
  const avatar = (p, size = 44) => {
    const c = COLORS[(p?.avatar_color ?? 0) % COLORS.length];
    const letter = esc((p?.display_name || '?').trim().charAt(0).toUpperCase());
    const img = p?.avatar_url && p.avatar_url.startsWith(AVATAR_PREFIX)
      ? `<img src="${esc(p.avatar_url)}" alt="" loading="lazy" decoding="async">` : '';
    return `<span class="ava${img ? ' has-img' : ''}" style="--c:${c};width:${size}px;height:${size}px;font-size:${Math.round(size * 0.42)}px">${img || letter}</span>`;
  };

  /* Фото → квадрат 320×320 (обрезка по центру) → JPEG ~30–60 КБ */
  async function squareJpeg(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
      const s = Math.min(img.naturalWidth, img.naturalHeight);
      const cv = document.createElement('canvas');
      cv.width = cv.height = 320;
      cv.getContext('2d').drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, 320, 320);
      return await new Promise((res) => cv.toBlob(res, 'image/jpeg', 0.85));
    } finally { URL.revokeObjectURL(url); }
  }
  const storagePath = (u) => (u && u.startsWith(AVATAR_PREFIX) ? decodeURIComponent(u.slice(AVATAR_PREFIX.length)) : null);
  async function setAvatar(file) {
    const blob = await squareJpeg(file);
    if (!blob) throw new Error('decode');
    const path = `${me.id}/${Date.now()}.jpg`;
    const up = await sb.storage.from('avatars').upload(path, blob, { contentType: 'image/jpeg', cacheControl: '31536000', upsert: false });
    if (up.error) throw up.error;
    const url = sb.storage.from('avatars').getPublicUrl(path).data.publicUrl;
    const old = storagePath(me.avatar_url);
    const { error } = await sb.from('profiles').update({ avatar_url: url }).eq('id', me.id);
    if (error) { await sb.storage.from('avatars').remove([path]); throw error; }
    me.avatar_url = url;
    if (old) sb.storage.from('avatars').remove([old]);
  }
  async function removeAvatar() {
    const old = storagePath(me.avatar_url);
    const { error } = await sb.from('profiles').update({ avatar_url: null }).eq('id', me.id);
    if (error) throw error;
    me.avatar_url = null;
    if (old) sb.storage.from('avatars').remove([old]);
  }
  const ago = (iso) => {
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    const rtf = new Intl.RelativeTimeFormat('ru', { numeric: 'auto' });
    if (s < 60) return 'только что';
    if (s < 3600) return rtf.format(-Math.round(s / 60), 'minute');
    if (s < 86400) return rtf.format(-Math.round(s / 3600), 'hour');
    if (s < 86400 * 7) return rtf.format(-Math.round(s / 86400), 'day');
    return new Date(iso).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
  };
  const nonce = () => {
    const b = new Uint8Array(32);
    crypto.getRandomValues(b);
    return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };

  /* ---------------- данные ---------------- */
  function restoreCachedIdentity() {
    // Сессия уже сохраняется SDK. Показываем только кэш того же аккаунта до сетевой проверки.
    try {
      const session = JSON.parse(localStorage.getItem('svitok-auth') || 'null');
      const cached = store.get('profileCache', null);
      if (session?.user?.id && cached?.id === session.user.id) {
        user = session.user; me = cached;
        const saved = store.get(`socialCache:${user.id}`, null);
        if (saved) { friends = saved.friends || []; incoming = saved.incoming || []; outgoing = saved.outgoing || []; }
        return true;
      }
    } catch { /* повреждённый кэш не мешает обычному восстановлению сессии */ }
    return false;
  }
  async function loadMe() {
    const { data, error } = await sb.auth.getUser();
    if (error) {
      if (error.status === 401 || error.status === 403) {
        user = null; me = null; friends = []; incoming = []; outgoing = [];
        store.set('profileCache', null); Daily.identityChanged(); Chats.connect(); render();
      }
      throw error;
    }
    user = data.user || null;
    if (!user) { me = null; store.set('profileCache', null); Daily.identityChanged(); return; }
    const r = await sb.from('profiles').select('*').eq('id', user.id).maybeSingle();
    if (r.error) throw r.error;
    me = r.data || null;
    if (me) store.set('profileCache', me);
  }
  async function loadAll() {
    if (!me) return;
    const P = 'id, username, display_name, avatar_color, avatar_url';
    const [fr] = await Promise.all([
      sb.from('friendships').select(`*, rq:profiles!friendships_requester_fkey(${P}), ad:profiles!friendships_addressee_fkey(${P})`),
    ]);
    if (fr.error) return;
    const rows = fr.data || [];
    friends = rows.filter((f) => f.status === 'accepted').map((f) => ({ f, p: f.requester === me.id ? f.ad : f.rq }))
      .sort((a, b) => a.p.display_name.localeCompare(b.p.display_name));
    incoming = rows.filter((f) => f.status === 'pending' && f.addressee === me.id).map((f) => ({ f, p: f.rq }));
    outgoing = rows.filter((f) => f.status === 'pending' && f.requester === me.id).map((f) => ({ f, p: f.ad }));
    store.set(`socialCache:${me.id}`, { friends, incoming, outgoing });
    inbox = [];
    updateBadge();
    if (typeof Comments !== 'undefined') Comments.load();
  }
  function badgeCount() {
    return incoming.length + inbox.filter((s) => !s.read_at).length
      + (typeof Comments !== 'undefined' ? Comments.unread() : 0);
  }
  function updateBadge() {
    const b = $('#tabbar [data-tab=profile]');
    if (!b) return;
    let dot = $('.badge', b);
    const n = badgeCount();
    if (!n) { dot?.remove(); return; }
    if (!dot) { dot = document.createElement('i'); dot.className = 'badge'; b.appendChild(dot); }
    dot.textContent = n > 9 ? '9+' : n;
  }
  async function refresh() {
    if (!sb) return;
    const previousIdentity = me?.id;
    await loadMe();
    Goal.setFreezeAccount(me?.id || null);
    if (previousIdentity !== me?.id) Daily.identityChanged();
    Chats.connect();
    if ($('#app').dataset.tab === 'chats') Chats.render();
    if ($('[data-view=profile]').classList.contains('on')) render();
    await loadAll();
    if (me) await pull().catch(() => {});
    Chats.connect();
    await Reminders.init();
    if ($('[data-view=profile]').classList.contains('on')) render();
    if ($('[data-view=posts]')?.classList.contains('on')) Posts.render();
  }

  /* ---------------- синхронизация прогресса с аккаунтом ---------------- */
  const SYNC_KEYS = ['saved', 'likes', 'weights', 'goal', 'day', 'streak', 'plans', 'last', 'privacy', 'supportNoticeSeen'];
  let rawSet = null;          // исходный store.set (без отметки «есть изменения»)
  let dirty = false;
  let syncTimer = null;
  let syncRevision = 0;
  let applying = false;
  let freezeRequest = 0;

  async function refreshFreeze(owner) {
    if (owner !== me?.id) return;
    const request = ++freezeRequest;
    const { data, error } = await sb.rpc('reading_streak_status', {
      p_timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      p_notice: Goal.canShowFreezeNotice(),
    });
    if (owner !== me?.id || error) return;
    if (request === freezeRequest) {
      Goal.setFreezeAccount(owner, data);
      refreshReadingCard();
      Daily.refreshWeek();
    }
    Goal.showFreezeNotice(data);
  }

  function collect() {
    return {
      devotions: Daily.collect(),
      supportNoticeSeen: store.get('supportNoticeSeen', false),
      v: 1, saved: store.get('saved', []), likes: store.get('likes', []), weights: store.get('weights', {}),
      goal: store.get('goal', null), day: store.get('day', null), streak: store.get('streak', null),
      plans: store.get('plans', {}), last: store.get('last', null), privacy: store.get('privacy', { saved: false, likes: true, comments: true }),
    };
  }
  const ymd = (s) => { const [y, m, d] = String(s || '').split('-').map(Number); return y ? new Date(y, m - 1, d).getTime() : 0; };
  function mergeState(l, r) {
    if (!r) return l;
    const savedMap = new Map();
    [...(r.saved || []), ...(l.saved || [])].forEach((s) => {
      const p = savedMap.get(s.id);
      if (!p || (s.ts || 0) > (p.ts || 0)) savedMap.set(s.id, s);
    });
    const day = !l.day ? r.day : !r.day ? l.day : l.day.d === r.day.d
      ? { d: l.day.d, n: Math.max(l.day.n, r.day.n), done: !!(l.day.done || r.day.done) }
      : (ymd(l.day.d) > ymd(r.day.d) ? l.day : r.day);
    const streak = Goal.mergeStreak(l.streak, r.streak);
    const plans = { ...(r.plans || {}) };
    Object.entries(l.plans || {}).forEach(([id, p]) => {
      const q = plans[id];
      plans[id] = q ? { started: Math.min(p.started || Date.now(), q.started || Date.now()), done: [...new Set([...(p.done || []), ...(q.done || [])])].sort((a, b) => a - b) } : p;
    });
    return {
      v: 1,
      devotions: Daily.merge(l.devotions, r.devotions),
      saved: [...savedMap.values()].sort((a, b) => (b.ts || 0) - (a.ts || 0)),
      likes: [...new Set([...(r.likes || []), ...(l.likes || [])])],
      weights: { ...(r.weights || {}), ...(l.weights || {}) },
      supportNoticeSeen: !!(l.supportNoticeSeen || r.supportNoticeSeen),
      goal: l.goal ?? r.goal, day, streak, plans, last: l.last || r.last, privacy: { saved: false, likes: true, comments: true, ...(r.privacy || {}), ...(l.privacy || {}) },
    };
  }
  function apply(st) {
    applying = true;
    const set = rawSet || store.set;
    SYNC_KEYS.forEach((k) => { if (st[k] !== undefined && st[k] !== null) set(k, st[k]); });
    Daily.apply(st.devotions);
    applying = false;
    S.saved = st.saved || [];
    S.likes = new Set(st.likes || []);
    S.weights = st.weights || {};
    S.last = st.last || null;
    if (typeof Goal !== 'undefined' && Goal.reload) Goal.reload();
    if ($('[data-view=profile]').classList.contains('on')) refreshReadingCard();
    if ($('[data-view=saved]').classList.contains('on') && typeof renderSaved === 'function') renderSaved();
    if ($('[data-view=bible]').classList.contains('on') && bibleRoute.view === 'books' && !$('#bsearch')?.value) renderBooks();
  }
  async function push(state) {
    if (!me) return;
    const owner = me.id, revision = syncRevision;
    const snapshot = state || collect();
    // Условное обновление не перезаписывает запись, изменённую другим устройством.
    // При конфликте повторно читаем сервер и объединяем личные поля.
    for (let attempt = 0; attempt < 4; attempt++) {
      const remote = await sb.from('user_state').select('data, updated_at').eq('user_id', owner).maybeSingle();
      if (owner !== me?.id) return;
      if (remote.error) break;
      const payload = { ...snapshot, devotions: Daily.merge(snapshot.devotions, remote.data?.data?.devotions),
        streak: Goal.mergeStreak(snapshot.streak, remote.data?.data?.streak) };
      const query = remote.data
        ? sb.from('user_state').update({ data: payload }).eq('user_id', owner).eq('updated_at', remote.data.updated_at)
        : sb.from('user_state').insert({ user_id: owner, data: payload });
      const result = await query.select('updated_at').maybeSingle();
      if (owner !== me?.id) return;
      if (result.error?.code === '23505' || (!result.error && !result.data)) continue;
      if (result.error) break;
      const wasApplying = applying; applying = true;
      try {
        Daily.apply(payload.devotions);
        const localStreak = store.get('streak', null);
        const merged = Goal.mergeStreak(localStreak, payload.streak);
        if (JSON.stringify(merged) !== JSON.stringify(localStreak)) {
          (rawSet || store.set)('streak', merged);
          Goal.reload();
        }
      } finally { applying = wasApplying; }
      if (revision === syncRevision) dirty = false;
      Daily.synced(dirty ? 'Есть новые изменения для синхронизации.' : 'Синхронизировано с аккаунтом.');
      (rawSet || store.set)('syncAt', result.data.updated_at);
      (rawSet || store.set)('syncUser', owner);
      await refreshFreeze(owner);
      return;
    }
    Daily.synced('Не удалось синхронизировать. Запись остаётся на устройстве.');
  }
  async function pull() {
    if (!me) return;
    const owner = me.id;
    const { data, error } = await sb.from('user_state').select('data, updated_at').eq('user_id', owner).maybeSingle();
    if (owner !== me?.id || error) return;
    const local = collect();
    // впервые на этом устройстве (или другой аккаунт) — объединяем, чтобы ничего не потерять
    const firstHere = store.get('syncUser', null) !== me.id || !store.get('syncAt', null);
    if (!data) { await push(local); return; }
    const remoteNewer = new Date(data.updated_at) > new Date(store.get('syncAt', 0));
    let result = local;
    if (firstHere || (dirty && remoteNewer)) result = mergeState(local, data.data);
    else if (remoteNewer) result = { ...data.data, streak: Goal.mergeStreak(local.streak, data.data.streak) };
    // Личные чтения объединяются и после перезапуска с офлайн-изменениями.
    const devotions = Daily.merge(local.devotions, data.data.devotions);
    if (JSON.stringify(devotions) !== JSON.stringify(result.devotions)) result = { ...result, devotions };
    if (result !== local) apply(result);
    (rawSet || store.set)('syncAt', data.updated_at);
    (rawSet || store.set)('syncUser', me.id);
    if (JSON.stringify(result) !== JSON.stringify(data.data)) await push(result);
    else { dirty = false; await refreshFreeze(owner); }
  }
  function schedule() {
    dirty = true;
    syncRevision++;
    Daily.synced('Ожидает синхронизации.');
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => { push().catch(() => {}); }, 3000);
  }
  function hookStore() {
    if (rawSet) return;
    rawSet = store.set.bind(store);
    store.set = (k, v) => { const ok = rawSet(k, v); if (ok !== false && !applying && me && (SYNC_KEYS.includes(k) || k === `devotion:${me.id}`)) schedule(); return ok; };
    document.addEventListener('visibilitychange', () => {
      if (!me) return;
      if (document.hidden) { if (dirty) { clearTimeout(syncTimer); push().catch(() => {}); } }
      else pull().catch(() => {});
    });
    window.addEventListener('online', () => {
      if (me) pull().then(() => { if (dirty) schedule(); }).catch(() => {});
    });
  }

  /* ---------------- экран «Друзья» ---------------- */
  const plural = (n, a, b, c) => { const m = n % 10, h = n % 100; return m === 1 && h !== 11 ? a : m >= 2 && m <= 4 && (h < 12 || h > 14) ? b : c; };
  let readingExpanded = false, readingSelected = null;
  function statsHTML() {
    const g = Goal.stats(), pct = Math.min(100, Math.round(g.n / g.goal * 100));
    return `<section class="reading-card${readingExpanded ? ' calendar-open' : ''}" aria-label="Серия чтения">
      <div class="reading-heading"><div><h2>Серия чтения</h2><p>Дни выполнения дневной цели</p></div><button class="reading-settings" data-f="reading-calendar" aria-controls="reading-calendar-panel" aria-expanded="${readingExpanded}" aria-label="${readingExpanded ? 'Свернуть календарь' : 'Показать календарь'}">${I.next}</button></div>
      <div class="reading-summary"><div><span class="reading-current"><b>${g.streak}</b><button type="button" class="reading-freeze" data-f="reading-freeze" data-available="${g.freezeAvailable}" aria-label="Защита серии${g.freezeAvailable === null ? '' : g.freezeAvailable ? ' доступна' : ' использована'}" title="Защита серии">${Goal.shield}</button></span><span>Текущая серия</span></div><div><b>${g.best}</b><span>Личный рекорд</span></div></div>
      <div class="reading-calendar-panel" id="reading-calendar-panel" aria-hidden="${!readingExpanded}"><div class="reading-calendar-inner">${Goal.calendarHTML(readingSelected)}</div></div>
      <button class="reading-today" data-f="goal" aria-label="Цель сегодня: ${Math.min(g.n, g.goal)} из ${g.goal} стихов. Посмотреть и изменить цель"><span><span>Цель сегодня</span><span class="reading-today-value"><b>${Math.min(g.n, g.goal)} / ${g.goal}</b>${I.next}</span></span><i class="pbar"><i style="width:${pct}%"></i></i></button>
    </section>`;
  }
  function toggleReadingCalendar(button) {
    const card = button.closest('.reading-card'), panel = card?.querySelector('#reading-calendar-panel');
    if (!card || !panel) return;
    readingExpanded = !readingExpanded;
    card.classList.toggle('calendar-open', readingExpanded);
    button.setAttribute('aria-expanded', String(readingExpanded));
    button.setAttribute('aria-label', readingExpanded ? 'Свернуть календарь' : 'Показать календарь');
    panel.setAttribute('aria-hidden', String(!readingExpanded));
  }
  function selectReadingDay(button) {
    const key = button.dataset.date;
    const panel = button.closest('.reading-calendar-inner');
    if (!panel || button.disabled || !Goal.dayDetails(key)) return;
    readingSelected = key;
    panel.innerHTML = Goal.calendarHTML(readingSelected);
    panel.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
  }
  function openReadingCalendar() {
    ++profileRequest;
    friendsPage = null;
    publicProfile = null;
    profileHistory.length = 0;
    clearEdgeParents(el());
    openTab('profile');
    readingSelected = null;
    readingExpanded = true;
    refreshReadingCard();
    const card = $('.reading-card:not(.public-reading)', el());
    card?.scrollIntoView({ block: 'start' });
    $('[data-f="reading-calendar"]', card)?.focus({ preventScroll: true });
  }
  function refreshReadingCard() {
    const card = $('.reading-card:not(.public-reading)', el());
    if (card) card.outerHTML = statsHTML();
  }
  function privacySettings() {
    const local = { saved: false, likes: true, comments: true, ...store.get('privacy', {}) };
    return me ? { saved: me.saved_visible === true, likes: me.likes_visible !== false, comments: me.comments_visible !== false, friends: me.friends_visible === true } : { ...local, friends: false };
  }
  async function setPrivacy(kind, visible) {
    if (!['saved','likes','comments','friends'].includes(kind)) return false;
    if (!me) { toast('Войдите, чтобы изменить видимость профиля'); return false; }
    const uid = me.id, field = kind + '_visible';
    try {
      const { data, error } = await sb.from('profiles').update({ [field]: !!visible }).eq('id', uid).select(field).single();
      if (error || !data || me?.id !== uid) throw error || new Error('missing_profile');
      me[field] = data[field]; store.set('profileCache', me);
      if (kind !== 'friends') store.set('privacy', { ...privacySettings(), [kind]: !!visible });
      return true;
    } catch { toast('Не удалось сохранить настройку. Проверьте подключение и обновление базы.'); return false; }
  }
  let ownTab = 'posts', ownTabUser = null;
  const profileTabs = () => [
    ['posts','Публикации','<svg viewBox="0 0 24 24"><rect x="3.5" y="3.5" width="17" height="17" rx="2"/><path d="M9 3.5v17M15 3.5v17M3.5 9h17M3.5 15h17"/></svg>'],
    ['saved','Избранное',I.bookmark],['likes','Лайки',I.heart],['comments','Комментарии',I.talk]
  ];
  const addFriendIcon = '<svg viewBox="0 0 24 24"><circle cx="9" cy="7" r="3.5"/><path d="M2.5 21c0-5 2.8-7 6.5-7 1.6 0 3 .4 4 1.2M18 10v10M13 15h10"/></svg>';
  function profileHeader(p, own, summary) {
    const guest=!p, canFriends=own?!guest:summary?.friends_visible===true;
    const count=own?friends.length:Number(summary?.friends_count)||0;
    const isFriend=!own&&friends.some(x=>x.p.id===p?.id);
    return `<div class="profile-top-controls">
      ${own?(guest?'<span></span>':'<button data-f="edit" aria-label="Изменить профиль" title="Изменить профиль">'+ICON.edit+'</button>'):'<button data-f="public-back" aria-label="Назад">'+I.back+'</button>'}
      <div class="profile-top-right">${own?(guest?'':'<button data-f="add" aria-label="Добавить друга" title="Добавить друга">'+addFriendIcon+'</button>')+'<button data-f="settings" aria-label="Настройки" title="Настройки">'+ICON.menu+'</button>':isFriend?'<button data-f="public-chat" data-id="'+esc(p.id)+'" aria-label="Написать">'+ICON.send+'</button>':''}</div>
    </div><div class="profile-tiktok-hero"><div class="profile-identity"><h1>${guest?'Гость':esc(p.display_name)}</h1><p>${guest?'Личный профиль':'@'+esc(p.username)}</p>
      ${canFriends?`<button class="profile-friend-count" data-f="friends" data-id="${esc(p.id)}" aria-label="Друзья: ${count}"><b>${count}${own&&incoming.length?'<small> +'+incoming.length+'</small>':''}</b><span>Друзья</span></button>`:''}</div>
      ${guest?'<span class="ava guest" style="width:92px;height:92px">'+ICON.person+'</span>':avatar(p,92)}</div>`;
  }
  function availableTabs(own,summary){return profileTabs().filter(([id])=>own||id==='posts'||summary?.[id+'_visible']===true);}
  function tabsHTML(own,summary,selected){
    const tabs=availableTabs(own,summary),active=tabs.some(([id])=>id===selected)?selected:'posts';
    return `<div class="profile-icon-tabs" role="tablist" aria-label="Разделы профиля">${tabs.map(([id,label,icon])=>`<button type="button" id="profile-tab-${id}" data-f="profile-tab" data-kind="${id}" role="tab" aria-selected="${id===active}" aria-controls="profile-tab-content" tabindex="${id===active?0:-1}" aria-label="${label}" title="${label}">${icon}</button>`).join('')}</div><div id="profile-tab-content" class="profile-tab-content" role="tabpanel" aria-labelledby="profile-tab-${active}"></div>`;
  }
  function refreshProfileContent(){
    const panel=$('#profile-tab-content',el());if(!panel)return;
    const own=!publicProfile,p=own?me:publicProfile.p,kind=(own?ownTab:publicProfile.tab)||'posts';
    const active=availableTabs(own,publicProfile?.summary).some(([id])=>id===kind)?kind:'posts';
    panel.setAttribute('aria-labelledby','profile-tab-'+active);
    panel.innerHTML='<div class="profile-tab-body"></div>';
    const body=$('.profile-tab-body',panel);
    if(active==='posts'){
      if(!p){body.innerHTML='<div class="profile-tab-empty">'+I.text+'<p>Войдите, чтобы публиковать свои мысли.</p></div>';return;}
      Posts.profileInline(body,p.id);return;
    }
    if(own&&(active==='saved'||active==='likes')){
      const data=active==='saved'?S.saved:[...S.likes].reverse().map(id=>FEED_BY_ID.get(id)).filter(Boolean);
      body.innerHTML=data.length?data.map(it=>`<div class="profile-verse-item"><button class="profile-activity-row" data-f="profile-verse" data-id="${esc(it.id)}"><span><small>${esc(it.r)}</small><b>${esc(it.x)}</b></span></button><button class="profile-verse-remove" data-f="profile-remove-verse" data-kind="${active}" data-id="${esc(it.id)}" aria-label="${active==='saved'?'Убрать из избранного':'Убрать лайк'}">${active==='saved'?I.bookmark:I.heart}</button></div>`).join(''):'<div class="profile-tab-empty">'+(active==='saved'?I.bookmark:I.heart)+'<p>'+(active==='saved'?'Здесь будут сохранённые стихи.':'Здесь будут понравившиеся стихи.')+'</p></div>';
      return;
    }
    if(!p){body.innerHTML='<div class="profile-tab-empty">'+I.talk+'<p>Войдите, чтобы увидеть свои комментарии.</p></div>';return;}
    mountProfileActivity(body,p.id,active,own);
  }
  function selectProfileTab(kind){
    const own=!publicProfile;
    if(!availableTabs(own,publicProfile?.summary).some(([id])=>id===kind))return;
    if(own)ownTab=kind;else publicProfile.tab=kind;
    $$('[data-f="profile-tab"]',el()).forEach(b=>{const on=b.dataset.kind===kind;b.setAttribute('aria-selected',String(on));b.tabIndex=on?0:-1;});
    refreshProfileContent();
  }
  function render(){
    if(!me){friendsPage=null;publicProfile=null;profileHistory.length=0;}
    if(friendsPage){renderFriends();return;}
    if(publicProfile){renderPublicProfile();return;}
    if(!enabled||!me){renderSignedOut();return;}
    if(ownTabUser!==me.id){ownTabUser=me.id;ownTab='posts';readingExpanded=false;readingSelected=null;}
    el().innerHTML=profileHeader(me,true)+statsHTML()+tabsHTML(true,null,ownTab)+(typeof Comments!=='undefined'?'<div class="cm-notices">'+Comments.profileHTML()+'</div>':'');
    refreshProfileContent();
  }

  function friendsLink(id, count, pending = 0) {
    return `<button class="profile-friends-link" data-f="friends" data-id="${esc(id)}"><span class="friends-symbol">${ICON.people}</span><span class="grow"><b>${count == null ? 'Друзья' : count + ' ' + plural(count, 'друг', 'друга', 'друзей')}</b><small>${pending ? `${pending} ${plural(pending, 'новая заявка', 'новые заявки', 'новых заявок')}` : 'Посмотреть всех друзей'}</small></span>${I.next}</button>`;
  }
  function renderOwnFriends() {
    return `
      <div class="f-actions">
        <button data-f="add">${ICON.plus}Добавить друга</button>
        <button data-f="invite">${ICON.link}Пригласить</button>
      </div>
      ${incoming.length ? `<div class="sec-title">Заявки в друзья · ${incoming.length}</div>
        <div class="group">${incoming.map(({ f, p }) => `<div class="row person">${avatar(p)}<div class="grow">${esc(p.display_name)}<small>@${esc(p.username)}</small></div>
          <button class="pill-btn gold" data-f="accept" data-id="${f.id}">Принять</button><button class="pill-btn" data-f="remove" data-id="${f.id}" aria-label="Отклонить">✕</button></div>`).join('')}</div>` : ''}
      ${friends.length ? `<div class="group friends-directory">${friends.map(({ f, p }) => `<div class="row person" data-friend-name="${esc((p.display_name + ' ' + p.username).toLowerCase())}"><button class="friend-open" data-f="friend-profile" data-id="${p.id}">${avatar(p)}<span class="grow">${esc(p.display_name)}<small>@${esc(p.username)}</small></span></button>
          <button class="pill-btn" data-f="unfriend" data-id="${f.id}" data-name="${esc(p.display_name)}">Удалить</button></div>`).join('')}</div>`
        : '<div class="hint-card">Пока никого. Нажмите «Добавить друга» или отправьте ссылку-приглашение.</div>'}
      ${outgoing.length ? `<div class="sec-title">Ждут ответа</div><div class="group">${outgoing.map(({ f, p }) => `<div class="row person">${avatar(p, 36)}<div class="grow">${esc(p.display_name)}<small>@${esc(p.username)}</small></div>
          <button class="pill-btn" data-f="remove" data-id="${f.id}">Отменить</button></div>`).join('')}</div>` : ''}
      `;
  }
  function rememberProfileRoute() {
    profileHistory.push({ publicProfile, friendsPage, scroll: el().scrollTop });
  }
  function profileBack() {
    ++profileRequest;
    const previous = profileHistory.pop();
    if (previous) {
      publicProfile = previous.publicProfile; friendsPage = previous.friendsPage;
      render(); el().scrollTop = previous.scroll;
    } else {
      const back = publicProfile?.back || 'profile'; publicProfile = null; friendsPage = null;
      openTab(back); if (back === 'profile') render();
    }
  }
  function renderFriends() {
    const page = friendsPage;
    const own = page.id === me.id;
    el().innerHTML = `<div class="page-head subpage-head"><button class="icon-btn" data-f="friends-back" aria-label="Назад в профиль">${I.back}</button><div><h1>Друзья</h1><p>${own ? 'Ваши друзья и заявки' : esc(page.name || 'Список друзей')}</p></div></div>
      <label class="friends-search"><input type="search" placeholder="Имя или @ник" maxlength="100" value="${esc(page.query || '')}" aria-label="Поиск друзей"></label>
      <div id="friends-content">${own ? renderOwnFriends() : '<p class="sheet-text" role="status">Загружаем друзей…</p>'}</div>`;
    const input = $('.friends-search input', el());
    let timer;
    input.oninput = () => {
      page.query = input.value;
      if (own) {
        let count = 0;
        $$('[data-friend-name]', el()).forEach(row => { row.hidden = !row.dataset.friendName.includes(page.query.trim().replace(/^@/, '').toLowerCase()); if (!row.hidden) count++; });
        $('#friends-no-results')?.remove();
        if (!count && friends.length) $('#friends-content').insertAdjacentHTML('beforeend', '<p id="friends-no-results" class="sheet-text" role="status">Друзья не найдены. Попробуйте другое имя.</p>');
      } else {
        ++friendsRequest; clearTimeout(timer); timer = setTimeout(() => loadFriendDirectory(page), 250);
      }
    };
    if (own) input.oninput(); else loadFriendDirectory(page);
  }
  async function loadFriendDirectory(page, append = false) {
    const ticket = ++friendsRequest;
    const content = $('#friends-content');
    const offset = append ? page.offset : 0;
    try {
      const { data, error } = await sb.rpc('profile_friends', { p_profile: page.id, p_offset: offset, p_search: (page.query || '').trim().replace(/^@/, ''), p_limit: 51 });
      if (friendsPage !== page || ticket !== friendsRequest || !content.isConnected) return;
      if (error) throw error;
      if (!data.visible) { content.innerHTML = '<div class="hint-card">Пользователь скрыл свой список друзей.</div>'; return; }
      const rows = data.friends.slice(0, 50);
      const html = rows.map(p => `<div class="row person"><button class="friend-open" data-f="friend-profile" data-id="${p.id}">${avatar(p)}<span class="grow">${esc(p.display_name)}<small>@${esc(p.username)}</small></span>${I.next}</button></div>`).join('');
      if (append) { $('#friends-more')?.remove(); $('.friends-directory', content).insertAdjacentHTML('beforeend', html); }
      else content.innerHTML = rows.length ? `<div class="group friends-directory">${html}</div>` : `<div class="hint-card">${page.query ? 'Никого не нашли. Попробуйте другое имя.' : 'Здесь пока нет друзей.'}</div>`;
      page.offset = offset + rows.length;
      if (data.friends.length > 50) content.insertAdjacentHTML('beforeend', '<button class="pill-btn friends-more" id="friends-more" data-f="friends-more">Показать ещё</button>');
    } catch (error) {
      if (friendsPage !== page || ticket !== friendsRequest || !content.isConnected) return;
      if (!append) content.innerHTML = '<div class="hint-card">Не удалось загрузить друзей. Проверьте соединение.<button class="pill-btn" data-f="friends-retry">Повторить</button></div>';
      else { const button = $('#friends-more'); if (button) button.disabled = false; toast('Не удалось загрузить друзей'); }
    }
  }
  async function setFriendsVisible(visible) { return setPrivacy('friends', visible); }
  function shareHTML(s) {
    const [g1, g2] = gradFor(s.verse_id);
    const art = typeof artForId === 'function' ? artForId(s.verse_id) : null;
    return `<div class="inbox-item${s.read_at ? '' : ' new'}" role="button" data-f="open" data-id="${s.id}" style="--g1:${g1};--g2:${g2}${art ? `;--img:url('${art.src}')` : ''}">
      <div class="from">${avatar(s.s, 28)}<b>${esc(s.s?.display_name || 'Друг')}</b><span>${esc(ago(s.created_at))}</span></div>
      ${s.note ? `<div class="note">${esc(s.note)}</div>` : ''}
      <p>${esc(s.body)}</p><small>${esc(s.ref)}</small>
    </div>`;
  }
  async function viewProfile(id) {
    if (!sb) return;
    const ticket = ++profileRequest;
    const origin = $('.view.on')?.dataset.view || 'profile';
    const saveRoute = () => { if (origin === 'profile' && (friendsPage || publicProfile)) rememberProfileRoute(); else if (origin !== 'profile') { profileHistory.length = 0; clearEdgeParents(el()); } };
    if (id === me?.id) { saveRoute(); friendsPage = null; publicProfile = null; closeSheet(); openTab('profile'); render(); return; }
    let p;
    try {
      const result = await sb.from('profiles').select('id,username,display_name,avatar_color,avatar_url').eq('id', id).maybeSingle();
      if (result.error) throw result.error;
      p = result.data;
    } catch { if (ticket === profileRequest) toast('Не удалось загрузить профиль. Попробуйте ещё раз.'); return; }
    if (ticket !== profileRequest || $('.view.on')?.dataset.view !== origin) return;
    if (!p) return toast('Профиль недоступен');
    saveRoute();
    friendsPage = null;
    publicProfile = { p, back: origin };
    closeSheet(); openTab('profile'); render();
  }
  function publicStatsHTML(summary) {
    return `<section class="reading-card public-reading" aria-label="Серия чтения"><div class="reading-heading"><div><h2>Серия чтения</h2><p>Дни выполнения дневной цели</p></div></div><div class="reading-summary"><div><b>${Math.max(0, Number(summary.streak) || 0)}</b><span>дней подряд</span></div><div><b>${Math.max(0, Number(summary.best) || 0)}</b><span>Личный рекорд</span></div></div></section>`;
  }
  function renderPublicProfile(){
    const route=publicProfile,{p,back}=route;
    route.tab ||= 'posts';
    el().innerHTML='<div class="public-profile-header">'+profileHeader(p,false,route.summary)+'</div><div class="public-profile-data">'+(route.summary?publicStatsHTML(route.summary):'<p class="profile-post-empty">Загружаем статистику…</p>')+'</div><div class="public-profile-tabs">'+tabsHTML(false,route.summary,route.tab)+'</div>';
    el().dataset.profileBack=back;
    refreshProfileContent();
    const target=$('.public-profile-data',el());
    sb.rpc('profile_public_summary',{p_profile:p.id}).then(({data,error})=>{
      if(publicProfile!==route||friendsPage||!target.isConnected)return;
      if(error||!data){route.summary=null;route.tab='posts';target.innerHTML='<p class="profile-post-empty">Статистика профиля пока недоступна.</p>';}
      else {route.summary=data;if(!availableTabs(false,data).some(([id])=>id===route.tab))route.tab='posts';target.innerHTML=publicStatsHTML(data);}
      $('.public-profile-header',el()).innerHTML=profileHeader(p,false,route.summary);
      $('.public-profile-tabs',el()).innerHTML=tabsHTML(false,route.summary,route.tab);
      refreshProfileContent();
    }).catch(()=>{if(target.isConnected)target.textContent='Не удалось загрузить статистику.';});
  }
  function mountProfileActivity(container,id,kind,own=false){
    const viewer=me?.id;let offset=0,busy=false,entries=[];
    container.innerHTML='<div class="profile-inline-activity"></div><div class="profile-activity-pages"></div>';
    const list=$('.profile-inline-activity',container),pages=$('.profile-activity-pages',container);
    const current=()=>container.isConnected&&me?.id===viewer;
    async function load(append=false){
      if(busy)return;busy=true;
      if(!append){offset=0;entries=[];list.innerHTML='<p class="profile-post-empty">Загружаем…</p>';}
      pages.innerHTML='';
      try{
        let rows,visible=true;
        if(own&&kind==='comments'){
          const {data,error}=await sb.from('comments').select('id,verse_key,body,created_at').eq('author',id).order('created_at',{ascending:false}).order('id',{ascending:false}).range(offset,offset+30);
          if(error)throw error;rows=data||[];
        }else{
          const {data,error}=await sb.rpc('profile_public_activity',{p_profile:id,p_kind:kind,p_offset:offset});
          if(error||!data)throw error||new Error('missing');visible=data.visible;rows=Array.isArray(data.items)?data.items:[];
        }
        if(!current())return;
        if(!visible){list.innerHTML='<div class="profile-tab-empty">Раздел скрыт.</div>';return;}
        const batch=rows.slice(0,30);
        const normalized=await Promise.all(batch.map(async row=>{
          const key=String(kind==='comments'?row.verse_key:row.id||'');
          const match=/^(\d{1,2})\.(\d{1,3})\.(\d{1,3})(?:-(\d{1,3}))?$/.exec(key);
          if(!match)return null;
          const b=+match[1]-1,c=+match[2],v=+match[3],end=+(match[4]||match[3]);
          if(!BOOKS[b]||c<1||c>BOOKS[b].c||v<1||end<v||end>200)return null;
          let body=kind==='comments'?String(row.body||''):FEED_BY_ID.get(key)?.x||'';
          if(!body&&kind!=='comments')try{const book=await loadBook(b);body=(book.c[c-1]||[]).slice(v-1,end).join(' ');}catch{}
          return {b,c,v,end,ref:BOOKS[b].r+' '+c+':'+v+(end>v?'–'+end:''),body,date:row.created_at};
        }));
        if(!current())return;
        if(!append)list.innerHTML='';
        for(const it of normalized.filter(Boolean)){
          const i=entries.push(it)-1;
          list.insertAdjacentHTML('beforeend',`<button class="profile-activity-row" data-inline-index="${i}"><span><small>${esc(it.ref)}${it.date?' · '+esc(ago(it.date)):''}</small><b>${esc(it.body||'Открыть стих')}</b></span>${I.next}</button>`);
        }
        offset+=batch.length;
        if(!entries.length)list.innerHTML='<div class="profile-tab-empty">'+(kind==='comments'?I.talk:kind==='saved'?I.bookmark:I.heart)+'<p>Здесь пока нет записей.</p></div>';
        if(rows.length>30)pages.innerHTML='<button class="pill-btn" data-inline-more>Показать ещё</button>';
      }catch{if(current()){if(!append)list.innerHTML='<p class="profile-post-empty">Не удалось загрузить раздел.</p>';pages.innerHTML='<button class="pill-btn" data-inline-retry>Повторить</button>';}}
      finally{busy=false;}
    }
    container.addEventListener('click',e=>{
      if(e.target.closest('[data-inline-more]'))return load(true);
      if(e.target.closest('[data-inline-retry]'))return load(offset>0);
      const b=e.target.closest('[data-inline-index]');if(!b)return;
      const it=entries[+b.dataset.inlineIndex];if(it){openTab('bible');openChapter(it.b,it.c,[it.v,it.end]);}
    });
    load();
  }

  async function showProfileActivity(id, kind) {
    if (!me || !['likes','saved','comments'].includes(kind)) return;
    const labels = { likes: 'Лайки', saved: 'Избранное', comments: 'Комментарии' };
    const viewer = me.id;
    openSheet(`<h2>${labels[kind]}</h2><div class="profile-activity-list" role="status">Загружаем…</div><div class="profile-activity-pages"></div>`, (sheet) => {
      const list = $('.profile-activity-list',sheet), pages = $('.profile-activity-pages',sheet);
      let offset = 0, busy = false, token = 0, entries = [];
      const current = t => t === token && list.isConnected && !sheet.hidden && me?.id === viewer;
      const parse = row => {
        const key = String(kind === 'comments' ? row.verse_key : row.id || '');
        const match = /^(\d{1,2})\.(\d{1,3})\.(\d{1,3})(?:-(\d{1,3}))?$/.exec(key);
        if (!match) return null;
        const b = +match[1]-1,c = +match[2],v = +match[3],end = +(match[4] || match[3]);
        if (!BOOKS[b] || c < 1 || c > BOOKS[b].c || v < 1 || end < v || end > 200) return null;
        return { key,b,c,v,end,ref: BOOKS[b].r+' '+c+':'+v+(end>v?'–'+end:''),body:kind==='comments'?String(row.body||''):FEED_BY_ID.get(key)?.x||'',date:row.created_at };
      };
      async function load(append=false) {
        if(busy)return; busy=true;const t=++token;
        try {
          const {data,error}=await sb.rpc('profile_public_activity',{p_profile:id,p_kind:kind,p_offset:append?offset:0});
          if(!current(t))return;
          if(error||!data)throw error||new Error('missing');
          if(!data.visible){list.innerHTML='<p class="profile-post-empty">Этот раздел скрыт пользователем.</p>';pages.innerHTML='';return;}
          const rows=Array.isArray(data.items)?data.items:[], batch=rows.slice(0,30);
          const normalized=await Promise.all(batch.map(async row=>{
            const item=parse(row);if(!item)return null;
            if(!item.body&&kind!=='comments')try{const book=await loadBook(item.b);item.body=(book.c[item.c-1]||[]).slice(item.v-1,item.end).join(' ');}catch{}
            return item;
          }));
          if(!current(t))return;
          if(!append){entries=[];list.innerHTML='';offset=0;}
          for(const item of normalized.filter(Boolean)){
            const index=entries.push(item)-1;
            list.insertAdjacentHTML('beforeend',`<button class="profile-activity-row" data-activity-index="${index}"><span><small>${esc(item.ref)}${item.date?' · '+esc(ago(item.date)):''}</small><b>${esc(item.body||'Открыть стих')}</b></span>${I.next}</button>`);
          }
          offset+=batch.length;
          if(!entries.length)list.innerHTML='<p class="profile-post-empty">Здесь пока нет записей.</p>';
          pages.innerHTML=rows.length>30?'<button class="pill-btn" data-activity-more>Показать ещё</button>':'';
        }catch{if(current(t)){if(!append)list.innerHTML='<p class="profile-post-empty">Не удалось загрузить раздел.</p>';pages.innerHTML='<button class="pill-btn" data-activity-retry>Повторить</button>';}}
        finally{if(t===token)busy=false;}
      }
      sheet.addEventListener('click',e=>{
        if(e.target.closest('[data-activity-more]'))return load(true);
        if(e.target.closest('[data-activity-retry]'))return load(offset>0);
        const b=e.target.closest('[data-activity-index]');if(!b)return;
        const item=entries[+b.dataset.activityIndex];if(!item)return;
        closeSheet();openTab('bible');openChapter(item.b,item.c,[item.v,item.end]);
      });
      load();
    });
  }
  function renderSignedOut(){
    if(ownTabUser!==null){ownTabUser=null;ownTab='posts';readingExpanded=false;readingSelected=null;}
    el().innerHTML=profileHeader(null,true)+(enabled?'<div class="profile-guest-login"><button class="btn-auth tg" data-f="login-tg">'+ICON.tg+'Войти через Telegram</button>'+(CFG.emailLogin?'<button class="btn-auth" data-f="login-mail">'+ICON.mail+'Войти по почте</button>':'')+'</div>':'')+statsHTML()+tabsHTML(true,null,ownTab);
    refreshProfileContent();
  }

  /* ---------------- вход через Telegram ---------------- */
  async function callTg(body) {
    const r = await fetch(`${CFG.supabaseUrl}/functions/v1/telegram`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: CFG.supabaseKey, Authorization: `Bearer ${CFG.supabaseKey}` },
      body: JSON.stringify(body),
    });
    return r.json();
  }
  async function loginTelegram() {
    const n = nonce();
    let res;
    try { res = await callTg({ action: 'start', nonce: n }); } catch { res = null; }
    if (!res?.link) { toast('Не удалось связаться с сервером'); return; }
    const appLink = `tg://resolve?domain=${encodeURIComponent(CFG.telegramBot)}&start=login_${n}`;
    closeSheet();
    openSheet(`
      <h2>Вход через Telegram</h2>
      <p class="sheet-text">Откройте Telegram, нажмите <b>«Старт»</b> в чате с ботом и вернитесь сюда — вход выполнится сам.</p>
      <div class="sheet-actions">
        <a class="primary as-btn" href="${appLink}">${ICON.tg}Открыть Telegram</a>
      </div>
      <p class="sheet-text small">Нет приложения Telegram? <a href="${esc(res.link)}" target="_blank" rel="noopener">Открыть в браузере</a></p>
      <p class="sheet-text small wait" id="tg-wait">Ждём подтверждения…</p>`, null, () => stopPoll());
    startPoll(n);
  }
  function stopPoll() { clearTimeout(pollTimer); pollTimer = null; document.removeEventListener('visibilitychange', onVisible); }
  let pollNonce = null, pollUntil = 0;
  function onVisible() { if (!document.hidden && pollNonce) { clearTimeout(pollTimer); poll(); } }
  function startPoll(n) {
    pollNonce = n; pollUntil = Date.now() + 10 * 60 * 1000;
    document.addEventListener('visibilitychange', onVisible);
    pollTimer = setTimeout(poll, 2000);
  }
  async function poll() {
    if (!pollNonce) return;
    if (Date.now() > pollUntil) { stopPoll(); setWait('Время вышло. Попробуйте ещё раз.'); return; }
    let r = null;
    try { r = await callTg({ action: 'poll', nonce: pollNonce }); } catch { /* сеть */ }
    if (r?.status === 'ok' && r.token_hash) {
      const n = pollNonce; pollNonce = null; stopPoll();
      const { error } = await sb.auth.verifyOtp({ token_hash: r.token_hash, type: 'magiclink' });
      if (error) { setWait('Не получилось войти: ' + error.message); return; }
      void n;
      await afterLogin();
      return;
    }
    if (r?.status === 'expired') { stopPoll(); pollNonce = null; setWait('Ссылка устарела. Нажмите «Войти через Telegram» ещё раз.'); return; }
    pollTimer = setTimeout(poll, document.hidden ? 4000 : 2000);
  }
  function setWait(t) { const w = $('#tg-wait'); if (w) w.textContent = t; }

  /* ---------------- вход по почте (код из письма) ---------------- */
  function loginMail() {
    closeSheet();
    openSheet(`
      <h2>Вход по почте</h2>
      <form class="auth-form" id="mail-form">
        <label>Электронная почта<input type="email" name="email" autocomplete="email" inputmode="email" required placeholder="you@example.com"></label>
        <button class="primary as-btn" type="submit">Получить код</button>
      </form>
      <form class="auth-form" id="code-form" hidden>
        <p class="sheet-text">Мы отправили код на <b id="mail-to"></b>. Письмо может прийти в «Спам».</p>
        <label>Код из письма<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6,10}" required placeholder="123456"></label>
        <button class="primary as-btn" type="submit">Войти</button>
      </form>`, (sheet) => {
      let email = '';
      $('#mail-form', sheet).addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = $('#mail-form button', sheet);
        email = new FormData(e.target).get('email').trim().toLowerCase();
        btn.disabled = true; btn.textContent = 'Отправляем…';
        const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
        btn.disabled = false; btn.textContent = 'Получить код';
        if (error) { toast(/rate|limit|seconds/i.test(error.message) ? 'Слишком часто, подождите минуту' : 'Ошибка: ' + error.message); return; }
        $('#mail-to', sheet).textContent = email;
        $('#mail-form', sheet).hidden = true;
        $('#code-form', sheet).hidden = false;
        $('#code-form input', sheet).focus();
      });
      $('#code-form', sheet).addEventListener('submit', async (e) => {
        e.preventDefault();
        const token = new FormData(e.target).get('code').trim();
        const btn = $('#code-form button', sheet);
        btn.disabled = true;
        const { error } = await sb.auth.verifyOtp({ email, token, type: 'email' });
        btn.disabled = false;
        if (error) { toast('Неверный или устаревший код'); return; }
        await afterLogin();
      });
    });
  }

  async function afterLogin() {
    closeSheet();
    await refresh();
    if (!me) { toast('Профиль не найден, попробуйте ещё раз'); return; }
    toast(`Добро пожаловать, ${me.display_name}!`);
    openTab('profile');
    render();
    if (pendingAdd) { const u = pendingAdd; pendingAdd = null; addByUsername(u); }
  }

  /* ---------------- профиль ---------------- */
  function editProfile() {
    closeSheet();
    openSheet(`
      <h2>Профиль</h2>
      <div class="ava-edit">
        <div class="ava-big">${avatar(me, 96)}</div>
        <div class="ava-btns">
          <label class="pill-btn gold">Загрузить фото<input type="file" accept="image/*" hidden id="ava-file"></label>
          <button type="button" class="pill-btn" data-f="ava-remove"${me.avatar_url ? '' : ' hidden'}>Убрать</button>
        </div>
      </div>
      <form class="auth-form" id="prof-form">
        <div class="form-hint" style="text-align:center;margin:0">Цвет, если фото нет</div>
        <div class="ava-pick">${COLORS.map((c, i) => `<button type="button" data-color="${i}" class="${i === me.avatar_color ? 'on' : ''}" style="--c:${c}" aria-label="Цвет ${i + 1}"></button>`).join('')}</div>
        <label>Имя<input name="name" maxlength="40" required value="${esc(me.display_name)}"></label>
        <label>Ник (по нему вас найдут друзья)<input name="username" maxlength="24" required pattern="[a-z0-9_]{3,24}" value="${esc(me.username)}" autocapitalize="off" autocorrect="off" spellcheck="false"></label>
        <small class="form-hint">Латиница в нижнем регистре, цифры и «_», от 3 до 24 символов.</small>
        <button class="primary as-btn" type="submit">Сохранить</button>
      </form>
      <button class="danger-link" data-f="logout">Выйти из аккаунта</button>`, (sheet) => {
      let color = me.avatar_color;
      sheet.addEventListener('click', async (e) => {
        const c = e.target.closest('[data-color]');
        if (c) { color = +c.dataset.color; $$('[data-color]', sheet).forEach((b) => b.classList.toggle('on', b === c)); }
        if (e.target.closest('[data-f=ava-remove]')) {
          try { await removeAvatar(); refreshAva(); render(); toast('Фото убрано'); } catch { toast('Не получилось'); }
        }
        if (e.target.closest('[data-f=logout]')) {
          closeSheet();
          await signOut();
        }
      });
      const refreshAva = () => {
        $('.ava-big', sheet).innerHTML = avatar({ ...me, avatar_color: color }, 96);
        $('[data-f=ava-remove]', sheet).hidden = !me.avatar_url;
      };
      $('#ava-file', sheet).addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        $('.ava-big', sheet).classList.add('loading');
        try { await setAvatar(file); refreshAva(); render(); toast('Фото обновлено'); }
        catch (err) { toast(/size|large|413/i.test(String(err?.message || err?.statusCode)) ? 'Слишком большой файл' : 'Не удалось загрузить фото'); }
        finally { $('.ava-big', sheet).classList.remove('loading'); }
      });
      const uname = $('[name=username]', sheet);
      uname.addEventListener('input', () => { uname.value = uname.value.toLowerCase().replace(/[^a-z0-9_]/g, ''); });
      $('#prof-form', sheet).addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const patch = { display_name: fd.get('name').trim(), username: fd.get('username').trim(), avatar_color: color };
        const { error } = await sb.from('profiles').update(patch).eq('id', me.id);
        if (error) { toast(error.code === '23505' ? 'Этот ник уже занят' : 'Не удалось сохранить'); return; }
        Object.assign(me, patch);
        closeSheet(); render(); toast('Сохранено');
      });
    });
  }

  /* ---------------- поиск и добавление друзей ---------------- */
  function addFriendSheet() {
    closeSheet();
    openSheet(`
      <h2>Добавить друга</h2>
      <form class="auth-form" id="find-form">
        <label>Ник или имя<input name="q" required minlength="2" placeholder="например, ivan" autocapitalize="off" autocorrect="off" spellcheck="false"></label>
      </form>
      <div id="find-res" class="find-res"></div>`, (sheet) => {
      const input = $('[name=q]', sheet);
      let t;
      const search = async () => {
        const q = input.value.trim().replace(/^@/, '').replace(/[^\p{L}\p{N}_ ]/gu, '');
        const box = $('#find-res', sheet);
        if (q.length < 2) { box.innerHTML = ''; return; }
        const { data } = await sb.from('profiles').select('id, username, display_name, avatar_color, avatar_url')
          .or(`username.ilike.${q.toLowerCase()}%,display_name.ilike.%${q}%`).neq('id', me.id).limit(12);
        const known = new Map([...friends, ...incoming, ...outgoing].map(({ p }) => [p.id, true]));
        box.innerHTML = (data || []).length ? `<div class="group">${data.map((p) => `<div class="row person">${avatar(p, 40)}<div class="grow">${esc(p.display_name)}<small>@${esc(p.username)}</small></div>
          ${known.has(p.id) ? '<span class="val">уже в списке</span>' : `<button class="pill-btn gold" data-f="request" data-uid="${p.id}">Добавить</button>`}</div>`).join('')}</div>`
          : '<div class="hint-card">Никого не нашли. Проверьте ник или отправьте другу ссылку-приглашение.</div>';
      };
      input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(search, 300); });
      $('#find-form', sheet).addEventListener('submit', (e) => { e.preventDefault(); search(); });
      sheet.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-f=request]');
        if (!b) return;
        b.disabled = true;
        await sendRequest(b.dataset.uid);
        b.outerHTML = '<span class="val">заявка отправлена</span>';
      });
      setTimeout(() => input.focus(), 250);
    });
  }
  async function sendRequest(uid) {
    const { error } = await sb.from('friendships').insert({ requester: me.id, addressee: uid });
    if (error && error.code === '23505') {
      // встречная заявка уже есть — просто принимаем её
      const back = incoming.find(({ p }) => p.id === uid);
      if (back) { await sb.from('friendships').update({ status: 'accepted' }).eq('id', back.f.id); toast('Вы теперь друзья'); }
      else toast('Заявка уже отправлена');
    } else if (error) { toast('Не удалось отправить заявку'); return; }
    else toast('Заявка отправлена');
    await loadAll(); render();
  }
  async function addByUsername(username) {
    const { data } = await sb.from('profiles').select('id, username, display_name, avatar_color, avatar_url').eq('username', username).maybeSingle();
    if (!data) { toast('Пользователь не найден'); return; }
    if (data.id === me.id) { toast('Это ваша ссылка-приглашение'); return; }
    if ([...friends, ...outgoing].some(({ p }) => p.id === data.id)) { toast(`${data.display_name} уже в списке`); return; }
    closeSheet();
    openSheet(`<h2>Добавить в друзья?</h2>
      <div class="confirm-person">${avatar(data, 64)}<b>${esc(data.display_name)}</b><small>@${esc(data.username)}</small></div>
      <div class="sheet-actions"><button class="primary" data-ok>Добавить</button></div>`, (sheet) => {
      $('[data-ok]', sheet).addEventListener('click', async () => { closeSheet(); await sendRequest(data.id); });
    });
  }
  async function invite() {
    const url = `${appUrl()}?add=${encodeURIComponent(me.username)}#app`;
    const data = { title: 'Свиток', text: `Добавь меня в друзья в «Свитке» — будем делиться стихами из Библии. Мой ник: @${me.username}`, url };
    try {
      if (navigator.share) await navigator.share(data);
      else { await copyText(url); toast('Ссылка скопирована'); }
    } catch { /* отмена */ }
  }

  /* ---------------- отправить стих другу ---------------- */
  async function sendVerse(it, initialNote = '') {
    if (!enabled) { toast('Скоро'); return; }
    if (!me) {
      closeSheet();
      openTab('profile');
      toast('Войдите, чтобы отправлять стихи друзьям');
      return;
    }
    if (!friends.length) await loadAll();
    closeSheet();
    openSheet(`
      <h2>Отправить в чат</h2>
      <div class="send-verse"><p>${esc(it.x)}</p><small>${esc(it.r)}</small></div>
      ${friends.length ? `
        <div class="friend-pick">${friends.map(({ p }) => `<button data-uid="${p.id}">${avatar(p, 52)}<span>${esc(p.display_name.split(' ')[0])}</span></button>`).join('')}</div>
        <form class="auth-form" id="send-form">
          <label>Комментарий к местописанию<input name="note" maxlength="2000" value="${esc(initialNote)}" placeholder="Подумал о тебе…"></label>
          <button class="primary as-btn" type="submit" disabled>${ICON.send}Отправить в чат</button>
        </form>`
        : `<div class="hint-card">У вас пока нет друзей в «Свитке».</div>
        <div class="sheet-actions"><button class="primary" data-f="add">${ICON.plus}Добавить друга</button></div>`}`, (sheet) => {
      const chosen = new Set();
      sheet.addEventListener('click', (e) => {
        if (e.target.closest('[data-f=add]')) { addFriendSheet(); return; }
        const b = e.target.closest('.friend-pick [data-uid]');
        if (!b) return;
        const id = b.dataset.uid;
        if (chosen.has(id)) chosen.delete(id); else chosen.add(id);
        b.classList.toggle('on', chosen.has(id));
        $('#send-form button', sheet).disabled = !chosen.size;
      });
      $('#send-form', sheet)?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const note = new FormData(e.target).get('note').trim() || null;
        const btn = $('#send-form button', sheet);
        btn.disabled = true;
        const error = await Chats.sendVerse(it, [...chosen], note);
        if (error) { btn.disabled = false; toast('Не удалось отправить в чат'); return; }
        closeSheet();
        toast(chosen.size > 1 ? `Отправлено в ${chosen.size} чатов` : 'Отправлено в чат');
      });
    });
  }

  /* ---------------- клики на экране ---------------- */
  function onClick(e) {
    const b = e.target.closest('[data-f]');
    if (!b) return;
    const f = b.dataset.f;
    if (f === 'public-back' || f === 'friends-back') profileBack();
    else if (f === 'friends') { rememberProfileRoute(); friendsPage = { id: b.dataset.id, name: publicProfile?.p.display_name, query: '' }; render(); el().scrollTop = 0; }
    else if (f === 'friend-profile') viewProfile(b.dataset.id);
    else if (f === 'friends-retry') loadFriendDirectory(friendsPage);
    else if (f === 'friends-more') { b.disabled = true; loadFriendDirectory(friendsPage, true); }
    else if (f === 'public-chat') { const id = b.dataset.id; publicProfile = null; friendsPage = null; profileHistory.length = 0; openTab('chats'); Chats.createDirect(id); }
    else if (f === 'login-tg') loginTelegram();
    else if (f === 'reading-calendar') toggleReadingCalendar(b);
    else if (f === 'reading-freeze') Goal.openFreeze();
    else if (f === 'reading-day') selectReadingDay(b);
    else if (f === 'profile-tab') selectProfileTab(b.dataset.kind);
    else if (f === 'profile-verse') {
      const it=S.saved.find(x=>x.id===b.dataset.id)||FEED_BY_ID.get(b.dataset.id);
      if(it){openTab('bible');openChapter(it.b,it.c,it.v);}
    }
    else if (f === 'profile-remove-verse') {
      if(publicProfile)return;
      const it=S.saved.find(x=>x.id===b.dataset.id)||FEED_BY_ID.get(b.dataset.id);
      if(it){if(b.dataset.kind==='saved'){if(isSaved(it.id))toggleSave(it,true);}else if(S.likes.has(it.id))toggleLike(null,it);refreshProfileContent();}
    }
    else if (f === 'goal') { if (typeof Goal !== 'undefined') Goal.openSheet(); }
    else if (f === 'saved') { savedTab = 'saved'; openTab('saved'); }
    else if (f === 'liked') { savedTab = 'liked'; openTab('saved'); }
    else if (f === 'comments') { if (me) showProfileActivity(me.id, 'comments'); else toast('Войдите, чтобы посмотреть свои комментарии'); }
    else if (f === 'public-activity') showProfileActivity(b.dataset.id,b.dataset.kind);
    else if (f === 'login-mail') loginMail();
    else if (f === 'edit') editProfile();
    else if (f === 'add') addFriendSheet();
    else if (f === 'invite') invite();
    else if (f === 'accept') {
      sb.from('friendships').update({ status: 'accepted' }).eq('id', b.dataset.id)
        .then(({ error }) => { if (error) toast('Не получилось'); else toast('Вы теперь друзья'); return loadAll(); }).then(render);
    } else if (f === 'remove') {
      sb.from('friendships').delete().eq('id', b.dataset.id).then(({ error }) => { if (error) toast('Не удалось отменить заявку'); return loadAll(); }).then(render);
    } else if (f === 'unfriend') {
      if (!confirm(`Удалить ${b.dataset.name} из друзей?`)) return;
      sb.from('friendships').delete().eq('id', b.dataset.id).then(({ error }) => { if (error) toast('Не удалось удалить друга'); return loadAll(); }).then(render);
    } else if (f === 'open') {
      const s = inbox.find((x) => String(x.id) === b.dataset.id);
      if (s && s.book != null) { openTab('bible'); openChapter(s.book, s.chapter, [s.v1, s.v2]); }
    }
  }

  async function init() {
    const params = new URLSearchParams(location.search);
    if (params.get('add')) {
      pendingAdd = params.get('add').toLowerCase().replace(/[^a-z0-9_]/g, '');
      history.replaceState(null, '', location.pathname + location.hash);
    }
    el().addEventListener('click', onClick);
    el().addEventListener('keydown',e=>{
      const tab=e.target.closest('[data-f="profile-tab"]');
      if(!tab||!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
      const tabs=$('[data-f="profile-tab"]',el()),i=tabs.indexOf(tab);if(i<0)return;e.preventDefault();
      const next=e.key==='Home'?0:e.key==='End'?tabs.length-1:(i+(e.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;
      tabs[next].focus();selectProfileTab(tabs[next].dataset.kind);
    });
    if (!enabled) { render(); return; }
    hookStore();
    sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'svitok-auth' },
    });
    if (restoreCachedIdentity()) { Goal.setFreezeAccount(me.id); render(); Chats.connect(); }
    const { data: sessionData, error: sessionError } = await sb.auth.getSession();
    if (!sessionError) {
      const nextUser = sessionData.session?.user || null;
      if (nextUser?.id !== user?.id) { me = null; friends = []; incoming = []; outgoing = []; }
      user = nextUser;
    }
    const cached = store.get('profileCache', null);
    if (user && cached?.id === user.id) { me = cached; render(); }
    Chats.connect();
    if ($('#app').dataset.tab === 'chats') Chats.render();
    await refresh().catch(() => {});
    // в мини-аппе Telegram входим сами по подписанным данным Telegram
    if (!me && Tg.inTg) {
      const wa = await Tg.ready();
      if (wa && wa.initData) {
        try {
          const r = await callTg({ action: 'webapp', initData: wa.initData });
          if (r?.token_hash) {
            const { error } = await sb.auth.verifyOtp({ token_hash: r.token_hash, type: 'magiclink' });
            if (!error) { await refresh().catch(() => {}); if (me) toast(`Вы вошли через Telegram, ${me.display_name}`); }
          }
        } catch { /* остаёмся гостем */ }
      }
    }
    render();
    if (pendingAdd) {
      if (me) { const u = pendingAdd; pendingAdd = null; openTab('profile'); addByUsername(u); }
      else { openTab('profile'); toast('Войдите, чтобы добавить друга'); }
    }
    document.addEventListener('visibilitychange', () => { if (!document.hidden && me) loadAll().then(() => { if ($('[data-view=profile]').classList.contains('on')) render(); }); });
    setInterval(() => { if (!document.hidden && me) loadAll(); }, 90_000);
  }

  async function accessToken() { if (!sb) return null; const { data } = await sb.auth.getSession(); return data.session?.access_token || null; }
  async function signOut() {
    if (!sb) return;
    const { error } = await sb.auth.signOut();
    if (error) { toast('Не удалось выйти'); return; }
    me = null; user = null; friends = []; incoming = []; outgoing = []; inbox = [];
    Goal.setFreezeAccount(null);
    store.set('profileCache', null);
    Daily.identityChanged();
    Chats.connect();
    await Reminders.init();
    updateBadge(); openTab('profile'); render(); toast('Вы вышли из аккаунта');
  }
  const isTelegram = () => !!user?.user_metadata?.tg_id;

  return {
    init, render, addFriendSheet, openReadingCalendar, refreshReadingCard, refreshProfileContent, sendVerse, viewProfile, accessToken, signOut, isTelegram, avatar, ago, updateBadge, setFriendsVisible, privacySettings, setPrivacy,
    get friends() { return friends.map((x) => x.p); },
    get enabled() { return enabled; }, get sb() { return sb; }, get me() { return me; },
  };
})();
