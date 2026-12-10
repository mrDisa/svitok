import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../daily.js', import.meta.url), 'utf8');
const moduleSource = source.slice(source.indexOf('const ReturnVisit'), source.indexOf('const Daily ='));
function session(state = new Map(), day = 20000) {
  const document = { hidden: false };
  const ctx = vm.createContext({
    document, dayIndex: () => day,
    store: { get: (key, fallback) => state.get(key) ?? fallback, set: (key, value) => (state.set(key, value), true) },
  });
  vm.runInContext(moduleSource + '\nthis.visit = ReturnVisit;', ctx);
  return { visit: ctx.visit, document, day: n => { day = n; } };
}

test('первый запуск и один пропущенный календарный день без приветствия', () => {
  const state = new Map([['onboarded', true]]);
  session(state).visit.record();
  const next = session(state, 20002).visit;
  next.record();
  assert.equal(next.present(false), false);
  assert.equal(state.get('appVisit').day, 20002);
});

test('приветствие после двух полных дней остаётся до закрытия, перезагрузка его не повторяет', () => {
  const state = new Map([['onboarded', true], ['appVisit', { day: 20000, pending: false }]]);
  const next = session(state, 20003).visit;
  next.record();
  assert.equal(next.hasOffer(), true);
  assert.equal(next.present(false), true);
  assert.equal(next.present(false), true);
  const reopened = session(state, 20003).visit;
  reopened.record();
  assert.equal(reopened.present(false), false);
  next.dismiss();
  assert.equal(next.present(false), false);
});

test('фоновый запуск не меняет последний визит, завершённое сегодня чтение убирает приветствие', () => {
  const state = new Map([['onboarded', true], ['appVisit', { day: 20000, pending: false }]]);
  const next = session(state, 20035);
  next.document.hidden = true;
  next.visit.record();
  assert.equal(state.get('appVisit').day, 20000);
  next.document.hidden = false;
  next.visit.record();
  assert.equal(next.visit.present(false), true);
  assert.equal(next.visit.present(true), false);
  assert.equal(next.visit.hasOffer(), false);
  next.day(20038);
  next.visit.record();
  assert.equal(next.visit.present(true), false);
  assert.equal(next.visit.hasOffer(), false);
});

test('из старых данных используется только последний известный запуск до показа поддержки', () => {
  const day = Date.parse('2026-12-10') / 86400000;
  for (const seen of [false, true]) {
    const state = new Map([['onboarded', true], ['supportNoticeSeen', seen], ['supportUsage', { days: ['2026-12-07'] }]]);
    const { visit } = session(state, day);
    visit.record();
    assert.equal(visit.present(false), !seen);
  }
});
