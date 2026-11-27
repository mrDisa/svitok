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

  const today = () => { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
  const yesterday = () => { const d = new Date(Date.now() - 864e5); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };

  // настройки читаем при первом обращении: этот файл загружается раньше app.js
  let goal, day, streak, loaded = false;
  function load() {
    if (loaded) return;
    loaded = true;
    goal = store.get('goal', 10);
    day = store.get('day', { d: '', n: 0, done: false });
    streak = store.get('streak', { last: '', count: 0 });
  }

  function fresh() {
    load();
    if (day.d !== today()) { day = { d: today(), n: 0, done: false }; store.set('day', day); }
    // серия прерывается, если вчера цель не выполнена
    if (streak.last && streak.last !== today() && streak.last !== yesterday() && streak.count) {
      streak = { last: streak.last, count: 0 }; store.set('streak', streak);
    }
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
  function count(verseId) {
    if (!verseId || countedVerses.has(verseId)) return;
    fresh();
    countedVerses.add(verseId);
    day.n += 1;
    if (!day.done && day.n >= goal) {
      day.done = true;
      if (streak.last !== today()) {
        streak = { last: today(), count: streak.last === yesterday() ? streak.count + 1 : 1 };
        store.set('streak', streak);
      }
      celebrate();
    }
    store.set('day', day);
    renderRing();
  }

  function celebrate() {
    const el = $('#goal-ring');
    if (el) { el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop'); }
    toast(streak.count > 1 ? `Цель выполнена · серия ${daysWord(streak.count)}` : 'Цель на сегодня выполнена');
  }

  function setGoal(n) { load(); goal = n; store.set('goal', n); fresh(); if (!day.done && day.n >= goal) { day.done = true; store.set('day', day); } renderRing(); }

  function optionsHTML(sel) {
    return `<div class="goal-opts">${OPTIONS.map((o) => `<button type="button" class="goal-opt${o.n === sel ? ' on' : ''}" data-goal="${o.n}">
      <b>${o.min}</b><span>${versesWord(o.n)} в день</span><small>${o.note}</small></button>`).join('')}</div>`;
  }

  function openSheet() {
    fresh();
    const left = Math.max(0, goal - day.n);
    window.openSheet(`
      <h2>Сегодня</h2>
      <div class="goal-big">${ringSVG(day.n, goal, 120, 8)}<div><b>${Math.min(day.n, goal)}</b><span>из ${goal}</span></div></div>
      <p class="sheet-text">${day.done ? 'Цель на сегодня выполнена. Можно остановиться — или читать дальше.' : `Осталось ${versesWord(left)}. Засчитывается стих, на котором вы задержались хотя бы пару секунд.`}</p>
      <p class="goal-streak">${streak.count ? `Серия: <b>${daysWord(streak.count)}</b> подряд` : 'Выполните цель сегодня, чтобы начать серию'}</p>
      <div class="sec-title">Сколько времени в день</div>
      ${optionsHTML(goal)}`, (sheet) => {
      sheet.addEventListener('click', (e) => {
        const b = e.target.closest('[data-goal]');
        if (!b) return;
        setGoal(+b.dataset.goal);
        closeSheet();
        openSheet();
        if ($('[data-view=more]').classList.contains('on')) renderMore();
      });
    });
  }

  function label() { fresh(); return `${versesWord(goal)} в день${streak.count ? ` · серия ${daysWord(streak.count)}` : ''}`; }

  function init() {
    const el = $('#goal-ring');
    if (el) el.addEventListener('click', openSheet);
    renderRing();
    document.addEventListener('visibilitychange', () => { if (!document.hidden) renderRing(); });
  }

  function stats() { fresh(); return { n: day.n, goal, streak: streak.count, done: day.done }; }
  // после синхронизации данные в хранилище могли смениться — перечитываем
  function reload() { loaded = false; renderRing(); }

  return { init, count, setGoal, openSheet, label, stats, reload, optionsHTML, OPTIONS, DWELL, get goal() { load(); return goal; }, versesWord };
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
      <p>Ваша цель — <b>${Goal.versesWord(chosenGoal)} в день</b>. Прогресс виден в кружке слева вверху ленты: нажмите на него, чтобы посмотреть серию дней.</p>
      <button class="onb-btn" data-finish>Открыть ленту</button>`,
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
    el().innerHTML = `
      <div class="dw-bg">${art ? `<img class="art ok" src="${art.src}" alt="">` : ''}</div>
      <div class="dw-shade"></div>
      <div class="dw-body">
        <div class="dw-top"><span class="dw-kicker">Слово дня</span><span class="dw-date">${esc(date.charAt(0).toUpperCase() + date.slice(1))}</span></div>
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
          <button class="onb-btn" data-dw="close">Начать день</button>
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
