// Check-ins: small cards that notice eating patterns in your own log. All on the phone.
// Classic script (globalThis.Checkins) so node tests can load it. Needs Core.
(function () {
  'use strict';
  const C = globalThis.Core;

  const KINDS = [
    { k: 'swap', label: 'A better snack you already eat' },
    { k: 'usual', label: 'Your usual snack' },
    { k: 'gaps', label: 'Long gaps between meals' },
    { k: 'product', label: 'A better version of a product' },
  ];
  const H = 3600e3;

  // When a food was eaten (the time you set) or else logged (the id holds the log time).
  // Logging that happened on another day than the entry's day says nothing about timing.
  function eatenAt(e, day, timedOnly) {
    if (e.at) { const d = new Date(e.at); return isNaN(d) ? null : d; }
    if (timedOnly) return null;
    const ts = parseInt(String(e.id || '').slice(0, -5), 36);
    if (!(ts > 1.6e12)) return null;
    const d = new Date(ts);
    return C.dateKey(d) === day ? d : null;
  }

  // A day's entries grouped into eating times: anything within 45 min of the last bite is one sitting.
  function sittings(entries, day, timedOnly) {
    const pts = entries.map(e => ({ e, t: eatenAt(e, day, timedOnly) })).filter(x => x.t).sort((a, b) => a.t - b.t);
    const out = [];
    for (const p of pts) {
      const last = out[out.length - 1];
      if (last && p.t - last.end <= 45 * 60e3) { last.end = p.t; last.meals.push(p.e.meal); }
      else out.push({ start: p.t, end: p.t, meals: [p.e.meal] });
    }
    for (const s of out) s.meal = mode(s.meals);
    return out;
  }
  const mode = list => { const c = {}; let best = list[0], n = 0; for (const x of list) { c[x] = (c[x] || 0) + 1; if (c[x] > n) { n = c[x]; best = x; } } return best; };
  const median = a => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const mins = d => d.getHours() * 60 + d.getMinutes();
  const mealName = k => (C.MEALS.find(m => m.k === k) || { label: k }).label.toLowerCase();

  // --- long gaps: 6 h or more between sittings on most recent days ---
  function gaps(S, today) {
    let seen = 0; const long = [], pairs = [];
    for (let i = 1; i <= 14; i++) {
      const day = C.addDays(today, -i);
      const ss = sittings(S.days[day] || [], day, S.settings.logLater);
      if (ss.length < 2) continue;
      seen++;
      let max = 0, pair = null;
      for (let j = 1; j < ss.length; j++) {
        const g = ss[j].start - ss[j - 1].end;
        if (g > max) { max = g; pair = [ss[j - 1].meal, ss[j].meal]; }
      }
      if (max >= 6 * H) { long.push(max / H); pairs.push(pair.join('>')); }
    }
    if (seen < 7 || long.length < 5) return null;
    const [a, b] = mode(pairs).split('>');
    return {
      kind: 'gaps', key: 'gaps',
      days: long.length, of: seen, hours: Math.round(median(long)),
      between: a === b ? null : [mealName(a), mealName(b)],
    };
  }

  // --- usual snack: a snack you've had on 4+ of the last 21 days, around now, after a while without food ---
  function usual(S, today, now) {
    const per = {};
    for (let i = 1; i <= 21; i++) {
      const day = C.addDays(today, -i);
      for (const e of S.days[day] || []) {
        if (e.meal !== 'snacks' || !e.foodId || !S.foods[e.foodId]) continue;
        const t = eatenAt(e, day, S.settings.logLater);
        const p = per[e.foodId] ||= { days: new Set(), times: [] };
        p.days.add(day);
        if (t) p.times.push(mins(t));
      }
    }
    const todays = S.days[today] || [];
    const had = new Set(todays.map(e => e.foodId));
    const ss = sittings(todays, today, S.settings.logLater);
    if (!ss.length) return null; // nothing logged today yet: no idea when you last ate
    const since = now - ss[ss.length - 1].end;
    if (since < 2.5 * H) return null;
    const nowM = mins(now);
    let best = null;
    for (const [id, p] of Object.entries(per)) {
      if (p.days.size < 4 || p.times.length < 3 || had.has(id)) continue;
      const m = median(p.times);
      if (nowM < m - 60 || nowM > m + 90) continue;
      if (!best || p.days.size > best.days) best = { id, days: p.days.size, at: m };
    }
    if (!best) return null;
    return { kind: 'usual', key: `usual:${best.id}`, foodId: best.id, days: best.days, at: best.at, hoursSince: Math.floor(since / H) };
  }

  // --- swap: a snack logged today, and another snack you've had with clearly more protein or fiber ---
  function portionOf(f) {
    const pi = f.lastPortion != null && f.portions[f.lastPortion] ? f.lastPortion : 0;
    const qty = f.lastQty || 1;
    return { pi, qty, n: C.scaleN(f.n, qty * f.portions[pi].mult) };
  }
  function swapGain(a, b) {
    const ka = a.kcal || 0, kb = b.kcal || 0;
    if (ka < 50 || kb < ka * 0.5 || kb > ka * 1.5) return 0;
    const dp = (b.protein || 0) - (a.protein || 0), df = (b.fiber || 0) - (a.fiber || 0);
    const ds = (a.sugar || 0) - (b.sugar || 0);
    const protein = dp >= 5 && (b.protein || 0) >= 1.8 * (a.protein || 0);
    const fiber = df >= 4;
    if (!protein && !fiber) return 0;
    if (ds < -10) return 0; // much sweeter isn't an upgrade
    return Math.max(0, dp) + Math.max(0, df) * 1.2 + Math.max(0, ds) * 0.2;
  }
  function swap(S, today, snooze) {
    const snackFoods = new Map(); // foodId -> last day had as a snack
    for (let i = 1; i <= 60; i++) {
      const day = C.addDays(today, -i);
      for (const e of S.days[day] || []) if (e.meal === 'snacks' && e.foodId && !snackFoods.has(e.foodId)) snackFoods.set(e.foodId, day);
    }
    const todays = (S.days[today] || []).filter(e => e.meal === 'snacks' && e.n && e.n.kcal).reverse();
    for (const e of todays) {
      let best = null;
      for (const [id, last] of snackFoods) {
        const f = S.foods[id];
        if (!f || id === e.foodId || !C.usable(f)) continue;
        if (snooze[`pair:${e.foodId}>${id}`] && snooze[`pair:${e.foodId}>${id}`] > today) continue;
        const p = portionOf(f);
        const g = swapGain(e.n, p.n);
        if (g > 0 && (!best || g > best.g)) best = { g, id, last, ...p };
      }
      if (best) return { kind: 'swap', key: `swap:${e.id}`, entryId: e.id, foodId: best.id, qty: best.qty, pi: best.pi, n: best.n, last: best.last };
    }
    return null;
  }

  // --- product: a packaged food you have often that Open Food Facts grades D or E ---
  function regulars(S, today, minDays = 3) {
    const per = {};
    for (let i = 0; i <= 30; i++) {
      const day = C.addDays(today, -i);
      for (const e of S.days[day] || []) if (e.foodId) (per[e.foodId] ||= new Set()).add(day);
    }
    return Object.entries(per).filter(([id, d]) => d.size >= minDays && S.foods[id] && S.foods[id].barcode && (S.foods[id].src === 'off' || S.foods[id].src === 'usda'))
      .sort((a, b) => b[1].size - a[1].size).map(([id, d]) => ({ id, days: d.size }));
  }
  function product(S, today) {
    for (const r of regulars(S, today)) {
      const info = S.foods[r.id].offInfo;
      if (info && /^[de]$/.test(info.grade || '') && info.cat) return { kind: 'product', key: `product:${r.id}`, foodId: r.id, days: r.days, grade: info.grade };
    }
    return null;
  }

  // The one card to show now, or null. One answered card a day at most; muted kinds and put-off keys are skipped.
  function pick(S, now = new Date()) {
    const today = C.dateKey(now), ck = S.checkins || {};
    if (ck.answered === today) return null;
    const snooze = ck.snooze || {}, muted = ck.muted || {};
    const ok = c => c && !muted[c.kind] && !(snooze[c.key] && snooze[c.key] > today);
    for (const k of ['swap', 'usual', 'gaps', 'product']) {
      if (muted[k]) continue;
      const c = k === 'swap' ? swap(S, today, snooze) : k === 'usual' ? usual(S, today, now) : k === 'gaps' ? gaps(S, today) : product(S, today);
      if (ok(c)) return c;
    }
    return null;
  }

  // Compare a candidate product with the one you have, per 100 g. Returns what's better (and anything worse).
  function compare(a, b) {
    const better = [], worse = [];
    const pct = (x, y) => Math.round((1 - y / x) * 100);
    const unit = { sodium: 'mg', sugar: 'g', satfat: 'g', kcal: 'kcal' };
    const less = (k, label, min) => {
      const x = a[k], y = b[k];
      if (x == null || y == null || y === 0) return; // Open Food Facts often stores a missing value as 0
      if (x - y >= min && y <= x * 0.8) better.push({ s: `${pct(x, y)}% less ${label}`, w: (x - y) / x });
      else if (y - x >= min && y >= x * 1.25) worse.push(`${Math.round(y - x)} ${unit[k]} more ${label}`);
    };
    const more = (k, label, min) => {
      const x = a[k] || 0, y = b[k];
      if (y == null) return;
      if (y - x >= min && y >= x * 1.25) better.push({ s: x > 0 && y >= 2 * x ? `${C.round(y / x, 1)}× the ${label}` : `more ${label}`, w: Math.min(2, (y - x) / Math.max(x, 1)) });
    };
    less('sodium', 'sodium', 60); less('sugar', 'sugar', 2); less('satfat', 'saturated fat', 1);
    more('protein', 'protein', 2); more('fiber', 'fiber', 1.5);
    less('kcal', 'calories', 30);
    better.sort((x, y) => y.w - x.w);
    return { better: better.map(x => x.s), worse };
  }

  globalThis.Checkins = { KINDS, eatenAt, sittings, gaps, usual, swap, product, regulars, pick, compare, swapGain };
})();
