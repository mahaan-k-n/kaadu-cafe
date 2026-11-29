import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { resolveItem } from '../src/items.ts';
import type { Catalog, Resolved } from '../src/items.ts';
import { LINES, backlog, eatMin, etaMin, queueAhead, spanOf, waitMin, workOf } from '../src/load.ts';
import { signPlace, verifyPlaceToken } from '../src/qr.ts';
import { Limiter } from '../src/limits.ts';

const data = JSON.parse(fs.readFileSync(new URL('../data/menu.json', import.meta.url), 'utf8'));
const catalog: Catalog = {
  items: new Map<string, Resolved>(data.menu.map((m: any) => [m.id, { id: m.id, name: m.name, kn: m.kn ?? null, desc: m.desc, price: m.price * 100, cat: m.cat, veg: m.veg !== false, prep: m.prep, eat: m.eat, pack: !!m.pack, custom: false, soldOut: false, backAt: null, active: true }])),
  sets: new Map<string, Resolved>(data.sets.map((s: any) => [s.id, { id: s.id, name: s.name, kn: null, desc: s.desc, price: s.price * 100, cat: 'group', veg: true, prep: s.prep, eat: s.eat, pack: false, custom: false, soldOut: false, backAt: null, active: true }])),
  builders: data.builders, thali: data.thali,
};

// The prototype's own engine, loaded as-is, is the reference: the server must price and time every dish exactly the same way.
function loadPrototype() {
  const src = fs.readFileSync(new URL('../../app/core.js', import.meta.url), 'utf8');
  const store: Record<string, string> = {}; const win: any = { localStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } } };
  win.window = win; win.addEventListener = () => {}; win.BroadcastChannel = class { postMessage() {} addEventListener() {} };
  vm.runInNewContext(src, { ...win, document: {}, location: { search: '' }, console, Date, Math, JSON, setTimeout, setInterval: () => 0, clearInterval() {} });
  return win.KC;
}
const KC = loadPrototype();

let seed = 20261122; const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
const pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)]!;
const subset = <T>(a: T[], max: number) => { const n = Math.floor(rnd() * (max + 1)); return [...a].sort(() => rnd() - 0.5).slice(0, n); };

test('menu items resolve with their price in paise', () => {
  const idli = resolveItem('idli', catalog)!;
  assert.equal(idli.price, 8000); assert.equal(idli.pack, false);
  assert.equal(resolveItem('nope', catalog), undefined);
});

test('thali ids price and time exactly like the prototype (300 random thalis)', () => {
  const T = data.thali;
  for (let n = 0; n < 300; n++) {
    const ks = subset<any>(T.katori, T.maxKatori).map((x) => x.k);
    const id = ['thali', pick<any>(T.base).k, ks.length ? ks.join('-') : 'none', rnd() < 0.5 ? 'none' : pick<any>(T.sweet).k, rnd() < 0.5 ? 'none' : pick<any>(T.side).k].join('_');
    const a = resolveItem(id, catalog)!, b = KC.byId(id);
    assert.ok(a && b, id);
    assert.equal(a.price, b.price * 100, id); assert.equal(a.prep, b.prep, id); assert.equal(a.eat, b.eat, id);
    assert.equal(a.veg, b.veg, id); assert.equal(a.desc, b.desc, id); assert.equal(a.cat, b.cat, id);
  }
});

test('build-your-own ids price and time exactly like the prototype (every builder, 300 random dishes)', () => {
  let compared = 0;
  for (let n = 0; n < 300; n++) {
    const key = pick(Object.keys(data.builders)); const B = data.builders[key];
    let oneNone = false;
    const segs = B.groups.map((g: any) => {
      if (g.one) { const k = pick<any>(g.opts).k; if (k === 'none') oneNone = true; return k; }
      const ks = subset<any>(g.opts, g.max).map((x) => x.k); return ks.length ? ks.join('-') : 'none';
    });
    const id = ['bld', key, ...segs].join('_');
    const a = resolveItem(id, catalog);
    assert.ok(a, id);                     // the server accepts every legitimate dish, including a pick-one option that is literally called "none"
    if (oneNone) continue;               // known, intended difference: the prototype could not read that id
    const b = KC.byId(id);
    assert.ok(b, id);
    assert.equal(a!.price, b.price * 100, id); assert.equal(a!.prep, b.prep, id); assert.equal(a!.eat, b.eat, id); assert.equal(a!.desc, b.desc, id); assert.equal(a!.cat, b.cat, id); assert.equal(a!.veg, b.veg, id);
    compared++;
  }
  assert.ok(compared > 200);
});

test('tampered or malformed built-dish ids are refused', () => {
  for (const id of ['thali_rice_sambar-sambar_none_none', 'thali_rice_none_none', 'thali_zzz_none_none_none', 'thali_rice_a-b-c-d-e_none_none', 'thali_rice_sambar_nope_none',
    'bld_dosa_masala', 'bld_dosa_masala_none_none', 'bld_dosa_zzz_none_coconut_asis', 'bld_dosa_masala_cheese-paneer-onion_coconut_asis', 'bld_nothing_x', 'bld_coffee_filter_regular_full_regular_none-none', '', '__proto__', 'bld___proto___x'])
    assert.equal(resolveItem(id, catalog), undefined, id);
});

test('work, span and wait match the prototype for an empty kitchen', () => {
  const cases = [[{ id: 'idli', qty: 1 }], [{ id: 'idli', qty: 2 }, { id: 'filtercoffee', qty: 2 }], [{ id: 'gs1', qty: 30 }]];
  for (const c of cases) {
    const ids = c.map((l) => ({ id: l.id, qty: l.qty }));
    const load = ids.map((l) => { const r = resolveItem(l.id, catalog); if (!r) return null; return { cat: r.cat, prep: r.prep, qty: l.qty, pack: r.pack }; }).filter(Boolean) as any[];
    if (load.length !== ids.length) continue;       // id not in this menu: nothing to compare
    const batch = ids.some((l) => l.id.startsWith('gs'));
    const w = workOf(load, batch), p = KC.workOf(ids, batch);
    assert.ok(Math.abs(w.k - p.k) < 0.01 && Math.abs(w.b - p.b) < 0.01, JSON.stringify([w, p]));
    assert.equal(waitMin(load, batch, { k: 0, b: 0 }), KC.waitMin(ids, batch));
  }
});

test('load model: lines, batch discount, backlog and ETA', () => {
  assert.deepEqual(LINES, { k: 3, b: 1 });
  const dosa = { cat: 'si', prep: 6, qty: 1, pack: false }, coffee = { cat: 'bev', prep: 3, qty: 1, pack: false };
  assert.deepEqual(workOf([dosa, coffee], false), { k: 6, b: 3 });
  assert.ok(Math.abs(workOf([{ ...dosa, qty: 3 }], false).k - 6 * (1 + 0.35 * 2)) < 0.01);
  assert.ok(Math.abs(workOf([{ ...dosa, qty: 3 }], true).k - 6 * (1 + 0.12 * 2)) < 0.01);
  assert.deepEqual(workOf([{ cat: 'snack', prep: 5, qty: 2, pack: true }], false), { k: 0, b: 0 });   // packaged goods take no kitchen time
  assert.equal(spanOf([dosa, coffee]), 8); assert.equal(spanOf([{ cat: 'x', prep: 0, qty: 1, pack: true }]), 0);
  // a coffee does not wait behind a dosa queue, because the bar is its own line
  const kitchenBusy = { k: 30, b: 0 };
  assert.equal(waitMin([coffee], false, kitchenBusy), waitMin([coffee], false, { k: 0, b: 0 }));
  assert.ok(waitMin([dosa], false, kitchenBusy) > waitMin([dosa], false, { k: 0, b: 0 }));
  assert.equal(eatMin([{ eat: 12 }, { eat: 8 }, { eat: 4 }]), 15); assert.equal(eatMin([]), 0);
});

test('ETA counts only the orders ahead; cooking work shrinks with the clock but never below 15%', () => {
  const now = 1_000_000_000;
  const o = (id: string, t: number, status: 'new' | 'cooking', cookAt: number | null, k: number) => ({ id, status, createdAt: now + t, cookAt, work: { k, b: 0 }, span: 8 });
  const a = o('a', -600_000, 'cooking', now - 120_000, 9), b = o('b', -300_000, 'new', null, 6), c = o('c', 0, 'new', null, 3);
  const open = [a, b, c];
  assert.ok(etaMin(c, open, now) > etaMin(b, open, now) && etaMin(b, open, now) > etaMin(a, open, now));
  assert.equal(etaMin({ ...c, status: 'ready' } as any, open, now), 0);
  const late = o('l', -9_000_000, 'cooking', now - 3_600_000, 10);   // cooking for an hour: floor of 15%
  assert.ok(Math.abs(backlog([late], now).k - 1.5) < 1e-9);
  assert.deepEqual(queueAhead(c, open).map((x) => x.id), ['a', 'b']);
  assert.deepEqual(queueAhead(a, open), []);
});

test('place codes: verifiable, unforgeable, and tied to the secret', () => {
  const t = signPlace('T03', 's'.repeat(40));
  assert.equal(verifyPlaceToken(t, 's'.repeat(40)), 'T03');
  assert.equal(verifyPlaceToken(t, 'x'.repeat(40)), null);
  assert.equal(verifyPlaceToken(t.replace('T03', 'T04'), 's'.repeat(40)), null);
  for (const bad of ['', '.', 'T03', 'T03.', '.abc', 'T03.' + 'a'.repeat(100), 'T03.' + t.split('.')[1]!.slice(0, -1) + (t.endsWith('A') ? 'B' : 'A')]) assert.equal(verifyPlaceToken(bad, 's'.repeat(40)), null, bad);
});

test('limiter: allows up to the cap per window, then frees up', () => {
  const l = new Limiter(3, 1000);
  assert.deepEqual([1, 2, 3, 4].map(() => l.allow('k', 0)), [true, true, true, false]);
  assert.equal(l.allow('other', 0), true);
  assert.equal(l.allow('k', 1001), true);
});
