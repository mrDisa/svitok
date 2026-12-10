'use strict';

/* Личные ежедневные чтения. Отдельное пространство гостя и каждого аккаунта.
   Поля объединяются по времени изменения; пустой текст также является изменением. */
const DevotionState = (() => {
  const fields = ['stage', 'thought', 'intention', 'evening', 'completed', 'counted', 'deleted'];
  function validDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T12:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }
  function normalize(value) {
    const result = {};
    if (!value || typeof value !== 'object') return result;
    for (const [date, row] of Object.entries(value)) {
      if (!validDate(date) || !row || !/^[a-z-]+$/.test(row.lesson || '')) continue;
      const entry = { lesson: row.lesson, started: Number(row.started) || 0 };
      for (const key of fields) {
        const field = row[key];
        if (!field || !Number.isFinite(field.at) || field.at < 0) continue;
        let v = field.value;
        if (['thought', 'intention', 'evening'].includes(key)) v = String(v ?? '').slice(0, 600);
        else if (key === 'stage') v = ['read', 'think', 'act', 'done'].includes(v) ? v : 'read';
        else v = v === true;
        entry[key] = { value: v, at: field.at };
        if (key === 'completed' && v && validDate(field.on)) entry[key].on = field.on;
      }
      result[date] = entry;
    }
    return result;
  }
  function merge(local, remote) {
    const result = normalize(remote);
    for (const [date, row] of Object.entries(normalize(local))) {
      const other = result[date];
      if (!other) { result[date] = row; continue; }
      // На разных версиях подборки сохраняем целиком начатое раньше чтение.
      if (row.lesson !== other.lesson) { if (row.started < other.started) result[date] = row; continue; }
      const entry = { ...other, started: Math.min(row.started, other.started) };
      for (const key of fields) {
        if (!row[key]) continue;
        const prev = entry[key];
        if (!prev || row[key].at > prev.at || (row[key].at === prev.at && JSON.stringify(row[key]) > JSON.stringify(prev))) entry[key] = row[key];
      }
      result[date] = entry;
    }
    return result;
  }
  return { normalize, merge };
})();

const ReturnVisit = (() => {
  const key = 'appVisit';
  let visibleOn = null;
  function previousDay(saved) {
    if (Number.isInteger(saved?.day)) return saved.day;
    // Предыдущая версия записывала запуски до первого показа окна поддержки.
    if (store.get('supportNoticeSeen', false)) return NaN;
    const days = store.get('supportUsage', {})?.days;
    const last = Array.isArray(days) ? days.at(-1) : null;
    return typeof last === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(last) ? Date.parse(last) / 864e5 : NaN;
  }
  function record() {
    if (document.hidden) return;
    const now = dayIndex();
    const saved = store.get(key, null);
    if (saved?.day === now) return;
    const previous = previousDay(saved);
    // Между двумя посещениями должны целиком пройти два календарных дня.
    const pending = Number.isInteger(previous) && now - previous >= 3;
    store.set(key, { day: now, pending });
    visibleOn = null;
  }
  function hasOffer() {
    const now = dayIndex(), saved = store.get(key, null);
    return visibleOn === now || (saved?.day === now && saved.pending === true);
  }
  function dismiss() {
    visibleOn = null;
    const saved = store.get(key, null);
    if (saved?.pending && saved.day === dayIndex()) store.set(key, { ...saved, pending: false });
  }
  function present(readToday) {
    if (!hasOffer()) return false;
    if (readToday) { dismiss(); return false; }
    if (document.hidden || !store.get('onboarded', false)) return false;
    const now = dayIndex();
    if (visibleOn === now) return true;
    // Сохраняем показ перед отрисовкой, чтобы обновление страницы его не повторило.
    if (!store.set(key, { day: now, pending: false })) return false;
    visibleOn = now;
    return true;
  }
  return { record, hasOffer, present, dismiss };
})();

const Daily = (() => {
  let lessons = [], failed = false, loading = null, activeDate = null, screenScope = null;
  let chapterReturn = null, syncMessage = '', savedOK = true;
  const memory = new Map();
  const root = () => $('#today');
  const dateKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const today = () => dateKey(new Date());
  const scope = () => `devotion:${Social.me?.id || 'guest'}`;
  const collect = () => DevotionState.normalize(memory.get(scope()) || store.get(scope(), {}));
  const val = (row, key, fallback = '') => row?.[key]?.value ?? fallback;
  const visible = row => row && !val(row, 'deleted', false);
  function completedDays() {
    const days = [];
    for (const { completed } of Object.values(collect())) {
      if (!completed?.value) continue;
      const timestamp = new Date(completed.at);
      if (completed.on) days.push(completed.on);
      else if (Number.isFinite(timestamp.getTime())) days.push(dateKey(timestamp));
    }
    return days;
  }
  const dateLabel = date => new Date(`${date}T12:00:00`).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
  const lessonFor = date => lessons[Math.abs(Math.floor(Date.UTC(...date.split('-').map((n, i) => Number(n) - (i === 1 ? 1 : 0))) / 86400000)) % lessons.length];
  const getLesson = row => lessons.find(x => x.id === row?.lesson);
  const button = (action, text, cls = 'daily-primary') => `<button class="${cls}" data-daily="${action}" type="button">${text}</button>`;
  const privacy = () => Social.me ? 'Личная запись. Видна только вам в вашем аккаунте.' : 'Личная запись на этом устройстве. Без входа она не переносится в аккаунт.';

  function write(records) {
    memory.set(scope(), records);
    savedOK = store.set(scope(), records) !== false;
    return savedOK;
  }
  function change(key, value) {
    if (screenScope !== scope()) { activeDate = null; render(); return false; }
    const records = collect(), row = records[activeDate];
    if (!row) return false;
    const at = Math.max(Date.now(), (row[key]?.at || 0) + 1);
    row[key] = { value, at };
    if (key === 'completed' && value) row[key].on = today();
    write(records);
    status();
    return savedOK;
  }
  function status() {
    const el = $('#daily-save-status');
    if (el) el.textContent = !savedOK ? 'Не удалось сохранить на устройстве. Скопируйте текст перед закрытием.' : Social.me ? `Сохранено на устройстве. ${syncMessage || 'Синхронизация ожидается.'}` : 'Сохранено на этом устройстве';
  }
  function synced(message) { syncMessage = message; status(); }
  function apply(value) {
    const records = DevotionState.merge(collect(), value);
    write(records);
    // Не заменяем textarea под руками: соседние поля уже сохранены, новые видны при переходе.
    if ($('#app')?.dataset.tab === 'today' && !root()?.contains(document.activeElement)) render();
    else refreshWeek();
  }
  function identityChanged() {
    if (screenScope === scope()) return;
    chapterReturn = null; activeDate = null; syncMessage = '';
    if ($('#app')?.dataset.tab === 'today') render();
  }
  async function load() {
    if (loading) return loading;
    failed = false;
    loading = loadJSON('data/daily-readings.json').then(data => {
      if (!Array.isArray(data) || !data.length) throw new Error('Пустая подборка');
      lessons = data;
    }).catch(() => { failed = true; }).finally(() => { loading = null; });
    await loading;
  }
  function focusedRender() {
    render(); root().scrollTop = 0;
    const heading = $('h1', root()); heading?.focus({ preventScroll: true });
  }
  function start(date) {
    const records = collect();
    if (!visible(records[date])) {
      const lesson = lessonFor(date), at = Date.now();
      records[date] = { lesson: lesson.id, started: at, stage: { value: 'read', at }, deleted: { value: false, at: Math.max(at, (records[date]?.deleted?.at || 0) + 1) } };
      write(records);
    }
    activeDate = date;
    focusedRender();
  }
  function home() {
    activeDate = null; chapterReturn = null; focusedRender();
  }
  function hero(lesson, row, date) {
    const art = ART_BY_ID.get(lesson.art);
    const done = val(row, 'completed', false);
    const label = done ? 'Вернуться к чтению' : row ? 'Продолжить чтение' : 'Начать чтение';
    return `<article class="daily-hero">
      <header class="daily-post-head"><span class="daily-post-symbol">${I.book}</span><div><b>Время со Словом</b><span>${esc(lesson.ref)}</span></div><span class="daily-duration">${clockIcon()} 5 мин</span></header>
      <div class="daily-cover">${art ? `<img class="daily-hero-art" src="${esc(art.src)}" alt="${esc(art.title)}" decoding="async">` : ''}
        ${art ? `<small class="daily-credit">${esc(artCredit(art))}</small>` : ''}
      </div>
      <div class="daily-hero-content"><h2>${esc(lesson.title)}</h2>
        <p class="daily-hero-desc">${done ? (val(row,'thought') || val(row,'intention') ? 'Чтение завершено. Ваши записи сохранены.' : 'Отрывок прочитан. К нему можно вернуться в любое время.') : 'Прочитайте отрывок, сохраните мысль и выберите шаг на день.'}</p>
        <button class="daily-primary" data-daily-start="${date}">${label}</button>
      </div></article>`;
  }
  function clockIcon() { return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/></svg>'; }
  function tickIcon() { return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 12 4 4 8-8"/></svg>'; }
  function sunIcon() { return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 17h18M5 21h14M7 17a5 5 0 1 1 10 0M12 2v3M3 7l2 2m14-2-2 2M1 13h3m16 0h3"/></svg>'; }
  function weekContent() {
    const days = Goal.weekActivity();
    const total = days.filter(day => day.done).length;
    const labels = { done: 'чтение выполнено', protected: 'серия защищена', today: 'сегодня, чтение не завершено', missed: 'чтение не завершено', future: 'ещё не наступил' };
    const describeDay = day => `${day.label}: ${day.state === 'protected' && day.done ? 'чтение выполнено, серия защищена' : labels[day.state]}`;
    const description = `Открыть календарь. Эта неделя, ${total} из 7 дней. ${days.map(describeDay).join('. ')}`;
    const html = `<span class="daily-week-days" aria-hidden="true">${days.map(day => `<span class="daily-week-day is-${day.state}" title="${describeDay(day)}"><span>${day.label}</span><span class="daily-week-dot">${day.state === 'done' ? tickIcon() : day.state === 'protected' ? Goal.shield : ''}</span></span>`).join('')}</span>
      <span class="daily-week-total" aria-hidden="true">${total} из 7 дней ${I.next}</span>`;
    return { description, html };
  }
  function refreshWeek() {
    const welcome = root()?.querySelector('.daily-return');
    if (welcome && (!ReturnVisit.hasOffer() || completedDays().includes(today()) || Goal.stats().done)) {
      ReturnVisit.dismiss();
      welcome.remove();
    }
    const indicator = root()?.querySelector('.daily-week');
    if (!indicator) return;
    const { description, html } = weekContent();
    if (indicator.getAttribute('aria-label') === description) return;
    indicator.setAttribute('aria-label', description);
    indicator.innerHTML = html;
  }
  function refreshWeekAtMidnight() {
    const midnight = new Date();
    midnight.setHours(24, 0, 0, 0);
    setTimeout(() => {
      ReturnVisit.record();
      refreshWeek();
      root()?.querySelector('.daily-return')?.remove();
      refreshWeekAtMidnight();
    }, midnight.getTime() - Date.now());
  }
  function welcomeHTML(date) {
    if (!ReturnVisit.hasOffer() || !ReturnVisit.present(completedDays().includes(date) || Goal.stats().done)) return '';
    return `<aside class="daily-return" aria-label="С возвращением">
      <p>С возвращением! Сегодня — прекрасный день, чтобы открыть Писание.</p>
      <button type="button" class="daily-return-close" data-daily="dismiss-return" aria-label="Закрыть приветствие">${I.close}</button>
      <button type="button" class="daily-return-read" data-daily="read-verse">Читать стих дня ${I.next}</button>
    </aside>`;
  }
  function overview() {
    const records = collect(), date = today();
    const unfinished = Object.keys(records).sort().reverse().find(d => d < date && visible(records[d]) && !val(records[d], 'completed', false) && getLesson(records[d]));
    const currentDate = visible(records[date]) ? date : unfinished || date;
    const row = visible(records[currentDate]) ? records[currentDate] : null;
    const lesson = getLesson(row) || lessonFor(currentDate);
    const recent = Object.keys(records).filter(d => visible(records[d]) && getLesson(records[d])).sort().reverse().slice(0, 7);
    const thought = val(row, 'intention') || val(row, 'thought');
    const week = weekContent();
    root().innerHTML = `<div class="daily-layout"><header class="daily-heading"><div class="daily-heading-top"><h1 class="daily-wordmark" tabindex="-1">Свиток</h1><p>${esc(new Date().toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' }))}</p></div></header>
      ${welcomeHTML(date)}
      ${currentDate !== date ? `<p class="daily-resume">Продолжите начатое чтение от ${dateLabel(currentDate)}.</p>` : ''}
      ${hero(lesson, row, currentDate)}
      ${val(row, 'completed', false) && thought ? `<aside class="daily-takeaway"><span class="daily-takeaway-icon">${I.heart}</span><div><span>С собой на сегодня</span><p>${esc(thought)}</p></div></aside>` : ''}
      <button type="button" class="daily-week" data-daily="calendar" aria-label="${esc(week.description)}">${week.html}</button>
      <div class="daily-section-head"><h2>Читать дальше</h2></div>
      <div class="daily-shortcuts"><button data-daily="bible"><span class="daily-shortcut-icon">${I.book}</span><span><b>Библия</b><small>Откройте нужную главу</small></span>${I.next}</button><button data-daily="feed"><span class="daily-shortcut-icon">${I.image}</span><span><b>Лента стихов</b><small>Слово и живопись</small></span>${I.next}</button></div>
      ${recent.length ? `<section class="daily-recent"><div class="daily-section-head"><h2>Недавние чтения</h2></div>${recent.map(d => `<button data-daily-start="${d}"><span class="daily-history-icon" aria-hidden="true">${val(records[d], 'completed', false) ? tickIcon() : I.book}</span><span><b>${esc(getLesson(records[d]).title)}</b><small>${dateLabel(d)} · ${val(records[d], 'completed', false) ? 'Чтение завершено' : 'Можно продолжить'}${val(records[d], 'thought') || val(records[d], 'evening') ? ' · Есть запись' : ''}</small></span>${I.next}</button>`).join('')}</section>` : ''}
      <p class="daily-footer">Семь чтений, к которым можно возвращаться.<br>Цитаты — Синодальный перевод. Пояснения — авторские заметки Свитка.</p></div>`;
  }
  function progress(stage) {
    const steps = [['read','Чтение',I.book],['think','Мысль',I.text],['act','Поступок',I.heart]];
    const index = stage === 'done' ? 3 : steps.findIndex(x=>x[0]===stage);
    return `<nav class="daily-progress" aria-label="Этапы чтения">${steps.map(([key,label,icon],i) => `<button class="${i < index ? 'is-complete' : ''}" data-daily-stage="${key}" ${stage === key ? 'aria-current="step"' : ''}><span>${i < index ? tickIcon() : icon}</span>${label}</button>`).join('')}</nav>`;
  }
  function textarea(key, title, hint, row, placeholder) {
    return `<label class="daily-field" for="daily-${key}"><b>${title}</b><span id="daily-${key}-hint">${hint}</span></label><textarea id="daily-${key}" data-daily-field="${key}" rows="5" maxlength="600" placeholder="${esc(placeholder)}" aria-describedby="daily-${key}-hint daily-private">${esc(val(row, key))}</textarea>`;
  }
  function session(row) {
    const lesson = getLesson(row);
    if (!lesson) { root().innerHTML = `<div class="daily-layout"><h1 tabindex="-1">Чтение недоступно</h1><p>Ваши записи сохранены. Откройте главную или попробуйте обновить приложение.</p>${button('home','На сегодня')}</div>`; return; }
    const stage = val(row, 'completed', false) && val(row, 'stage') === 'done' ? 'done' : val(row, 'stage', 'read');
    let body;
    if (stage === 'read') body = `<p class="daily-eyebrow">Побыть со Словом</p><h1 tabindex="-1">${esc(lesson.title)}</h1>
      <details class="daily-context"><summary>${I.book}<span>Контекст отрывка<small>Авторская заметка Свитка</small></span>${I.next}</summary><p>${esc(lesson.context)}</p></details>
      <div class="daily-scripture-head"><h2>${esc(lesson.ref)}</h2><span>Синодальный перевод</span></div>
      <div class="daily-scripture">${lesson.verses.map((text, i) => `<p><sup>${lesson.v1+i}</sup>${esc(text)}</p>`).join('')}</div>
      ${button('chapter','Открыть полную главу','daily-outline')}
      <div class="daily-next daily-reading-next">${button('think','Перейти к размышлению')}</div>`;
    else if (stage === 'think') body = `<p class="daily-eyebrow">Услышать важное</p><h1 tabindex="-1">Что откликнулось?</h1><div class="daily-question">${esc(lesson.question)}</div>
      ${textarea('thought','Моя мысль','Запись необязательна. Можно просто побыть с этим вопросом.',row,'Что я хочу взять из этого чтения?')}
      <p class="daily-privacy" id="daily-private">${privacy()}</p><p class="daily-status" id="daily-save-status" role="status"></p>
      <div class="daily-next">${button('act','Выбрать шаг на день')}<p>Можно продолжить без записи</p></div>`;
    else if (stage === 'act') body = `<p class="daily-eyebrow">Из чтения — в жизнь</p><h1 tabindex="-1">Один добрый шаг</h1><p class="daily-intro">Не нужно менять всё сразу. Выберите то, что вам по силам сегодня.</p>
      <button type="button" class="daily-suggestion" data-daily="suggestion" aria-pressed="${val(row,'intention') === lesson.action}"><span class="daily-suggestion-label">${I.heart} Небольшой шаг на сегодня</span><span class="daily-suggestion-body">${esc(lesson.action)}</span><span class="daily-suggestion-select">${tickIcon()} <span>${val(row,'intention') === lesson.action ? 'Этот шаг выбран' : 'Выбрать этот шаг'}</span></span></button>
      ${textarea('intention','Мой шаг на сегодня','Можно взять предложенный шаг, написать свой или пропустить.',row,'Как я хочу поступить сегодня?')}
      <p class="daily-privacy" id="daily-private">${privacy()}</p><p class="daily-status" id="daily-save-status" role="status"></p>
      <div class="daily-next">${button('finish','Завершить чтение')}<p>Запись и выполнение шага не обязательны.</p></div>`;
    else body = `<div class="daily-complete-mark" aria-hidden="true">${sunIcon()}</div><p class="daily-eyebrow">Время со Словом</p><h1 tabindex="-1">Пусть Слово<br>остаётся с вами</h1><p class="daily-intro">Чтение завершено. К мысли и выбранному шагу можно вернуться в любое время.</p>
      ${val(row,'thought') ? `<section class="daily-saved-note"><h2>Моя мысль</h2><p>${esc(val(row,'thought'))}</p></section>` : ''}
      ${val(row,'intention') ? `<section class="daily-saved-note"><h2>Мой шаг</h2><p>${esc(val(row,'intention'))}</p></section>` : ''}
      <section class="daily-evening"><p class="daily-eyebrow">Когда будет тихая минута</p>${textarea('evening','Как прошёл день?','Что вы заметили? Что получилось, а что оказалось трудным? Можно вернуться вечером.',row,'Моя вечерняя мысль…')}</section>
      <p class="daily-privacy" id="daily-private">${privacy()}</p><p class="daily-status" id="daily-save-status" role="status"></p>
      <div class="daily-next">${button('home','На сегодня')}${button('read','Перечитать отрывок','daily-text-button')}</div>`;
    root().innerHTML = `<div class="daily-session"><header class="daily-session-top"><button class="daily-home-button" data-daily="home" aria-label="К экрану Сегодня">${I.back}<span>Сегодня</span></button><span>${esc(lesson.ref)}</span><details class="daily-menu"><summary aria-label="Действия с записью"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></svg></summary><button type="button" data-daily="delete">Удалить запись чтения</button></details></header>
      ${progress(stage)}<article class="daily-session-body">${body}</article></div>`;
    if ($('#daily-save-status')) status();
  }
  function render() {
    if (!root()) return;
    screenScope = scope();
    if (!lessons.length) {
      root().innerHTML = `<div class="daily-layout daily-loading"><h1 tabindex="-1">Моё время со Словом</h1><p role="status">${failed ? 'Не удалось загрузить чтения. Проверьте соединение и попробуйте ещё раз.' : 'Готовим чтение…'}</p>${failed ? button('retry','Попробовать снова') + button('bible','Открыть Библию','daily-outline') : ''}</div>`;
      if (!failed) load().then(() => { if ($('#app').dataset.tab === 'today') render(); });
      return;
    }
    const row = collect()[activeDate];
    if (activeDate && visible(row)) session(row); else { activeDate = null; overview(); }
  }
  function fromChapter(b, c) { return chapterReturn?.b === b && chapterReturn?.c === c; }
  function chapterButton(b, c) {
    return fromChapter(b, c) ? '<button class="daily-chapter-return" data-daily="return">Вернуться к размышлению</button>' : '';
  }
  function finish() {
    const records = collect(), row = records[activeDate];
    if (!row) return;
    const lesson = getLesson(row), counted = val(row, 'counted', false);
    if (!val(row, 'completed', false) && !change('completed', true)) return;
    ReturnVisit.dismiss();
    change('stage', 'done');
    // Не начисляем стихи повторно при повторном завершении и после перезапуска.
    if (!counted && change('counted', true)) lesson.verses.forEach((_, i) => Goal.count(`${lesson.b+1}.${lesson.c}.${lesson.v1+i}`));
    focusedRender();
  }
  async function onClick(e) {
    const target = e.target.closest('[data-daily],[data-daily-start],[data-daily-stage]');
    if (!target || (!root()?.contains(target) && target.dataset.daily !== 'return')) return;
    if (screenScope !== scope()) { identityChanged(); return; }
    if (target.dataset.dailyStart) { start(target.dataset.dailyStart); return; }
    const action = target.dataset.daily || target.dataset.dailyStage;
    if (action === 'home') { home(); return; }
    if (action === 'retry') { failed = false; render(); return; }
    if (['bible','feed'].includes(action)) { openTab(action); return; }
    if (action === 'calendar') { Social.openReadingCalendar(); return; }
    if (action === 'read-verse') { openVerseOfDay(); return; }
    if (action === 'dismiss-return') {
      ReturnVisit.dismiss();
      target.closest('.daily-return').remove();
      $('.daily-hero .daily-primary', root())?.focus({ preventScroll: true });
      return;
    }
    if (action === 'return') { openTab('today'); return; }
    if (['read','think','act'].includes(action)) { if (change('stage', action)) focusedRender(); return; }
    if (action === 'suggestion') { const lesson = getLesson(collect()[activeDate]); if (change('intention', lesson.action)) { $('#daily-intention').value = lesson.action; const choice = $('.daily-suggestion'); choice?.setAttribute('aria-pressed','true'); const label = $('.daily-suggestion-select span'); if (label) label.textContent = 'Этот шаг выбран'; } return; }
    if (action === 'finish') { finish(); return; }
    if (action === 'chapter') {
      const lesson = getLesson(collect()[activeDate]);
      chapterReturn = { b: lesson.b, c: lesson.c };
      change('stage', 'think');
      openTab('bible'); openChapter(lesson.b, lesson.c, [lesson.v1, lesson.v2]); return;
    }
    if (action === 'delete') {
      openSheet(`<h2>Удалить запись чтения?</h2><p>Личная мысль, шаг и вечерняя запись за ${dateLabel(activeDate)} будут удалены. Сам отрывок останется доступен.</p><div class="daily-next">${button('confirm-delete','Удалить запись','daily-danger')}${button('cancel-delete','Отмена','daily-outline')}</div>`);
      const sheet = $('#sheet');
      sheet.addEventListener('click', event => {
        const a = event.target.closest('[data-daily]')?.dataset.daily;
        if (a === 'cancel-delete') closeSheet();
        if (a === 'confirm-delete' && screenScope === scope()) {
          const records = collect(), row = records[activeDate], at = Math.max(Date.now(), ...Object.values(row).filter(x=>x && typeof x==='object').map(x=>Number(x.at)||0)) + 1;
          for (const key of ['thought','intention','evening']) row[key] = { value: '', at };
          row.deleted = { value: true, at }; write(records); closeSheet(); home();
        }
      });
    }
  }
  function init() {
    document.addEventListener('click', onClick);
    ReturnVisit.record();
    refreshWeekAtMidnight();
    root().addEventListener('input', e => {
      const field = e.target.dataset.dailyField;
      if (field) {
        change(field, e.target.value.slice(0,600));
        if (field === 'intention') {
          const selected = e.target.value === getLesson(collect()[activeDate])?.action;
          $('.daily-suggestion')?.setAttribute('aria-pressed', String(selected));
          const label = $('.daily-suggestion-select span'); if (label) label.textContent = selected ? 'Этот шаг выбран' : 'Выбрать этот шаг';
        }
      }
    });
    window.addEventListener('storage', e => {
      if (e.key !== `svitok:${scope()}`) return;
      let incoming; try { incoming = JSON.parse(e.newValue || '{}'); } catch { return; }
      memory.set(scope(), DevotionState.merge(collect(), incoming));
      if ($('#app').dataset.tab === 'today' && !root().contains(document.activeElement)) render();
      else refreshWeek();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      ReturnVisit.record();
      if ($('#app').dataset.tab === 'today' && !activeDate) render();
    });
  }
  return { init, render, refreshWeek, completedDays, collect, merge: DevotionState.merge, apply, synced, identityChanged, chapterButton, fromChapter };
})();
