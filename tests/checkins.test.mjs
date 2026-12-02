import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../js/core.js';
import '../js/checkins.js';

const C = globalThis.Core, K = globalThis.Checkins;
const NOW = new Date(2026, 11, 2, 15, 30); // Wed Dec 2, 3:30 pm
const TODAY = C.dateKey(NOW);
const food = (id, n, extra = {}) => ({ id, name: id, brand: '', barcode: '', src: 'custom', n, portions: [{ label: 'serving', mult: 1 }], ...extra });
const at = (day, h, m = 0) => { const d = C.parseKey(day); d.setHours(h, m); return d.toISOString(); };
let seq = 0;
const ent = (f, meal, day, h, m = 0) => ({ ...C.makeEntry(f, 1, 0, meal), id: 'x' + seq++, at: at(day, h, m) });

function state() {
  const s = C.emptyState();
  s.foods.doritos = food('doritos', { kcal: 150, protein: 2, fiber: 1, sugar: 1, sodium: 210 });
  s.foods.edamame = food('edamame', { kcal: 190, protein: 17, fiber: 8, sugar: 3 });
  s.foods.eggs = food('eggs', { kcal: 140, protein: 12 });
  s.foods.salad = food('salad', { kcal: 400, protein: 20 });
  return s;
}

test('eaten time: set time first, else the log time from the id, only on the same day', () => {
  const t = new Date(2026, 11, 2, 9, 15).getTime();
  const e = { id: t.toString(36) + 'abcde' };
  assert.equal(K.eatenAt(e, TODAY).getTime(), t);
  assert.equal(K.eatenAt(e, C.addDays(TODAY, -1)), null);       // logged the next day: no timing
  assert.equal(K.eatenAt(e, TODAY, true), null);                // log-later mode ignores log times
  assert.equal(K.eatenAt({ ...e, at: at(TODAY, 8) }, TODAY).getHours(), 8);
});

test('gaps: 6+ hours between sittings on most days', () => {
  const s = state();
  for (let i = 1; i <= 8; i++) {
    const d = C.addDays(TODAY, -i);
    s.days[d] = [ent(s.foods.eggs, 'breakfast', d, 8), ent(s.foods.eggs, 'breakfast', d, 8, 20), ent(s.foods.salad, 'lunch', d, 12), ent(s.foods.salad, 'dinner', d, i <= 6 ? 19 : 16)];
  }
  const g = K.gaps(s, TODAY);
  assert.equal(g.days, 6); assert.equal(g.of, 8); assert.equal(g.hours, 7);
  assert.deepEqual(g.between, ['lunch', 'dinner']);
  s.days[C.addDays(TODAY, -1)][3].at = at(C.addDays(TODAY, -1), 15);
  s.days[C.addDays(TODAY, -2)][3].at = at(C.addDays(TODAY, -2), 15);
  assert.equal(K.gaps(s, TODAY), null); // only 4 long days now
});

test('usual snack: around its time, not had yet, a while since eating', () => {
  const s = state();
  for (let i = 1; i <= 5; i++) { const d = C.addDays(TODAY, -i); s.days[d] = [ent(s.foods.edamame, 'snacks', d, 15, 10 * i)]; }
  s.days[TODAY] = [ent(s.foods.salad, 'lunch', TODAY, 12)];
  const u = K.usual(s, TODAY, NOW);
  assert.equal(u.foodId, 'edamame'); assert.equal(u.hoursSince, 3);
  assert.equal(K.usual(s, TODAY, new Date(2026, 11, 2, 13, 0)), null);  // too soon, too early
  s.days[TODAY].push(ent(s.foods.edamame, 'snacks', TODAY, 15));
  assert.equal(K.usual(s, TODAY, NOW), null);                           // already had it
});

test('swap: a snack you already eat with clearly more protein, similar calories', () => {
  const s = state();
  s.days[C.addDays(TODAY, -9)] = [ent(s.foods.edamame, 'snacks', C.addDays(TODAY, -9), 15)];
  s.days[TODAY] = [ent(s.foods.doritos, 'snacks', TODAY, 15)];
  const w = K.swap(s, TODAY, {});
  assert.equal(w.foodId, 'edamame'); assert.equal(w.last, C.addDays(TODAY, -9));
  assert.equal(K.swap(s, TODAY, { 'pair:doritos>edamame': C.addDays(TODAY, 5) }), null);
  assert.equal(K.swapGain({ kcal: 150, protein: 2 }, { kcal: 600, protein: 40 }), 0); // a meal, not a snack swap
});

test('pick: one card, muted kinds skipped, none after one is answered today', () => {
  const s = state();
  s.days[C.addDays(TODAY, -9)] = [ent(s.foods.edamame, 'snacks', C.addDays(TODAY, -9), 15)];
  s.days[TODAY] = [ent(s.foods.doritos, 'snacks', TODAY, 15)];
  assert.equal(K.pick(s, NOW).kind, 'swap');
  s.checkins.muted.swap = true;
  assert.equal(K.pick(s, NOW), null);
  s.checkins.muted = {}; s.checkins.answered = TODAY;
  assert.equal(K.pick(s, NOW), null);
});

test('product comparison per 100 g', () => {
  const r = K.compare({ kcal: 536, protein: 6, fiber: 4, sodium: 520, sugar: 1, satfat: 3 }, { kcal: 490, protein: 7, fiber: 7, sodium: 180, sugar: 2, satfat: 1.2 });
  assert.deepEqual(r.better, ['more fiber', '65% less sodium', '60% less saturated fat']);
  assert.deepEqual(r.worse, []);
});

test('product comparison names anything worse in plain amounts', () => {
  const r = K.compare({ kcal: 536, sodium: 600, sugar: 0.6 }, { kcal: 520, sodium: 400, sugar: 3.6 });
  assert.deepEqual(r.better, ['33% less sodium']);
  assert.deepEqual(r.worse, ['3 g more sugar']);
});
