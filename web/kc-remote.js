/* Kaadu remote adapter.
   core.js is the stand-in "backend" the screens were built against. When a page is served by the real backend it carries window.KC_REMOTE,
   and this file turns that stand-in into a thin client:
     - reads: the server's data is mirrored into core's own data shape (rupees, millisecond times), so every screen keeps working unchanged;
     - writes: every action is a real API call. The old synchronous functions now return a Promise of the same { ok, error, ... } result.
   Prices, totals, tokens, invoice numbers, discounts and statuses are all decided by the server; this page only shows them. */
(function () {
  'use strict';
  const R = window.KC_REMOTE;
  if (!R || !window.KC) return;
  const KC = window.KC;
  const GUEST = R.role === 'guest';
  const $ = (s, el) => (el || document).querySelector(s);

  // ───────────────────────── plumbing ─────────────────────────
  let skew = 0;                                         // server clock minus this device's clock, so "3 minutes ago" is right on a phone with a wrong clock
  const ms = (iso) => (iso ? Date.parse(iso) - skew : null);
  const rupees = (paise) => paise / 100;
  const key = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now());

  async function api(method, url, body) {
    let res;
    try {
      res = await fetch(url, { method, credentials: 'same-origin', headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (e) { const err = new Error('No connection to the café system. Check the network and try again.'); err.offline = true; throw err; }
    const date = res.headers.get('date'); if (date) skew = Date.parse(date) - Date.now();
    let data = null; try { data = await res.json(); } catch (e) { /* empty body */ }
    if (!res.ok) {
      const e = (data && data.error) || {};
      const err = new Error(e.message || 'Something went wrong. Please try again.');
      err.status = res.status; err.code = e.code || 'error'; err.extra = e;
      if (res.status === 401 && !GUEST) showLogin();
      throw err;
    }
    return data;
  }
  // A write that never throws: screens expect { ok, error } back.
  async function act(method, url, body, shape) {
    try { const data = await api(method, url, body); return Object.assign({ ok: true }, shape ? shape(data) : data); }
    catch (e) { return { ok: false, error: e.message, code: e.code, status: e.status, offline: !!e.offline, extra: e.extra }; }
  }
  function toast(msg) {
    let t = $('#kcr-toast');
    if (!t) { t = document.createElement('div'); t.id = 'kcr-toast'; t.setAttribute('role', 'status'); t.style.cssText = 'position:fixed;left:50%;bottom:20px;transform:translateX(-50%);background:#1b1b1b;color:#fff;padding:10px 16px;border-radius:12px;font:600 14px/1.3 system-ui,sans-serif;z-index:99999;max-width:90vw;box-shadow:0 6px 24px rgba(0,0,0,.3)'; document.body.appendChild(t); }
    t.textContent = msg; t.style.display = 'block'; clearTimeout(t._h); t._h = setTimeout(() => { t.style.display = 'none'; }, 4500);
  }
  KC.notify = toast;

  // ───────────────────────── server → core data shape ─────────────────────────
  const mapItem = (i) => ({ id: i.id, name: i.name, qty: i.qty, price: rupees(i.unitPaise), detail: i.detail || '', pack: !!i.pack });
  function mapOrder(v) {
    const items = v.items.map(mapItem), cook = items.filter((i) => !i.pack);
    let work = { k: 0, b: 0 }, span = 8;
    try { work = KC.workOf(cook, v.kind === 'group'); span = Math.max(0, ...cook.map((i) => (KC.byId(i.id) || { prep: 0 }).prep)) + 2; } catch (e) { /* unknown item: the server's ETA still shows */ }
    const o = { id: v.id, token: v.token, place: v.place, kind: v.kind, mode: v.mode, note: v.note || '', car: v.car || '', items, total: rupees(v.total), createdAt: ms(v.createdAt),
      phone: v.phone || '', status: v.status, work, span, etaSrv: v.etaMin, etaAt: Date.now(), aheadSrv: v.aheadOfYou, billNo: v.billNo || undefined };
    if (v.assignedPlace) o.assignedTable = v.assignedPlace;
    if (v.ackAt) o.ackAt = ms(v.ackAt); if (v.cookAt) o.cookAt = ms(v.cookAt); if (v.readyAt) o.readyAt = ms(v.readyAt); if (v.servedAt) o.servedAt = ms(v.servedAt);
    if (v.group) o.group = { name: v.group.name, vehicle: v.group.vehicle, driver: v.group.driver, headcount: v.group.headcount, driverMeals: v.group.driverMeals };
    return o;
  }
  function mapBill(b) {
    const pays = b.payments || [], mode = pays.length > 1 ? 'split' : (pays[0] && pays[0].mode) || 'cash';
    return { no: b.no, at: ms(b.issuedAt), place: b.place, cafe: b.cafe, gstin: b.gstin, phone: b.phone || '', tokens: b.tokens, kinds: b.kinds, orderIds: b.orderIds || [], discountReason: b.discountReason || '',
      items: b.items.map((i) => ({ id: i.id, name: i.name, qty: i.qty, price: rupees(i.unitPaise) })), sub: rupees(b.sub), discount: rupees(b.discount), base: rupees(b.base), gst: rupees(b.gst), cgst: rupees(b.cgst), sgst: rupees(b.sgst),
      roundOff: rupees(b.roundOff), total: rupees(b.total), rate: b.rate, gstMode: b.gstMode, payMode: mode, ref: (pays[0] && pays[0].ref) || '', payments: pays.map((p) => ({ mode: p.mode, amount: rupees(p.amount), tendered: p.tendered == null ? null : rupees(p.tendered), ref: p.ref })), changeDue: rupees(b.changeDue || 0) };
  }
  function mapPreview(p) {
    return { place: p.place, orders: p.orders, pending: p.pending, items: p.items.map((i) => ({ id: i.id, name: i.name, qty: i.qty, price: rupees(i.unitPaise) })), empty: p.empty, sub: rupees(p.sub), discount: rupees(p.discount), base: rupees(p.base),
      gst: rupees(p.gst), cgst: rupees(p.cgst), sgst: rupees(p.sgst), roundOff: rupees(p.roundOff), total: rupees(p.total), rate: p.rate, gstMode: p.gstMode };
  }
  function mapBus(b) {
    return { id: b.id, name: b.name, vehicle: b.vehicle, driver: b.driver, headcount: b.headcount, setId: b.setId, setName: b.setName, status: b.status, etaAt: ms(b.etaAt), arrivedAt: ms(b.arrivedAt), mins: b.mins, lead: b.lead, startIn: b.startIn,
      due: b.due, late: b.late, sent: b.sent, amount: rupees(b.amount), orderId: b.order ? b.order.id : null,
      order: b.order ? (KC.db().orders.find((o) => o.id === b.order.id) || Object.assign({ items: [], total: 0 }, b.order)) : null };
  }
  const mapAlert = (a) => ({ k: a.key, place: a.place, kind: a.kind, ck: a.callKind, msg: a.message, mins: a.mins });
  const mapReport = (r) => ({ day: r.day, bills: r.bills, sales: rupees(r.sales), gst: rupees(r.gst), discounts: rupees(r.discounts), avgBill: rupees(r.avgBill),
    hours: Object.fromEntries(Object.entries(r.hours).map(([h, x]) => [h, { n: x.n, sales: rupees(x.sales) }])), modes: Object.fromEntries(Object.entries(r.modes).map(([m, v]) => [m, rupees(v)])),
    top: r.top.map((t) => ({ id: t.id, name: t.name, qty: t.qty, sales: rupees(t.sales) })), kinds: r.kinds, orders: r.orders, open: r.open, avgPrep: r.avgPrep, avgWait: r.avgWait, slow: r.slow,
    drivers: r.drivers || 0, rating: r.rating || 0, reviews: r.reviews || 0, redeemed: r.redeemed || 0, customers: r.customers || 0 });

  // Server menu → core's MENU (edited in place, because the screens hold references to it)
  function syncMenu(m) {
    const seen = new Set();
    for (const i of m.items) {
      seen.add(i.id);
      let t = KC.MENU.find((x) => x.id === i.id);
      if (!t) { t = { id: i.id, veg: true }; KC.MENU.push(t); }
      Object.assign(t, { name: i.name, kn: i.nameKn || t.kn, desc: i.desc || t.desc || '', price: rupees(i.pricePaise), was: i.wasPricePaise == null ? undefined : rupees(i.wasPricePaise), cat: i.cat, veg: i.veg !== undefined ? i.veg : t.veg,
        prep: i.prep, eat: i.eat, pack: !!i.pack, spice: i.spice === undefined ? t.spice : i.spice, allergens: i.allergens || t.allergens || [], pop: i.popular, chef: i.chefPick });
    }
    for (let k = KC.MENU.length - 1; k >= 0; k--) if (!seen.has(KC.MENU[k].id)) KC.MENU.splice(k, 1);   // taken off the menu on the server
  }

  // ───────────────────────── staff: mirror of the whole café ─────────────────────────
  const S = { me: null, snap: {}, report: null, forecast: null, drivers: [], reviews: { count: 0, average: 0, reviews: [] }, rushv: null, overviewv: null, supplyv: [], busesv: [], floorv: { places: [], alerts: [] }, rewards: {} };
  const soft = (p) => p.catch((e) => (e && e.status === 401 ? Promise.reject(e) : null));   // a role that may not see something just gets no data for it

  async function pullStaff() {
    const [orders, open, floor, menu, supply, buses, rush, overview, settings, bills, report, reviews, drivers, forecast, customers] = await Promise.all([
      soft(api('GET', '/api/staff/orders')), soft(api('GET', '/api/staff/kitchen')), soft(api('GET', '/api/staff/floor')), soft(api('GET', '/api/menu')), soft(api('GET', '/api/staff/supply')),
      soft(api('GET', '/api/staff/buses')), soft(api('GET', '/api/staff/rush')), soft(api('GET', '/api/staff/overview')), soft(api('GET', '/api/staff/settings')), soft(api('GET', '/api/staff/bills')),
      soft(api('GET', '/api/staff/report')), soft(api('GET', '/api/staff/reviews')), soft(api('GET', '/api/staff/drivers')), soft(api('GET', '/api/staff/forecast')), soft(api('GET', '/api/staff/customers'))]);
    if (menu) syncMenu(menu);
    const byId = new Map();
    for (const v of ((orders && orders.orders) || []).concat((open && open.orders) || [])) byId.set(v.id, v);   // today's list plus anything still open from an earlier day
    const list = [...byId.values()].map(mapOrder).sort((a, b) => a.createdAt - b.createdAt);
    S.floorv = floor || S.floorv; S.supplyv = (supply && supply.items) || S.supplyv; S.busesv = (buses && buses.buses) || S.busesv; S.rushv = rush || S.rushv; S.overviewv = overview || S.overviewv;
    if (report) S.report = mapReport(report); if (forecast) S.forecast = forecast; if (drivers) S.drivers = drivers.drivers; if (reviews) S.reviews = reviews;
    KC.tx((d) => {
      d.orders = list; d.v = 1;
      d.soldOut = {}; if (menu) menu.items.forEach((i) => { if (i.soldOut) d.soldOut[i.id] = i.backAt || 'Sold out'; });
      d.places = {}; (S.floorv.places || []).forEach((p) => { const t = ms(p.since); d.places[p.id] = { clearing: p.state === 'clearing' ? t : 0, scanAt: p.state === 'browsing' ? t : 0 }; });
      d.calls = [];
      d.supply = {}; S.supplyv.forEach((s) => { d.supply[s.id] = { stock: s.stock, batch: s.batch, made: 0, shelf: s.daysLeft == null ? 999 : s.daysLeft }; });
      d.bills = bills ? bills.bills.map(mapBill) : d.bills || [];
      d.reviews = (S.reviews.reviews || []).map((r) => ({ id: 'r' + r.orderId, orderId: r.orderId, token: r.token, place: r.place, stars: r.stars, text: r.text || '', at: ms(r.at) }));
      d.drivers = {}; S.drivers.forEach((x) => { d.drivers[String(x.vehicle).replace(/[^A-Za-z0-9]/g, '').toUpperCase()] = { veh: x.vehicle, name: x.name, op: x.operator, visits: x.visits, brought: x.brought, free: x.freeMeals, last: ms(x.lastAt) }; });
      d.buses = []; d.customers = {}; ((customers && customers.customers) || []).forEach((c) => { d.customers[c.phone] = { phone: c.phone, visits: c.visits, redeemed: c.redeemed, last: ms(c.lastAt) }; });
      const st = Object.assign({}, settings && settings.settings, menu && menu.settings);
      d.settings = Object.assign({}, d.settings, { speed: 1, serverUp: st.ordersOpen !== false }, st.cafe ? { cafe: st.cafe } : {}, st.gstRate != null ? { gstRate: st.gstRate } : {}, st.gstMode ? { gstMode: st.gstMode } : {}, st.gstin != null ? { gstin: st.gstin } : {},
        st.googleReviewUrl != null ? { googleReviewUrl: st.googleReviewUrl } : {}, st.banStart != null ? { banStart: st.banStart } : {}, st.maxDiscountPct != null ? { maxDiscountPct: st.maxDiscountPct } : {});
    });
  }
  let pulling = null, again = false;
  function pull() {                                       // one refresh at a time; a change that arrives meanwhile triggers one more
    if (pulling) { again = true; return pulling; }
    pulling = pullStaff().catch((e) => { if (!e.offline && e.status !== 401) console.warn('refresh failed', e); }).finally(() => { pulling = null; if (again) { again = false; pull(); } });
    return pulling;
  }

  // Server-decided values replace the stand-in's own calculations
  const order = (id) => KC.db().orders.find((o) => o.id === id);
  KC.placeState = (p) => {
    const f = (S.floorv.places || []).find((x) => x.id === p);
    if (!f) return { s: 'free', since: 0, orders: [] };
    return { s: f.state, since: ms(f.since) || 0, orders: f.orders.map((x) => order(x.id)).filter(Boolean) };
  };
  KC.alerts = () => (S.floorv.alerts || []).map(mapAlert);
  KC.rush = () => S.rushv || { score: 0, level: 'quiet', projected: 0, projectedLevel: 'quiet', incoming: null, queue: 0, wait: 5 };
  KC.overview = () => { const o = S.overviewv || {}; return { busy: o.busy || 0, tables: o.tables || KC.TABLES.length, orders: o.orders || 0, sales: rupees(o.sales || 0), toCollect: rupees(o.toCollect || 0), avg: o.avg || 0, reviews: o.reviews || 0 }; };
  KC.buses = () => S.busesv.map(mapBus).filter((b) => b.status !== 'gone');
  KC.busNotice = () => null;
  KC.report = () => S.report || mapReport({ day: '', bills: 0, sales: 0, gst: 0, discounts: 0, avgBill: 0, hours: {}, modes: { cash: 0, upi: 0, card: 0 }, top: [], kinds: {}, orders: 0, open: 0, avgPrep: 0, avgWait: 0, slow: 0 });
  KC.forecast = () => (S.forecast ? S.forecast.hours : []);
  KC.supplyRows = () => S.supplyv.map((s) => ({ id: s.id, name: s.name, stock: s.stock, batch: s.batch, daysLeft: s.daysLeft == null ? 999 : s.daysLeft, state: s.state }));
  KC.billByNo = (no) => KC.db().bills.find((b) => b.no === no) || null;
  KC.billPreview = (p, disc) => {                         // the screen draws synchronously; the server's figures arrive just behind
    const k = p + '|' + (disc ? disc.type + disc.value : '');
    if (!S.previews) S.previews = {};
    const hit = S.previews[k];
    if (!hit || Date.now() - hit.at > 4000) {
      S.previews[k] = Object.assign({ at: Date.now() }, hit || { v: mapPreview({ place: p, orders: [], pending: [], items: [], empty: true, sub: 0, discount: 0, base: 0, gst: 0, cgst: 0, sgst: 0, roundOff: 0, total: 0, rate: 5, gstMode: 'incl' }) });
      const q = '/api/staff/bills/preview?place=' + encodeURIComponent(p) + (disc && Number(disc.value) > 0 ? '&type=' + disc.type + '&value=' + Number(disc.value) : '');
      api('GET', q).then((d) => { const was = JSON.stringify(S.previews[k].v); S.previews[k] = { at: Date.now(), v: mapPreview(d) }; if (JSON.stringify(S.previews[k].v) !== was) KC.tx(() => {}); }).catch(() => {});
    }
    return S.previews[k].v;
  };

  // ───────────────────────── staff: actions ─────────────────────────
  const then = (r) => (r.ok ? pull().then(() => r) : (r.error && toast(r.error), pull().then(() => r)));
  const idOf = (id) => id;
  KC.advance = (id) => { const o = order(id); return act('POST', `/api/staff/orders/${idOf(id)}/advance`, o ? { from: o.status } : {}).then(then); };
  KC.ack = (id) => act('POST', `/api/staff/orders/${idOf(id)}/ack`, {}).then(then);
  KC.back = (id) => act('POST', `/api/staff/orders/${idOf(id)}/back`, {}).then(then);
  KC.assign = (id, place) => act('POST', `/api/staff/orders/${idOf(id)}/assign`, { place }).then(then);
  KC.cleared = (p) => act('POST', `/api/staff/places/${encodeURIComponent(p)}/cleared`, {}).then(then);
  KC.answerCall = (p, kind) => act('POST', '/api/staff/calls/answer', kind ? { place: p, kind } : { place: p }).then(then);
  KC.setSold = (id, text) => act('PATCH', `/api/staff/menu/${encodeURIComponent(id)}`, { soldOut: !!text }).then(then);
  KC.setting = (k, v) => {
    if (k === 'speed') return Promise.resolve();         // demo-only control: real time is the only time
    const body = k === 'serverUp' ? { ordersOpen: !!v } : { [k]: v };
    return act('PATCH', '/api/staff/settings', body).then(then);
  };
  KC.pay = (p, opt) => KC.settle(p, opt);
  KC.settle = (place, opt) => {
    opt = opt || {}; const disc = opt.discount && Number(opt.discount.value) > 0 ? { type: opt.discount.type, value: Number(opt.discount.value) } : undefined;
    const body = { idem: key(), place, mode: opt.mode || 'cash', ref: opt.ref || '' }; if (opt.orderId) body.orderId = opt.orderId; if (disc) { body.discount = disc; if (opt.reason) body.reason = opt.reason; }
    return act('POST', '/api/staff/bills', body, (d) => ({ bill: mapBill(d.bill) })).then(then);
  };
  KC.counterSale = (x) => {
    const disc = x.discount && Number(x.discount.value) > 0 ? { type: x.discount.type, value: Number(x.discount.value) } : undefined;
    const body = { idem: key(), items: x.items, phone: x.phone || '', mode: x.mode || 'cash', ref: x.ref || '' }; if (disc) { body.discount = disc; if (x.reason) body.reason = x.reason; }
    return act('POST', '/api/staff/counter-sale', body, (d) => ({ bill: mapBill(d.bill), order: d.order ? mapOrder(d.order) : { token: (d.bill.tokens || [])[0], status: 'paid' } })).then(then);
  };
  KC.busAdd = (x) => act('POST', '/api/staff/buses', { name: x.name, vehicle: x.vehicle || '', driver: x.driver || '', headcount: Math.round(Number(x.headcount)), setId: x.setId || '', etaMin: Math.round(Number(x.etaMin)) }, (d) => ({ bus: (d.buses || []).map(mapBus).find((b) => b.id === d.id) })).then(then);
  KC.busSend = (id) => act('POST', `/api/staff/buses/${id}/send`, {}).then(then);
  KC.busArrive = (id) => act('POST', `/api/staff/buses/${id}/arrive`, {}).then(then);
  KC.busCancel = (id) => act('POST', `/api/staff/buses/${id}/cancel`, {}).then(then);
  KC.restock = (id, qty, batch) => act('POST', '/api/staff/supply/restock', Object.assign({ id, qty: Math.round(Number(qty)) }, batch ? { batch } : {})).then(then).then((r) => r.ok);
  KC.redeemReward = (phone) => act('POST', '/api/staff/rewards/redeem', { phone: KC.phoneKey(phone) }).then(then).then((r) => r.ok);
  KC.sendReceipt = (orderId, channel, to) => act('POST', `/api/orders/${orderId}/receipt/send`, { channel, to }, (d) => ({ receipt: d.receipt, text: d.text }));
  KC.reset = KC.scenario = KC.burst = KC.busDemo = () => { toast('Demo controls are off on the live system.'); };

  // Rewards are read per phone number: the answer is cached and the screen redraws when it lands.
  KC.rewardState = (phone) => {
    const k = KC.phoneKey(phone), known = KC.db().customers[k];
    if (known) { const earned = Math.floor(known.visits / KC.REWARD_EVERY); return { visits: known.visits, inCycle: known.visits % KC.REWARD_EVERY, toNext: KC.REWARD_EVERY - (known.visits % KC.REWARD_EVERY), available: earned - known.redeemed }; }
    const c = S.rewards[k];
    if (k.length === 10 && !GUEST && (!c || Date.now() - c.at > 8000)) {
      S.rewards[k] = Object.assign({ at: Date.now() }, c || { v: { visits: 0, inCycle: 0, toNext: KC.REWARD_EVERY, available: 0 } });
      api('GET', '/api/staff/rewards?phone=' + k).then((d) => { const r = d.reward || d; S.rewards[k] = { at: Date.now(), v: { visits: r.visits, inCycle: r.inCycle, toNext: r.toNext, available: r.available } }; KC.tx(() => {}); }).catch(() => {});
    }
    return (S.rewards[k] || { v: { visits: 0, inCycle: 0, toNext: KC.REWARD_EVERY, available: 0 } }).v;
  };

  // Which way did the guest pay? Used where a bill is closed from a button that has no payment picker of its own.
  KC.askMode = (title) => new Promise((resolve) => {
    const w = document.createElement('div');
    w.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:99998;display:flex;align-items:center;justify-content:center;font-family:system-ui,sans-serif';
    w.innerHTML = '<div role="dialog" aria-modal="true" aria-label="Payment mode" style="background:#fff;border-radius:16px;padding:22px;width:min(92vw,320px)"><p style="margin:0 0 14px;font-weight:700;font-size:16px"></p><div style="display:flex;gap:8px"><button data-m="cash">Cash</button><button data-m="upi">UPI</button><button data-m="card">Card</button></div><button data-m="" style="margin-top:12px;width:100%;background:none;border:0;color:#666;padding:8px;cursor:pointer">Cancel</button></div>';
    w.querySelector('p').textContent = title || 'How was it paid?';
    w.querySelectorAll('[data-m]').forEach((b) => { if (b.dataset.m) b.style.cssText = 'flex:1;padding:13px 0;border:0;border-radius:10px;background:#1f5e3c;color:#fff;font-size:15px;font-weight:700;cursor:pointer'; b.addEventListener('click', () => { w.remove(); resolve(b.dataset.m || null); }); });
    document.body.appendChild(w); const f = w.querySelector('[data-m=cash]'); if (f) f.focus();
  });
  KC.payGroup = async (orderId) => { const mode = await KC.askMode('Group bill: how was it paid?'); if (!mode) return { ok: false, cancelled: true }; return KC.settle('GRP', { orderId, mode }); };

  // ───────────────────────── staff: login and live feed ─────────────────────────
  function showLogin(msg) {
    if ($('#kcr-login')) { if (msg) $('#kcr-login-msg').textContent = msg; return; }
    const w = document.createElement('div'); w.id = 'kcr-login';
    w.style.cssText = 'position:fixed;inset:0;background:rgba(18,26,20,.94);z-index:100000;display:flex;align-items:center;justify-content:center;font-family:system-ui,sans-serif';
    w.innerHTML = '<form style="background:#fff;border-radius:18px;padding:28px;width:min(92vw,340px);box-shadow:0 20px 60px rgba(0,0,0,.4)" autocomplete="off"><h2 style="margin:0 0 4px;font-size:22px">Kaadu Café staff</h2><p style="margin:0 0 16px;color:#666;font-size:14px">Sign in with your name and PIN.</p>' +
      '<label style="display:block;font-size:13px;font-weight:600;margin-bottom:4px">Login name</label><input id="kcr-h" autocapitalize="none" autocomplete="username" style="width:100%;box-sizing:border-box;padding:12px;border:1px solid #ccc;border-radius:10px;font-size:16px;margin-bottom:12px">' +
      '<label style="display:block;font-size:13px;font-weight:600;margin-bottom:4px">PIN</label><input id="kcr-p" type="password" inputmode="numeric" autocomplete="current-password" style="width:100%;box-sizing:border-box;padding:12px;border:1px solid #ccc;border-radius:10px;font-size:16px;margin-bottom:12px">' +
      '<p id="kcr-login-msg" role="alert" style="color:#b3261e;min-height:20px;margin:0 0 8px;font-size:14px"></p><button style="width:100%;padding:13px;border:0;border-radius:10px;background:#1f5e3c;color:#fff;font-size:16px;font-weight:700;cursor:pointer">Sign in</button></form>';
    document.body.appendChild(w);
    if (msg) $('#kcr-login-msg').textContent = msg;
    $('#kcr-h').focus();
    $('form', w).addEventListener('submit', async (e) => {
      e.preventDefault();
      const r = await act('POST', '/api/auth/login', { handle: $('#kcr-h').value.trim(), pin: $('#kcr-p').value });
      if (!r.ok) { $('#kcr-login-msg').textContent = r.status === 429 ? 'Too many attempts. Wait a minute.' : r.code === 'locked' ? r.error : 'That name or PIN is not right.'; $('#kcr-p').value = ''; return; }
      w.remove(); S.me = r.user; KC.me = r.user; startStaff();
    });
  }
  let es = null, poll = null, started = false;
  function startStaff() {
    pull();
    if (started) return; started = true;
    const open = () => {
      if (es) es.close();
      es = new EventSource('/api/staff/stream');
      es.addEventListener('change', () => pull());
      es.addEventListener('bye', () => { es.close(); started = false; clearInterval(poll); showLogin('You were signed out. Please sign in again.'); });
      es.onerror = () => { /* the browser reconnects by itself; the poll below covers the gap */ };
    };
    open();
    poll = setInterval(pull, 15000);                      // safety net: a missed message can never leave a screen wrong for long
    document.addEventListener('visibilitychange', () => { if (!document.hidden) pull(); });
  }
  KC.logout = async () => { await act('POST', '/api/auth/logout', {}); location.reload(); };

  const dp = document.getElementById('demo-panel'); if (dp) dp.remove();   // demo controls do not exist on the live system
  document.querySelectorAll('[data-demo]').forEach((e) => e.remove());

  // ───────────────────────── guest phone ─────────────────────────
  // A guest has no login. The signed link proves where they sit; an order's random id is the right to see that one order.
  const store = {
    get(k, d) { try { const v = localStorage.getItem('kaadu.g.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('kaadu.g.' + k, JSON.stringify(v)); } catch (e) { /* private mode: the page still works until it is closed */ } },
  };
  const G = { mine: store.get('mine', []), reviews: store.get('reviews', {}), receipts: store.get('receipts', {}), rewards: {}, rush: null, notice: null, backlog: { k: 0, b: 0 }, orders: new Map(), streams: new Map(), bills: {}, cancelledSeen: new Set() };
  const FINAL = new Set(['paid', 'cancelled']);

  function gMap(v) {
    const rec = G.mine.find((m) => m.id === v.id) || {};
    const o = mapOrder(v);
    o.idem = rec.idem; o.phone = rec.phone || ''; o.budget = rec.budget || 0;
    o.queueSrv = v.queue || null;
    if (G.rewards[v.id]) o.reward = G.rewards[v.id];
    return o;
  }
  function gStore(v) {
    if (v.status === 'cancelled') {
      if (!G.cancelledSeen.has(v.id)) { G.cancelledSeen.add(v.id); toast('Your order was cancelled. Please speak to the counter.'); }
      G.orders.delete(v.id);
    } else G.orders.set(v.id, gMap(v));
    watch(v);
  }
  function watch(v) {                                   // live updates for one order; closes itself once the order is final
    if (FINAL.has(v.status)) { const e = G.streams.get(v.id); if (e) { e.close(); G.streams.delete(v.id); } if (v.status === 'paid') gExtras(v.id); return; }
    if (G.streams.has(v.id) || typeof EventSource === 'undefined') return;
    const es = new EventSource('/api/orders/' + v.id + '/stream');
    es.addEventListener('order', (ev) => { try { gStore(JSON.parse(ev.data)); gRender(); } catch (e) { /* ignore a garbled message; the poll catches up */ } });
    es.addEventListener('end', () => { es.close(); G.streams.delete(v.id); });
    G.streams.set(v.id, es);
  }
  async function gExtras(id) {                          // once paid: the bill and the stamp card
    const o = G.orders.get(id); if (!o || o.extrasDone) return; o.extrasDone = true;
    try { const r = await api('GET', '/api/orders/' + id + '/receipt'); G.bills[r.bill.no] = mapBill(r.bill); } catch (e) { o.extrasDone = false; }
    try { const r = await api('GET', '/api/orders/' + id + '/reward'); if (r.reward) { G.rewards[id] = r.reward; o.reward = r.reward; } } catch (e) { /* no phone given: no stamp card */ }
    gRender();
  }
  function gRender() {
    KC.tx((d) => {
      d.orders = [...G.orders.values()].sort((a, b) => a.createdAt - b.createdAt);
      d.bills = Object.values(G.bills);
    });
  }
  async function pullGuest() {
    const [menu, rush, notice] = await Promise.all([api('GET', '/api/menu').catch(() => null), api('GET', '/api/rush').catch(() => null), api('GET', '/api/bus-notice').catch(() => null)]);
    if (menu) syncMenu(menu);
    if (rush) { G.rush = rush; if (rush.backlog) G.backlog = rush.backlog; }
    if (notice) G.notice = notice.notice;
    const live = G.mine.filter((m) => Date.now() - m.at < 12 * 3600 * 1000);
    const got = await Promise.all(live.map((m) => api('GET', '/api/orders/' + m.id).then((r) => r.order).catch((e) => (e.status === 404 ? 'gone' : null))));
    got.forEach((v, i) => { if (v === 'gone') G.mine = G.mine.filter((m) => m.id !== live[i].id); else if (v) gStore(v); });
    store.set('mine', G.mine);
    KC.tx((d) => {
      d.soldOut = {}; d.supply = d.supply || {};
      if (menu) menu.items.forEach((i) => { if (i.soldOut) d.soldOut[i.id] = i.backAt || 'Sold out'; if (i.pack) d.supply[i.id] = { stock: i.stock || 0, batch: '', made: 0, shelf: 999 }; });
      const st = (menu && menu.settings) || {};
      d.settings = Object.assign({}, d.settings, { speed: 1, serverUp: st.ordersOpen !== false && !G.offline }, st.cafe ? { cafe: st.cafe } : {}, st.gstRate != null ? { gstRate: st.gstRate } : {}, st.gstMode ? { gstMode: st.gstMode } : {},
        st.banStart != null ? { banStart: st.banStart } : {}, st.googleReviewUrl != null ? { googleReviewUrl: st.googleReviewUrl } : {});
      d.orders = [...G.orders.values()].sort((a, b) => a.createdAt - b.createdAt); d.bills = Object.values(G.bills);
    });
  }

  function guestApi() {
    window.KC_BACKLOG = () => G.backlog;                // the kitchen's real queue, so "ready in N min" matches what the server will say
    KC.rush = () => G.rush ? { score: G.rush.score, level: G.rush.level, wait: G.rush.wait, projected: G.rush.score, projectedLevel: G.rush.level, incoming: null, queue: 0 } : { score: 0, level: 'quiet', wait: 5, projected: 0, projectedLevel: 'quiet', incoming: null, queue: 0 };
    KC.busNotice = () => G.notice || null;
    KC.placeState = () => ({ s: 'free', since: 0, orders: [] });
    KC.queueFor = (id) => {
      const o = G.orders.get(id); if (!o || !o.queueSrv) return null;
      return { ahead: o.queueSrv.ahead.map((x) => ({ token: x.token, status: x.status, dishes: 0 })), mine: { token: o.token, status: o.status }, cooking: o.queueSrv.cooking };
    };
    KC.scan = () => act('POST', '/api/scan', { t: R.token });
    KC.callWaiter = (p, kind) => act('POST', '/api/calls', { t: R.token, kind: kind || 'waiter' });
    KC.setting = () => Promise.resolve();
    KC.advance = KC.assign = KC.settle = KC.pay = () => Promise.resolve({ ok: false });
    KC.rewardState = (phone) => {
      const k = KC.phoneKey(phone), hit = Object.values(G.rewards).find((r) => r && r.visits != null);
      return hit && (G.mine.some((m) => m.phone === k) || !k) ? { visits: hit.visits, inCycle: hit.inCycle, toNext: hit.toNext, available: hit.available } : { visits: 0, inCycle: 0, toNext: KC.REWARD_EVERY, available: 0 };
    };
    KC.reviewFor = (id) => G.reviews[id] || null;
    KC.receiptsFor = (id) => G.receipts[id] || [];
    KC.billByNo = (no) => G.bills[no] || null;
    KC.submit = async (o) => {
      const body = { t: R.token, idem: o.idem, mode: o.mode, note: o.note || '', car: o.car || '', budget: o.budget || 0, items: o.items, phone: o.phone || '' };
      if (o.group) body.group = { name: o.group.name, vehicle: o.group.vehicle, driver: o.group.driver, headcount: o.group.headcount };
      const r = await act('POST', '/api/orders', body);
      if (!r.ok) {
        if (r.offline || r.status >= 500 || r.status === 503) { G.offline = !!r.offline; if (r.offline || r.code === 'closed') return { ok: false, queued: true }; }
        return { ok: false, error: r.error, code: r.code };
      }
      G.offline = false;
      if (!G.mine.some((m) => m.id === r.order.id)) G.mine.push({ id: r.order.id, idem: o.idem, phone: o.phone || '', budget: o.budget || 0, at: Date.now() });
      G.mine = G.mine.slice(-20); store.set('mine', G.mine);
      gStore(r.order); gRender();
      return { ok: true, order: G.orders.get(r.order.id) || gMap(r.order) };
    };
    KC.submitReview = async (id, stars, text) => {
      const r = await act('POST', '/api/orders/' + id + '/review', { stars: Math.round(Number(stars)), text: String(text || '').slice(0, 400) });
      if (!r.ok) return { ok: false, error: r.error };
      const rec = { stars: Math.round(Number(stars)), text: String(text || ''), at: Date.now() }; G.reviews[id] = rec; store.set('reviews', G.reviews); gRender();
      return { ok: true, route: r.route || (rec.stars >= 4 ? 'google' : 'private'), review: rec };
    };
    KC.sendReceipt = async (id, channel, to) => {
      const r = await act('POST', '/api/orders/' + id + '/receipt/send', { channel, to });
      if (!r.ok) return { ok: false, error: r.error };
      const list = G.receipts[id] = G.receipts[id] || [];
      if (!list.some((x) => x.channel === channel && x.to === String(to).trim())) list.push({ id: r.receipt && r.receipt.id, orderId: id, channel, to: String(to).trim(), at: Date.now(), status: (r.receipt && r.receipt.status) || 'logged' });
      store.set('receipts', G.receipts); gRender();
      return { ok: true, receipt: r.receipt, text: r.text };
    };
  }

  async function bootGuest() {
    await pullGuest().catch(() => {});
    setInterval(() => { pullGuest().catch(() => {}); }, 10000);                 // safety net behind the live streams
    window.addEventListener('online', () => { G.offline = false; pullGuest().catch(() => {}); });
    window.addEventListener('offline', () => { G.offline = true; });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) pullGuest().catch(() => {}); });
  }

  if (GUEST) guestApi();                                  // before the page's own scripts run, so their first calls already go to the server
  async function boot() {
    if (GUEST) return bootGuest();
    try { const me = await api('GET', '/api/auth/me'); S.me = me.user; KC.me = me.user; startStaff(); } catch (e) { if (e.status !== 401) toast(e.message); }
  }
  KC.remote = { api, act, S, pull, mapOrder, mapBill, syncMenu, ms, rupees, key, toast, skew: () => skew };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
