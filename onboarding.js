'use strict';

/* ======================================================================
   Первый запуск (знакомство) и цель на день.
   Использует общие помощники из app.js: $, $$, esc, store, S, persist,
   TOPICS, resetFeed, toast, openSheet, closeSheet, I.
   ====================================================================== */

/* ---------------- цель на день ---------------- */
const Goal = (() => {
  const OPTIONS = [
    { min: '2 минуты', n: 5, note: 'Пара стихов — коротко, но каждый день' },
    { min: '5 минут', n: 10, note: 'Спокойное начало или конец дня' },
    { min: '10 минут', n: 20, note: 'Время подумать над каждым стихом' },
    { min: '15+ минут', n: 30, note: 'Для тех, кто хочет глубже' },
  ];
  const DWELL = 2.5; // сек на стихе, чтобы он засчитался

  // Даты календаря устройства, без деления локального времени на 24 часа (переходы DST).
  const dateKey = (d) => [d.getFullYear(), d.getMonth() + 1, d.getDate()].join('-');
  const ordinal = (s) => {
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(s || ''));
    if (!m) return NaN;
    const t = Date.UTC(+m[1], +m[2] - 1, +m[3]), d = new Date(t);
    return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? t / 864e5 : NaN;
  };
  const keyFromOrdinal = (n) => { const d = new Date(n * 864e5); return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()].join('-'); };
  const today = () => dateKey(new Date());
  const monday = (n) => n - ((n + 3) % 7 + 7) % 7;
  const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  const shield = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 4.5 6v5c0 4.5 3 7.5 7.5 10 4.5-2.5 7.5-5.5 7.5-10V6L12 3Z"/></svg>';
  function history(s) {
    if (!s) return [];
    if (Array.isArray(s.days)) return s.days.map(ordinal).filter(Number.isFinite);
    // В старой версии известна только последняя непрерывная серия, не вся история.
    const last = ordinal(s.last), count = Math.max(1, Math.min(36600, Math.floor(Number(s.count) || 0)));
    return Number.isFinite(last) ? Array.from({ length: count }, (_, i) => last - i) : [];
  }
  // История прогресса хранится вместе с серией и синхронизируется через существующий user_state.
  function mergeActivity(a, b) {
    const merged = new Map();
    for (const source of [a, b]) for (const [key, value] of Object.entries(source || {})) {
      const n = ordinal(key);
      if (!Number.isFinite(n) || !value || !Number.isFinite(value.n) || value.n < 0) continue;
      const prev = merged.get(n);
      const next = { n: Math.floor(value.n), goal: Number.isFinite(value.goal) && value.goal > 0 ? value.goal : null, done: !!value.done, ts: Number(value.ts) || 0 };
      if (!prev) merged.set(n, next);
      else merged.set(n, { n: Math.max(prev.n, next.n), goal: next.goal != null && (prev.goal == null || next.ts >= prev.ts) ? next.goal : prev.goal, done: prev.done || next.done, ts: Math.max(prev.ts, next.ts) });
    }
    return Object.fromEntries([...merged].sort((a, b) => a[0] - b[0]).map(([n, value]) => [keyFromOrdinal(n), value]));
  }
  function mergeStreak(a, b, extra = []) {
    const activity = mergeActivity(a?.activity, b?.activity);
    const recorded = Object.entries(activity).filter(([, value]) => value.done).map(([key]) => ordinal(key));
    const all = [...new Set([...history(a), ...history(b), ...extra, ...recorded])].filter(Number.isFinite).sort((x, y) => x - y);
    const now = ordinal(today()), valid = all.filter(n => n <= now);
    let best = Math.max(0, Number(a?.best) || 0, Number(b?.best) || 0), run = 0, prev = -Infinity;
    for (const n of valid) { run = n === prev + 1 ? run + 1 : 1; best = Math.max(best, run); prev = n; }
    const last = valid.at(-1);
    return { last: last === undefined ? '' : keyFromOrdinal(last), count: last === now || last === now - 1 ? run : 0, best, days: all.map(keyFromOrdinal), activity };
  }

  // Для аккаунта даты защиты выдаёт сервер. Гость хранит защиту на устройстве.
  let freezeOwner = null, freezeServer = null;
  function setFreezeAccount(owner, result) {
    if (owner === freezeOwner && result === undefined) return;
    freezeOwner = owner;
    freezeServer = owner ? result || store.get(`streakFreeze:${owner}`, null) : null;
    if (owner && result) {
      const { notice, ...status } = result;
      store.set(`streakFreeze:${owner}`, status);
    }
  }
  function summarize() {
    const now = ordinal(today());
    const done = history(streak).filter(n => n <= now);
    const saved = freezeOwner ? freezeServer : store.get('guestStreakFreeze', null);
    const from = saved ? ordinal(saved.from) : now - 1;
    const protectedDays = new Set((saved?.protected || []).map(ordinal));
    const usedWeeks = new Set([...protectedDays].map(monday));
    const bridge = (missed) => {
      if (protectedDays.has(missed)) return true;
      if (freezeOwner || missed < from || usedWeeks.has(monday(missed))) return false;
      protectedDays.add(missed);
      usedWeeks.add(monday(missed));
      return true;
    };
    let run = 0, best = streak.best, last = -Infinity, first = null;
    const series = new Map();
    for (const n of done) {
      if (n !== last + 1 && !(n === last + 2 && bridge(last + 1))) { run = 0; first = n; }
      series.set(n, { count: ++run, first });
      best = Math.max(best, run);
      last = n;
    }
    const active = last >= now - 1 || (last === now - 2 && bridge(now - 1));
    if (!freezeOwner && (!saved || protectedDays.size !== saved.protected.length)) {
      store.set('guestStreakFreeze', { ...saved, from: keyFromOrdinal(from), protected: [...protectedDays].map(keyFromOrdinal) });
    }
    const confirmed = ordinal(freezeServer?.today) === now;
    const unsynced = active && last === now && ordinal(freezeServer?.last) !== now;
    return {
      count: confirmed && !unsynced ? freezeServer.count : active ? run : 0,
      best: confirmed ? Math.max(freezeServer.best, best) : best,
      available: freezeOwner && !confirmed ? null : !usedWeeks.has(monday(now)),
      protectedDays, series,
    };
  }
  function showFreezeNotice(result) {
    if (result?.notice) toast('Вчера ты пропустил чтение, но твоя серия сохранена. Продолжим сегодня?', 6000);
  }
  function canShowFreezeNotice() {
    return !document.hidden && store.get('onboarded', false) && $('#onb').hidden && !$('#support-notice')?.open;
  }
  function checkGuestFreezeNotice() {
    if (freezeOwner || !canShowFreezeNotice()) return;
    fresh();
    const summary = summarize(), yesterday = ordinal(today()) - 1;
    if (!summary.count || !summary.protectedDays.has(yesterday) || history(streak).includes(yesterday)) return;
    const state = store.get('guestStreakFreeze', null), date = keyFromOrdinal(yesterday);
    if (!state || state.noticed === date) return;
    store.set('guestStreakFreeze', { ...state, noticed: date });
    showFreezeNotice({ notice: true });
  }
  function openFreeze() {
    const { freezeAvailable } = stats();
    const status = freezeAvailable === null ? 'Статус защиты появится после синхронизации.'
      : freezeAvailable ? 'Защита на этой неделе доступна.' : 'Новая защита будет доступна в понедельник.';
    window.openSheet(`<h2>Защита серии</h2><p class="sheet-text">${status}</p>
      <p class="sheet-text">Один пропущенный день с понедельника по воскресенье сохраняет серию автоматически. Щит отмечает защищённый пропуск в календаре. К длине серии прибавляются только дни, когда дневная цель выполнена.</p>`);
  }

  // настройки читаем при первом обращении: этот файл загружается раньше app.js
  let goal, day, streak, loaded = false;
  function load() {
    if (loaded) return;
    loaded = true;
    goal = store.get('goal', 10);
    day = store.get('day', { d: '', n: 0, done: false });
    streak = store.get('streak', { last: '', count: 0 });
  }

  function updateStreak(completed = false, snapshot = day, target = goal) {
    const n = ordinal(snapshot?.d), key = Number.isFinite(n) ? keyFromOrdinal(n) : '';
    const old = key && streak.activity?.[key];
    let added = null;
    if (key && (snapshot.n > 0 || completed || old)) {
      const next = { n: Math.max(old?.n || 0, Number(snapshot.n) || 0), goal: target ?? old?.goal ?? null, done: !!(old?.done || completed) };
      if (!old || old.n !== next.n || old.goal !== next.goal || old.done !== next.done) {
        added = { activity: { [key]: { ...next, ts: Date.now() } } };
      }
    }
    const next = mergeStreak(streak, added, completed && key ? [n] : []);
    if (JSON.stringify(next) !== JSON.stringify(streak)) { streak = next; store.set('streak', streak); }
  }
  function fresh() {
    load();
    if (day.d !== today()) {
      // У старой сохранённой записи точная цель могла отсутствовать.
      if (day.d) updateStreak(day.done, day, null);
      day = { d: today(), n: 0, done: false };
      store.set('day', day);
    }
    updateStreak(day.done);
  }
  const option = (n) => OPTIONS.find((o) => o.n === n) || OPTIONS[1];
  const plural = (n, a, b, c) => { const m = n % 10, h = n % 100; return m === 1 && h !== 11 ? a : m >= 2 && m <= 4 && (h < 12 || h > 14) ? b : c; };
  const daysWord = (n) => `${n} ${plural(n, 'день', 'дня', 'дней')}`;
  const versesWord = (n) => `${n} ${plural(n, 'стих', 'стиха', 'стихов')}`;

  function ringSVG(n, total, size = 34, stroke = 3) {
    const r = (size - stroke) / 2, c = 2 * Math.PI * r, pct = Math.min(1, n / total);
    return `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" class="ring-svg">
      <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="rgba(255,255,255,.22)" stroke-width="${stroke}"/>
      <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="var(--gold-2)" stroke-width="${stroke}" stroke-linecap="round"
        stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${(c * (1 - pct)).toFixed(2)}" transform="rotate(-90 ${size / 2} ${size / 2})"/></svg>`;
  }

  function renderRing() {
    const el = $('#goal-ring');
    if (!el) return;
    fresh();
    el.classList.toggle('done', day.done);
    el.innerHTML = ringSVG(day.n, goal) + `<span>${day.done ? '✓' : Math.min(day.n, goal)}</span>`;
    el.setAttribute('aria-label', `Цель на сегодня: ${Math.min(day.n, goal)} из ${goal}`);
  }

  // Только память текущего запуска: смена темы и синхронизация не обнуляют список.
  const countedVerses = new Set();
  let countedDate = '';
  function count(verseId) {
    fresh();
    if (countedDate !== today()) { countedDate = today(); countedVerses.clear(); }
    if (!verseId || countedVerses.has(verseId)) return;
    countedVerses.add(verseId);
    day.n += 1;
    if (!day.done && day.n >= goal) {
      day.done = true;
      updateStreak(true);
      celebrate();
    }
    store.set('day', day);
    updateStreak(day.done);
    renderRing();
    if (day.n === goal) refreshWeek();
  }

  function celebrate() {
    const el = $('#goal-ring');
    if (el) { el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop'); }
    const { count } = summarize();
    toast(count > 1 ? `Цель выполнена · серия ${daysWord(count)}` : 'Цель на сегодня выполнена');
  }

  function setGoal(n) { load(); goal = n; store.set('goal', n); fresh(); if (!day.done && day.n >= goal) { day.done = true; updateStreak(true); store.set('day', day); } renderRing(); refreshWeek(); }

  function optionsHTML(sel) {
    return `<div class="goal-opts">${OPTIONS.map((o) => `<button type="button" class="goal-opt${o.n === sel ? ' on' : ''}" data-goal="${o.n}">
      <b>${o.min}</b><span>${versesWord(o.n)} в день</span><small>${o.note}</small></button>`).join('')}</div>`;
  }

  function openSheet() {
    fresh();
    const left = Math.max(0, goal - day.n), { count } = summarize();
    window.openSheet(`
      <h2>Сегодня</h2>
      <div class="goal-big">${ringSVG(day.n, goal, 120, 8)}<div><b>${Math.min(day.n, goal)}</b><span>из ${goal}</span></div></div>
      <p class="sheet-text">${day.done ? 'Цель на сегодня выполнена. Можно остановиться — или читать дальше.' : `Осталось ${versesWord(left)}. Засчитывается стих, на котором вы задержались хотя бы пару секунд.`}</p>
      <p class="goal-streak">${count ? `Серия: <b>${daysWord(count)}</b>` : 'Выполните цель сегодня, чтобы начать серию'}</p>
      <div class="sec-title">Сколько времени в день</div>
      ${optionsHTML(goal)}`, (sheet) => {
      sheet.addEventListener('click', (e) => {
        const b = e.target.closest('[data-goal]');
        if (!b) return;
        setGoal(+b.dataset.goal);
        if (typeof Social !== 'undefined') Social.refreshReadingCard?.();
        closeSheet();
        openSheet();
        if ($('[data-view=more]').classList.contains('on')) renderMore();
      });
    });
  }

  function label() { const { streak } = stats(); return `${versesWord(goal)} в день${streak ? ` · серия ${daysWord(streak)}` : ''}`; }

  function init() {
    const el = $('#goal-ring');
    if (el) el.addEventListener('click', openSheet);
    renderRing();
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { renderRing(); checkGuestFreezeNotice(); } });
  }

  function stats() {
    fresh();
    const { count, best, available } = summarize();
    return { n: day.n, goal, streak: count, best, freezeAvailable: available, done: day.done };
  }
  function calendarActivity() {
    fresh();
    const completed = new Set(history(streak));
    const dates = typeof Daily === 'undefined' ? [] : Daily.completedDays();
    const readings = new Set(dates.map(ordinal));
    return { now: ordinal(today()), completed, readings, ...summarize() };
  }
  function activityDay(n, { now, completed, readings, protectedDays }) {
    const goalDone = n <= now && completed.has(n);
    const readingDone = n <= now && readings.has(n);
    const protectedDay = n < now && !goalDone && protectedDays.has(n);
    const done = goalDone || readingDone;
    const state = n > now ? 'future' : protectedDay ? 'protected' : done ? 'done' : n === now ? 'today' : 'missed';
    return { goalDone, readingDone, done, protectedDay, state };
  }
  function weekActivity() {
    const activity = calendarActivity();
    const start = monday(activity.now);
    return weekdays.map((label, i) => {
      const { done, state } = activityDay(start + i, activity);
      return { label, done, state };
    });
  }
  function dayDetails(key, activity = calendarActivity()) {
    const { now, completed, protectedDays, series } = activity, n = ordinal(key);
    if (!Number.isFinite(n) || n > now) return null;
    const { goalDone, readingDone, protectedDay } = activityDay(n, activity);
    const date = keyFromOrdinal(n);
    const recorded = streak.activity?.[date];
    const run = series.get(n);
    let last = n;
    while (run && last < now && (completed.has(last + 1) || protectedDays.has(last + 1))) last++;
    return { date, ordinal: n, today: n === now, done: goalDone, readingDone, protected: protectedDay,
      n: n === now ? Math.max(day.n || 0, recorded?.n || 0) : recorded?.n ?? null,
      goal: n === now ? goal : recorded?.goal ?? null,
      series: run?.count || 0, first: run?.first ?? null, last: run ? last : null };
  }
  const shortDate = (n) => new Date(n * 864e5).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  function calendarHTML(selected) {
    const activity = calendarActivity();
    const { now } = activity;
    const start = monday(now) - 21;
    const requested = ordinal(selected);
    const details = dayDetails(requested >= start && requested <= now ? keyFromOrdinal(requested) : today(), activity);
    const cells = Array.from({ length: 28 }, (_, i) => {
      const n = start + i, date = new Date(n * 864e5), key = keyFromOrdinal(n);
      const { done, goalDone, readingDone, protectedDay } = activityDay(n, activity);
      const partial = n <= now && !done && !protectedDay && (streak.activity?.[key]?.n > 0 || (n === now && day.n > 0));
      const status = n > now ? 'ещё не наступил' : goalDone ? 'цель выполнена' : readingDone && protectedDay ? 'чтение завершено, серия защищена' : readingDone ? 'чтение завершено' : protectedDay ? 'серия защищена' : partial ? 'есть прогресс' : 'нет отметки';
      const label = date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) + ' — ' + status;
      const inSeries = details.done && n >= details.first && n <= details.last;
      return '<button type="button" class="reading-cell' + (done && !protectedDay ? ' is-read' : '') + (protectedDay ? ' is-protected' : '') + (partial ? ' has-activity' : '') + (n === now ? ' is-today' : '') + (n === details.ordinal ? ' is-selected' : '') + (inSeries ? ' is-series' : '') + (n > now ? ' is-future' : '') + '" data-f="reading-day" data-date="' + key + '" aria-pressed="' + (n === details.ordinal) + '" aria-label="' + label + '" title="' + label + '"' + (n > now ? ' disabled' : '') + '>' + (protectedDay ? shield : date.getUTCDate()) + '</button>';
    }).join('');
    const dateLabel = new Date(details.ordinal * 864e5).toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
    const dateTitle = details.today ? 'Сегодня, ' + shortDate(details.ordinal) : dateLabel.charAt(0).toUpperCase() + dateLabel.slice(1);
    const read = details.done || details.readingDone;
    const status = details.done ? 'Цель выполнена' : details.readingDone ? 'Чтение завершено' : details.protected ? 'Серия защищена' : details.n > 0 ? 'Цель ещё не выполнена' : details.today ? 'Чтение ещё не начато' : 'Нет отметки о выполнении';
    const count = details.protected && details.n == null ? 'Серия защищена' : details.n == null ? 'Количество стихов не записано' : details.goal == null ? versesWord(details.n) + ' прочитано' : details.n + ' / ' + details.goal + ' стихов';
    const seriesLabel = details.series === details.ordinal - details.first + 1 ? ' подряд' : ' чтения';
    const series = details.done ? '<div class="reading-detail-series"><b>' + daysWord(details.series) + seriesLabel + ' на эту дату</b><span>Серия: ' + shortDate(details.first) + (details.last !== details.first ? ' — ' + shortDate(details.last) : '') + '</span></div>' : '';
    return '<div class="reading-calendar" role="group" aria-label="Последние четыре календарные недели"><div class="reading-weekdays">' + weekdays.map(d => '<span>' + d + '</span>').join('') + '</div><div class="reading-grid">' + cells + '</div><div class="reading-legend"><span><i class="legend-done"></i>Чтение или цель выполнены</span><span><i class="legend-partial"></i>Есть прогресс</span><span class="reading-legend-shield">' + shield + 'Серия защищена</span></div><div class="reading-day-detail" aria-live="polite"><div class="reading-detail-heading"><b>' + dateTitle + '</b><span class="' + (read ? 'is-complete' : '') + '">' + (read ? '✓ ' : '') + status + '</span></div><p>' + count + '</p>' + (details.readingDone && details.protected && details.n != null ? '<p>Серия защищена</p>' : '') + series + '</div></div>';
  }
  // после синхронизации данные в хранилище могли смениться — перечитываем
  function refreshWeek() { if (typeof Daily !== 'undefined') Daily.refreshWeek?.(); }
  function reload() { loaded = false; renderRing(); refreshWeek(); }

  return { init, count, setGoal, openSheet, openFreeze, shield, setFreezeAccount, canShowFreezeNotice, checkGuestFreezeNotice, showFreezeNotice, label, stats, reload, calendarHTML, dayDetails, weekActivity, mergeStreak, optionsHTML, OPTIONS, DWELL, get goal() { load(); return goal; }, versesWord };
})();

/* ---------------- предложение подключить уведомления ---------------- */
const PushOnboarding = (() => {
  // Версия знакомства с уведомлениями, а не версия каждого исправления приложения.
  const REVISION = 1;
  const SEEN_KEY = 'pushOnboardingRevision';
  const root = () => $('#onb');
  let busy = false;
  const active = () => root().dataset.pushOnboarding === '1' && !root().hidden;

  function close() {
    if (!active()) return;
    const el = root();
    el.hidden = true; el.innerHTML = '';
    delete el.dataset.pushOnboarding;
    el.removeAttribute('role'); el.removeAttribute('aria-modal'); el.removeAttribute('aria-labelledby');
  }
  function render(error = false) {
    const st = Reminders.onboardingState();
    const action = st.ok ? 'enable' : st.install ? 'install' : 'close';
    const label = st.ok ? 'Включить уведомления' : st.install ? 'Как установить на iPhone' : 'Понятно';
    root().innerHTML = `<div class="onb-bg"><img class="art ok" src="img/art/millet-angelus.jpg" alt=""></div><div class="onb-shade"></div>
      <div class="onb-panel"><div class="onb-body enter">
        <div class="onb-hero onb-notification-icon" aria-hidden="true">${svg('<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/>')}</div>
        <h1 id="push-onboarding-title">Оставайтесь на связи</h1>
        <p>Узнавайте о сообщениях и стихах от друзей. Напомним о чтении, если цель или план ещё не выполнены.</p>
        <div class="onb-notification-preview"><img src="icons/icon-v83-192.png" width="40" height="40" alt=""><div><b>Свиток</b><span>Друг поделился с вами стихом</span></div></div>
        <p class="onb-notification-note">Типы уведомлений можно изменить в настройках.</p>
        <p class="onb-notification-status" data-push-status role="status">${esc(!st.ok ? st.why : error ? st.hint : '')}</p>
        <button class="onb-btn" data-push-onboarding="${action}">${label}</button>
        ${action !== 'close' ? '<button class="onb-skip" data-push-onboarding="close">Не сейчас</button>' : ''}
      </div></div>`;
    root().querySelector('[data-push-onboarding]')?.focus({ preventScroll: true });
  }
  function maybeShow() {
    const st = Reminders.onboardingState();
    const key = st.install ? 'pushInstallOnboardingRevision' : SEEN_KEY;
    if (store.get(key, 0) >= REVISION) return false;
    store.set(key, REVISION);
    if (st.connected) return false;
    const el = root();
    el.hidden = false; el.dataset.pushOnboarding = '1';
    el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-labelledby', 'push-onboarding-title');
    render();
    return true;
  }
  async function onClick(e) {
    if (!active()) return;
    const button = e.target.closest('button[data-push-onboarding]');
    if (!button) return;
    const action = button.dataset.pushOnboarding;
    if (action === 'close') { close(); return; }
    if (action === 'install') { close(); location.href = './#install'; return; }
    if (action !== 'enable' || busy) return;
    busy = true; button.disabled = true; button.textContent = 'Подключаем уведомления…';
    // Системное разрешение запрашивается только после явного нажатия.
    try {
      const connected = await Reminders.activate();
      if (active()) { if (connected) close(); else render(true); }
    } catch { if (active()) render(true); }
    finally { busy = false; }
  }
  function init() {
    root().addEventListener('click', onClick);
    root().addEventListener('keydown', e => { if (e.key === 'Escape' && active()) { e.preventDefault(); close(); } });
  }
  function reconcile() { if (active() && Reminders.onboardingState().connected) close(); }
  return { init, maybeShow, reconcile };
})();

/* ---------------- знакомство при первом запуске ---------------- */
const Onboarding = (() => {
  const ART_BY_STEP = ['rembrandt-head', 'aivazovsky-water', 'millet-angelus', 'plockhorst-shepherd', 'hunt-light'];
  let step = 0;
  let chosenGoal = 10;
  const chosenTopics = new Set();

  const el = () => $('#onb');

  const STEPS = [
    () => `
      <div class="onb-hero"><img src="icons/icon-v83-192.png" alt="" width="84" height="84"></div>
      <h1>Добро пожаловать в «Свиток»</h1>
      <p>Библия в формате ленты: каждый экран — один стих. Давайте за минуту настроим всё под вас.</p>
      <button class="onb-btn" data-next>Начать</button>
      <button class="onb-skip" data-skip>Пропустить</button>`,
    () => `
      <h1>Как это работает</h1>
      <div class="onb-demo">
        <div class="demo-row"><div class="demo-ico demo-swipe"><i></i><i></i></div><div><b>Листайте вверх</b><span>Каждый новый экран — новый стих</span></div></div>
        <div class="demo-row"><div class="demo-ico demo-heart">${I.heartFill}</div><div><b>Дважды коснитесь</b><span>Это «нравится» — лента запомнит, что вам близко</span></div></div>
        <div class="demo-row"><div class="demo-ico">${I.book}</div><div><b>«Глава»</b><span>Откроет стих в контексте — всю главу целиком</span></div></div>
        <div class="demo-row"><div class="demo-ico">${I.share}</div><div><b>«Поделиться»</b><span>Картинка для сторис или стих другу в «Свитке»</span></div></div>
      </div>
      <button class="onb-btn" data-next>Понятно</button>`,
    () => `
      <h1>Сколько времени в день?</h1>
      <p>Поставим небольшую цель. Её всегда можно поменять.</p>
      ${Goal.optionsHTML(chosenGoal)}
      <button class="onb-btn" data-next>Дальше</button>`,
    () => `
      <h1>Что вам сейчас ближе?</h1>
      <p>Выберите несколько тем — лента будет чаще показывать именно их.</p>
      <div class="onb-topics">${TOPICS.slice(1).map(([k, n]) => `<button type="button" class="onb-topic${chosenTopics.has(k) ? ' on' : ''}" data-topic-pick="${k}">${n}</button>`).join('')}</div>
      <button class="onb-btn" data-next>${chosenTopics.size ? 'Дальше' : 'Пропустить'}</button>`,
    () => `
      <div class="onb-hero onb-check">✓</div>
      <h1>Всё готово</h1>
      <p>Ваша цель — <b>${Goal.versesWord(chosenGoal)} в день</b>. Прогресс виден в профиле и в кружке вверху ленты. Ежедневное чтение доступно на вкладке «Сегодня».</p>
      <button class="onb-btn" data-finish>Начать чтение</button>`,
  ];

  function render() {
    const root = el();
    root.innerHTML = `
      <div class="onb-bg"><img class="art ok" src="img/art/${ART_BY_STEP[step]}.jpg" alt=""></div>
      <div class="onb-shade"></div>
      <div class="onb-panel">
        <div class="onb-dots">${STEPS.map((_, i) => `<i class="${i === step ? 'on' : i < step ? 'past' : ''}"></i>`).join('')}</div>
        <div class="onb-body" key="${step}">${STEPS[step]()}</div>
        ${step > 0 && step < STEPS.length - 1 ? '<button class="onb-back" data-back aria-label="Назад">←</button>' : ''}
      </div>`;
    root.querySelector('.onb-body').classList.add('enter');
  }

  function finish(skipped) {
    store.set('onboarded', true);
    store.set('dwDate', DailyWord.key()); // слово дня сегодня уже не показываем поверх ленты
    if (!skipped) {
      Goal.setGoal(chosenGoal);
      if (chosenTopics.size) {
        chosenTopics.forEach((t) => { S.weights[t] = Math.max(S.weights[t] ?? 1, 4); });
        persist.weights();
        if (typeof resetFeed === 'function') resetFeed();
      }
    }
    const root = el();
    root.classList.add('leave');
    setTimeout(() => { root.hidden = true; root.classList.remove('leave'); root.innerHTML = ''; PushOnboarding.maybeShow(); }, 350);
  }

  function onClick(e) {
    const t = e.target;
    let m;
    if (t.closest('[data-next]')) { step = Math.min(step + 1, STEPS.length - 1); render(); }
    else if (t.closest('[data-back]')) { step = Math.max(0, step - 1); render(); }
    else if (t.closest('[data-skip]')) finish(true);
    else if (t.closest('[data-finish]')) finish(false);
    else if ((m = t.closest('[data-goal]'))) {
      chosenGoal = +m.dataset.goal;
      $$('[data-goal]', el()).forEach((b) => b.classList.toggle('on', b === m));
    } else if ((m = t.closest('[data-topic-pick]'))) {
      const k = m.dataset.topicPick;
      if (chosenTopics.has(k)) chosenTopics.delete(k); else chosenTopics.add(k);
      m.classList.toggle('on', chosenTopics.has(k));
      const btn = $('[data-next]', el());
      if (btn) btn.textContent = chosenTopics.size ? 'Дальше' : 'Пропустить';
    }
  }

  function start(force) {
    if (!force && store.get('onboarded', false)) return;
    step = 0;
    chosenGoal = Goal.goal;
    chosenTopics.clear();
    const root = el();
    root.hidden = false;
    render();
  }

  function init() {
    el().addEventListener('click', onClick);
    PushOnboarding.init();
    if (store.get('onboarded', false)) PushOnboarding.maybeShow();
    else start(false);
  }

  return { init, start };
})();

/* ---------------- слово дня: заставка при первом открытии за день ---------------- */
const DailyWord = (() => {
  const key = () => { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
  const el = () => $('#dw');

  function render() {
    const v = verseOfDay();
    const art = dailyArt();
    const n = v.x.length;
    const size = n < 75 ? 'xl' : n < 135 ? 'l' : n < 215 ? 'm' : 's';
    const date = new Date().toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' });
    const saved = isSaved(v.id);
    const activity = Goal.stats();
    el().innerHTML = `
      <div class="dw-bg">${art ? `<img class="art ok" src="${art.src}" alt="">` : ''}</div>
      <div class="dw-shade"></div>
      <div class="dw-body">
        <div class="dw-top"><div><span class="dw-kicker">Слово дня</span><span class="dw-date">${esc(date.charAt(0).toUpperCase() + date.slice(1))}</span></div><div class="dw-streak" aria-label="Серия чтения: ${activity.streak}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3c1 4 5 5.5 5 10a5 5 0 1 1-10 0c0-2.5 1-4 3-6 0 3 2 4 2 4 1-3 0-5 0-8z"/></svg><b>${activity.streak}</b><span>${activity.streak === 1 ? 'день' : activity.streak % 10 >= 2 && activity.streak % 10 <= 4 && !(activity.streak % 100 >= 12 && activity.streak % 100 <= 14) ? 'дня' : activity.streak % 10 === 1 && activity.streak % 100 !== 11 ? 'день' : 'дней'} в серии</span></div></div>
        <div class="dw-center size-${size}">
          <p class="dw-verse">${esc(v.x)}</p>
          <div class="dw-ref">${esc(v.r)}</div>
        </div>
        <div class="dw-bottom">
          ${art ? `<div class="dw-credit">${esc(artCredit(art))}</div>` : ''}
          <div class="dw-actions">
            <button data-dw="save" class="${saved ? 'on' : ''}">${I.bookmark}<span>${saved ? 'Сохранено' : 'Сохранить'}</span></button>
            <button data-dw="share">${I.share}<span>Поделиться</span></button>
            <button data-dw="read">${I.book}<span>Глава</span></button>
          </div>
          <p class="dw-goal-note">${activity.done ? 'Дневная цель выполнена' : `Сегодня: ${Math.min(activity.n, activity.goal)} из ${activity.goal} стихов`}</p><button class="onb-btn" data-dw="close">Начать день</button>
        </div>
      </div>`;
  }

  function close() {
    const root = el();
    root.classList.add('leave');
    setTimeout(() => { root.hidden = true; root.classList.remove('leave'); root.innerHTML = ''; }, 350);
  }

  function onClick(e) {
    const b = e.target.closest('[data-dw]');
    if (!b) return;
    const v = verseOfDay();
    const act = b.dataset.dw;
    if (act === 'close') close();
    else if (act === 'save') {
      const on = toggleSave(v);
      b.classList.toggle('on', on);
      $('span', b).textContent = on ? 'Сохранено' : 'Сохранить';
    } else if (act === 'share') openShare({ ...v, art: dailyArt() });
    else if (act === 'read') { close(); openTab('bible'); openChapter(v.b, v.c, v.v); }
  }

  function show() {
    el().hidden = false;
    render();
  }

  function maybeShow() {
    el().addEventListener('click', onClick);
    if (!store.get('onboarded', false) || !$('#onb').hidden) return; // знакомство важнее заставки дня
    if (store.get('dwDate', '') === key()) return;        // уже показывали сегодня
    store.set('dwDate', key());
    show();
  }

  return { maybeShow, show, key };
})();
