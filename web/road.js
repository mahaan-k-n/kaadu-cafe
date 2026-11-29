/* Kaadu Café · "road ahead" card (guest status screen).
   ALL ROUTE DATA BELOW IS SAMPLE DATA for the demo. Set ROAD.confirmed = true only after Dhanya confirms the café's location,
   the route, the forest-gate rule and its current timings. Loaded before the page script; nothing here runs until called. */
const ROAD = {
  confirmed: false,
  route: 'Towards the forest stretch', routeKn: 'ಕಾಡಿನ ಮಾರ್ಗದ ಕಡೆ',
  closeH: 21, openH: 6,          // sample night-closing window on the forest stretch: 9 pm to 6 am
  buffer: 10,                    // minutes of margin before the gate closes
  speed: { road: 45, forest: 30 },
  stops: [
    { k: 'fuel', n: 'Fuel stop', kn: 'ಪೆಟ್ರೋಲ್ ಬಂಕ್', km: 12 },
    { k: 'gate', n: 'Forest gate', kn: 'ಕಾಡಿನ ಗೇಟ್', km: 28 },
    { k: 'town', n: 'First town past the forest', kn: 'ಕಾಡಿನ ನಂತರದ ಮೊದಲ ಊರು', km: 48 }
  ]
};
let roadKey = '', roadSeen = false;
const rdMin = d => d.getHours() * 60 + d.getMinutes();
function rdClock() {   // "now", or a fixed demo time chosen in the demo controls
  const d = new Date(), v = store.get('demoClock', '');
  if (/^\d\d:\d\d$/.test(v)) d.setHours(+v.slice(0, 2), +v.slice(3), 0, 0);
  return d;
}
function rdFmt(totalMin) {
  const m = ((Math.round(totalMin) % 1440) + 1440) % 1440, h = Math.floor(m / 60), mm = String(m % 60).padStart(2, '0');
  return `${((h + 11) % 12) + 1}:${mm} ${h < 12 ? 'am' : 'pm'}`;
}
const rdDur = m => { m = Math.max(0, Math.round(m)); const h = Math.floor(m / 60); return h ? (m % 60 ? `${h} h ${m % 60} min` : `${h} h`) : `${m} min`; };
function rdLegMin(km) {   // minutes to cover km from the café, slower inside the forest
  const gate = ROAD.stops.find(s => s.k === 'gate').km, a = Math.min(km, gate), b = Math.max(0, km - gate);
  return a / ROAD.speed.road * 60 + b / ROAD.speed.forest * 60;
}
function rdState(nowMin) {
  const close = ROAD.closeH * 60, open = ROAD.openH * 60, drive = rdLegMin(ROAD.stops.find(s => s.k === 'gate').km);
  if (nowMin >= close || nowMin < open) {
    const until = nowMin >= close ? 1440 - nowMin + open : open - nowMin;
    return { s: 'closed', until, drive, leaveBy: null };
  }
  const left = close - nowMin, slack = left - drive, leaveBy = close - drive - ROAD.buffer;
  const s = slack <= 0 ? 'missed' : slack <= ROAD.buffer ? 'now' : slack <= 90 ? 'soon' : 'ok';
  return { s, left, drive, leaveBy };
}
const RD_SVG = `<svg id="rd-svg" viewBox="0 0 300 72" aria-hidden="true">
  <path d="M24 46 H274" stroke="rgba(220,231,210,.5)" stroke-width="3" stroke-linecap="round" stroke-dasharray="7 6"/>
  <g id="rd-trees" fill="#6E9A5B">${[212, 228, 244, 260].map((x, i) => `<path d="M${x} ${i % 2 ? 38 : 34} l-7 12 h14z"/><path d="M${x} ${i % 2 ? 31 : 27} l-6 10 h12z"/>`).join('')}</g>
  <g id="rd-cafe"><path d="M13 46 V32 L24 22 L35 32 V46 Z" fill="#E3A536"/><rect x="21" y="36" width="6" height="10" fill="#1F3A2B"/></g>
  <g id="rd-fuel" fill="#A9C99A"><rect x="80" y="30" width="12" height="16" rx="2"/><path d="M94 34 h4 v8 a2 2 0 0 1 -4 0" fill="none" stroke="#A9C99A" stroke-width="2"/><rect x="82" y="33" width="8" height="4" fill="#1F3A2B"/></g>
  <g id="rd-gate"><rect x="168" y="26" width="4" height="22" rx="1" fill="#DCE7D2"/>
    <g id="rd-arm" style="transform-origin:170px 29px;transition:transform .7s cubic-bezier(.16,1,.3,1)"><rect x="170" y="27" width="30" height="4" rx="1" fill="#F2B8B0"/><rect x="178" y="27" width="4" height="4" fill="#fff"/><rect x="188" y="27" width="4" height="4" fill="#fff"/></g></g>
  <g id="rd-town" fill="#A9C99A"><rect x="268" y="34" width="8" height="12"/><rect x="278" y="28" width="9" height="18"/><rect x="289" y="36" width="7" height="10"/></g>
  <g id="rd-car" style="transform:translate(138px,34px)"><rect x="0" y="4" width="24" height="9" rx="3" fill="#DCE7D2"/><rect x="5" y="-2" width="12" height="8" rx="2" fill="#DCE7D2"/><circle cx="6" cy="13" r="2.8" fill="#111A14"/><circle cx="19" cy="13" r="2.8" fill="#111A14"/></g>
</svg>`;
function renderRoad(o, l) {
  const box = $('#road'); if (!box) return;
  if (!o || (l && l.status === 'paid')) { box.hidden = true; return; }
  const now = rdClock(), nowMin = rdMin(now), st = rdState(nowMin), kn = state.lang === 'kn';
  const stopEnd = o.budget ? rdMin(new Date(o.placedAt + o.budget * 60000)) : null;
  const key = [st.s, nowMin, state.lang, stopEnd, store.get('demoClock', '')].join('|');
  if (key === roadKey && !box.hidden) return; roadKey = key;
  box.hidden = false;
  if (!$('#rd-svg')) $('#rd-art').innerHTML = RD_SVG;
  $('#rd-h').textContent = t('Road ahead');
  $('#rd-chip').hidden = ROAD.confirmed; $('#rd-chip').textContent = t('Sample route · to be confirmed');
  $('#rd-route').textContent = kn ? ROAD.routeKn : ROAD.route;
  const close = rdFmt(ROAD.closeH * 60), open = rdFmt(ROAD.openH * 60);
  const T = {
    ok: [t('Forest gate is open'), t('Closes {c} · leave by {l} to clear it', { c: close, l: st.leaveBy != null ? rdFmt(st.leaveBy) : '' })],
    soon: [t('Gate closes in {d}', { d: rdDur(st.left) }), t('Leave by {l}', { l: st.leaveBy != null ? rdFmt(st.leaveBy) : '' })],
    now: [t('Leave now to reach the gate'), t('Closes {c}', { c: close })],
    missed: [t('You would reach the gate after it closes'), t('Closes {c}. Ask our team about your options.', { c: close })],
    closed: [t('Forest stretch is closed'), t('Reopens {o} · in {d}', { o: open, d: rdDur(st.until) })]
  }[st.s];
  const g = $('#rd-gate'); g.dataset.s = st.s; $('#rd-gate-t').textContent = T[0]; $('#rd-gate-s').textContent = T[1];
  const warn = $('#rd-stop');
  if (stopEnd != null && (st.s === 'ok' || st.s === 'soon') && st.leaveBy != null && stopEnd > st.leaveBy) { warn.hidden = false; warn.textContent = t('Your stop runs to {e}, past the {l} leave-by time.', { e: rdFmt(stopEnd), l: rdFmt(st.leaveBy) }); } else warn.hidden = true;
  $('#rd-list').innerHTML = `<li class="rd-h"><span>${t('If you leave now')}</span></li>` + ROAD.stops.map(s => `<li><span>${kn ? s.kn : s.n}</span><span class="num">${s.km} km · ${rdFmt(nowMin + rdLegMin(s.km))}</span></li>`).join('');
  $('#rd-note').hidden = ROAD.confirmed; $('#rd-note').textContent = t('Sample route and timings for the demo. The real route, forest-gate rule and closing hours are confirmed with the café before launch.');
  const arm = $('#rd-arm'), open_ = st.s === 'ok' || st.s === 'soon' || st.s === 'now';
  arm.style.transform = open_ ? 'rotate(-68deg)' : 'rotate(0deg)';
  const car = $('#rd-car');
  if (!roadSeen && car.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    car.animate([{ transform: 'translate(24px,34px)' }, { transform: 'translate(138px,34px)' }], { duration: 1700, easing: 'cubic-bezier(.16,1,.3,1)' });
    arm.animate([{ transform: 'rotate(0deg)' }, { transform: open_ ? 'rotate(-68deg)' : 'rotate(0deg)' }], { duration: 900, delay: 1100, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'backwards' });
  }
  roadSeen = true;
  $('#road').setAttribute('aria-label', `${t('Road ahead')}: ${T[0]}. ${T[1]}`);
}
