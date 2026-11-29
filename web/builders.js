/* Kaadu Café · "make it your way" builders (dosa, coffee, sandwich).
   Choices live in the item id (see KC.BUILDERS in core.js); this file draws the live picture and the option chips.
   Loaded before the page script: nothing here touches page globals until a function is called. */
const BKEYS = ['dosa', 'coffee', 'sandwich'];
const bsel = {};
let bCur = null, bShown = null;
const bCfg = k => KC.BUILDERS[k];
const bReduce = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const bName = x => (state.lang === 'kn' && x.kn) || x.n;
const bVegOk = x => !(state.veg && x.veg === false);
const SVGNS = 'http://www.w3.org/2000/svg';
function bAnim(el, frames, opts) { if (!el || bReduce() || !el.animate) return; el.animate(frames, Object.assign({ duration: 620, easing: 'cubic-bezier(.16,1,.3,1)' }, opts || {})); }
function bToggle(el, on, anim) {
  if (!el) return; const was = el.dataset.on === '1'; el.dataset.on = on ? '1' : '0';
  el.style.opacity = on ? 1 : 0; el.style.pointerEvents = 'none';
  if (on && !was && anim) bAnim(el, [{ opacity: 0, transform: 'scale(.6) translateY(-10px)' }, { opacity: 1, transform: 'none' }]);
}
function bDefault(key) { const o = {}; bCfg(key).groups.forEach(g => { o[g.k] = g.one ? (g.def || g.opts[0].k) : (g.def ? g.def.slice() : []); }); return o; }
function bClean(key, d) {
  const def = bDefault(key), out = {}; d = d || {};
  bCfg(key).groups.forEach(g => {
    if (g.one) { out[g.k] = g.opts.some(x => x.k === d[g.k] && bVegOk(x)) ? d[g.k] : (bVegOk(g.opts.find(x => x.k === def[g.k])) ? def[g.k] : g.opts.find(bVegOk).k); return; }
    const arr = Array.isArray(d[g.k]) ? d[g.k] : def[g.k], seen = [];
    arr.forEach(k => { const x = g.opts.find(y => y.k === k); if (x && bVegOk(x) && !seen.includes(k) && seen.length < g.max) seen.push(k); });
    out[g.k] = seen;
  });
  return out;
}
const bGet = key => (bsel[key] = bClean(key, bsel[key] || store.get('b_' + key, null)));
const bItem = key => KC.byId(KC.buildId(key, bGet(key)));
const bOn = (sel, g, k) => { const v = sel[g]; return Array.isArray(v) ? v.includes(k) : v === k; };

/* ───────── entry row on the menu ───────── */
const B_MINI = {
  dosa: '<svg class="tmini" viewBox="0 0 34 34" aria-hidden="true"><circle cx="17" cy="17" r="16" fill="#E3E8E4" stroke="#B7BFB9"/><rect x="5" y="12" width="24" height="9" rx="4.5" fill="#E0A54A" transform="rotate(-8 17 17)"/><circle cx="28" cy="16" r="3" fill="#F2D56B"/></svg>',
  coffee: '<svg class="tmini" viewBox="0 0 34 34" aria-hidden="true"><ellipse cx="17" cy="28" rx="13" ry="3" fill="#E3E8E4" stroke="#B7BFB9"/><path d="M7 11h18l-2 14q-.3 2-2.5 2h-9q-2.2 0-2.5-2z" fill="#F7F4EC" stroke="#B7BFB9"/><path d="M8.2 13h15.6l-.8 6H9z" fill="#6B3F22"/><path d="M25 14q6 0 5 5t-6 4" fill="none" stroke="#B7BFB9" stroke-width="2"/></svg>',
  sandwich: '<svg class="tmini" viewBox="0 0 34 34" aria-hidden="true"><rect x="5" y="22" width="24" height="6" rx="3" fill="#D9B77A"/><rect x="6" y="18" width="22" height="4" rx="1" fill="#F2C94C"/><rect x="6" y="15" width="22" height="3" rx="1.5" fill="#7FB069"/><path d="M5 15q0-9 12-9t12 9z" fill="#D9B77A"/></svg>'
};
function bCard(key) {
  const B = bCfg(key), base = B.groups.find(g => g.base), from = Math.min(...base.opts.map(x => x.p));
  return `<article class="cb-card tcard bcard"><div class="cb-top">${B_MINI[key]}<h3 class="item-name">${state.lang === 'kn' ? B.titleKn : B.title}</h3></div>
    <p class="cb-inc">${state.lang === 'kn' ? B.blurbKn : B.blurb}</p>
    <div class="item-foot"><span class="item-price num">${t('From {p}', { p: inr(from) })}</span><button type="button" class="btn-gold press" data-action="build" data-id="${key}" aria-label="${state.lang === 'kn' ? B.titleKn : B.title}">${t('Build')}</button></div></article>`;
}
function buildRow() {
  return `<section class="combos" aria-labelledby="mk-h"><div class="cb-head"><h2 class="sec-label" id="mk-h">${t('Make it your way')}</h2><span class="cb-note">${t('Build it and watch it come together')}</span></div><div class="cb-scroll">${BKEYS.map(bCard).join('')}</div></section>`;
}

/* ───────── screen ───────── */
function bOpen(key) { bCur = key; go('build'); }
function renderBuild() {
  if (!bCur) { show('menu'); return; }
  bMount(bCur);
}
function bMount(key) {
  const B = bCfg(key);
  $('#screen-build [data-title]').textContent = state.lang === 'kn' ? B.titleKn : B.title;
  bShown = null; bGet(key);
  $('#build-body').innerHTML = `<div class="bhead"><div class="bstage">${BSTAGE[key].svg()}</div><p class="thint" role="status" id="b-hint"></p></div>`
    + B.groups.map(g => `<fieldset class="bgrp"><legend>${t(g.label)}${g.many ? ` <span class="bnote">· ${t('up to {n}', { n: g.max })}</span>` : ''}</legend><div class="bchips">`
      + g.opts.filter(bVegOk).map(x => `<button type="button" class="bchip press" data-action="bpick" data-g="${g.k}" data-k="${x.k}" aria-pressed="false">${x.veg === false ? vegHTML(x) : ''}<span>${bName(x)}</span>${x.p ? `<span class="bp num">${g.base ? '' : '+'}${inr(x.p)}</span>` : ''}</button>`).join('') + `</div></fieldset>`).join('');
  $('#b-add').innerHTML = `<span>${t('Add to cart')}</span><span class="num" id="b-amt"></span>`;
  $('#b-add').style.gap = '10px';
  bUpdate(key, null, true);
}
function bUpdate(key, changed, first) {
  const B = bCfg(key), sel = bGet(key), it = bItem(key);
  B.groups.forEach(g => {
    const n = Array.isArray(sel[g.k]) ? sel[g.k].length : 0;
    $$(`.bchip[data-g="${g.k}"]`).forEach(c => {
      const on = bOn(sel, g.k, c.dataset.k); c.setAttribute('aria-pressed', String(on)); c.classList.toggle('on', on);
      if (g.many && !on && n >= g.max) c.setAttribute('aria-disabled', 'true'); else c.removeAttribute('aria-disabled');
    });
  });
  const svg = $('.bstage svg'); svg.setAttribute('aria-label', `${state.lang === 'kn' ? B.kn : B.name}: ${state.lang === 'kn' ? it.descKn : it.desc}`);
  BSTAGE[key].update(svg, sel, changed, first);
  $('#b-hint').textContent = waitText(it);
  bTween($('#b-amt'), it.price);
  store.set('b_' + key, sel);
}
function bTween(el, to) {
  const from = bShown == null ? to : bShown; bShown = to;
  if (from === to || bReduce()) { el.textContent = inr(to); return; }
  const t0 = performance.now(), D = 380;
  const step = now => { const p = Math.min(1, (now - t0) / D), e = 1 - Math.pow(1 - p, 4); el.textContent = inr(Math.round(from + (to - from) * e)); if (p < 1 && bShown === to) requestAnimationFrame(step); else el.textContent = inr(to); };
  requestAnimationFrame(step);
}
function bPick(g, k) {
  const key = bCur, G = bCfg(key).groups.find(x => x.k === g), sel = bGet(key), op = G.opts.find(x => x.k === k); if (!op) return;
  if (G.one) { if (sel[g] === k) return; sel[g] = k; }
  else {
    const i = sel[g].indexOf(k);
    if (i >= 0) sel[g].splice(i, 1);
    else { if (sel[g].length >= G.max) { say(t('Up to {n} only', { n: G.max })); return; } sel[g].push(k); }
  }
  bUpdate(key, g, false);
  say(`${bName(op)}. ${t('Total')} ${inr(bItem(key).price)}.`);
}
function bAdd(btn) { const it = bItem(bCur); flyToCart(btn); addItem(it.id); if (history.state && history.state.s === 'build') history.back(); else show('menu', true); }

/* ───────── stage helpers ───────── */
const svgEl = (tag, attrs, html) => { const e = document.createElementNS(SVGNS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (html != null) e.innerHTML = html; return e; };
const BSTAGE = {};

/* ───────── COFFEE ───────── */
const B_DRINKS = {
  filter: { c: '#8A5A36', m: 0, f: 0 }, americano: { c: '#3A2418', m: 0, f: 0 }, cappuccino: { c: '#5A3220', m: .38, mc: '#E9D5B8', f: 1 },
  latte: { c: '#5A3220', m: .55, mc: '#EAD9BF', f: .5 }, mocha: { c: '#4A2A1E', m: .32, mc: '#C79A7B', f: .3 }, cold: { c: '#5C3720', m: .35, mc: '#E9D5B8', f: 0, glass: true }, hotchoc: { c: '#4B2E22', m: .22, mc: '#D9B79C', f: 0 }
};
const B_MILKC = { oat: '#E4D3AB', almond: '#EBDCC6' };
BSTAGE.coffee = {
  svg: () => `<svg viewBox="0 -18 320 268" role="img" aria-label="" style="overflow:visible">
  <defs><clipPath id="bcc"><path d="M95 72 H225 L213 170 Q211 190 190 190 H130 Q109 190 107 170 Z"/></clipPath>
  <clipPath id="bgc"><path d="M106 42 H214 L204 185 Q203 192 196 192 H124 Q117 192 116 185 Z"/></clipPath></defs>
  <ellipse cx="160" cy="214" rx="118" ry="13" fill="#1F3A2B" opacity=".12"/>
  <g id="b-sugar"><rect x="272" y="204" width="12" height="12" rx="2" fill="#fff" stroke="#C9CFC6"/><rect x="287" y="204" width="12" height="12" rx="2" fill="#fff" stroke="#C9CFC6"/><rect x="279" y="191" width="12" height="12" rx="2" fill="#fff" stroke="#C9CFC6"/></g>
  <g id="b-shot"><path d="M38 186h28l-3 17q-1 5-6 5H47q-5 0-6-5z" fill="#F7F4EC" stroke="#C9CFC6"/><ellipse cx="52" cy="187" rx="14" ry="3.5" fill="#3A2418"/></g>
  <g id="b-nuts"><circle cx="138" cy="230" r="6" fill="#A9743F"/><circle cx="152" cy="233" r="6" fill="#B98350"/><circle cx="145" cy="223" r="6" fill="#9A6836"/></g>
  <g id="b-vanilla"><path d="M28 168 q10 -26 24 -40" stroke="#4A2E1C" stroke-width="5" stroke-linecap="round" fill="none"/><circle cx="53" cy="126" r="4" fill="#FFF8E1" stroke="#E5DFCF"/></g>
  <g id="b-cupg" style="transform-origin:160px 206px;transition:transform .6s cubic-bezier(.16,1,.3,1)">
    <g id="b-cup">
      <ellipse cx="160" cy="205" rx="96" ry="12" fill="#F4F1E8" stroke="#C9CFC6"/>
      <path d="M222 92 q44 2 38 38 q-6 30 -46 28" fill="none" stroke="#C9CFC6" stroke-width="14" stroke-linecap="round"/><path d="M222 92 q44 2 38 38 q-6 30 -46 28" fill="none" stroke="#F7F4EC" stroke-width="10" stroke-linecap="round"/>
      <path d="M95 72 H225 L213 170 Q211 190 190 190 H130 Q109 190 107 170 Z" fill="#F7F4EC" stroke="#C9CFC6" stroke-width="2"/>
      <g clip-path="url(#bcc)"><g id="b-liq" style="transform-box:fill-box;transform-origin:50% 100%"><rect id="b-coffee" x="90" y="76" width="140" height="116" fill="#5A3220"/><rect id="b-milk" x="90" y="76" width="140" height="0" fill="#E9D5B8"/></g></g>
      <ellipse cx="160" cy="72" rx="65" ry="9" fill="none" stroke="#C9CFC6" stroke-width="2"/>
      <ellipse id="b-surf" cx="160" cy="75" rx="60" ry="7" fill="#5A3220"/>
      <ellipse id="b-foam" cx="160" cy="74" rx="56" ry="6" fill="#F8F0E2"/>
    </g>
    <g id="b-glass">
      <ellipse cx="160" cy="205" rx="84" ry="10" fill="#F4F1E8" stroke="#C9CFC6"/>
      <g clip-path="url(#bgc)"><g id="b-gliq" style="transform-box:fill-box;transform-origin:50% 100%"><rect id="b-gcoffee" x="100" y="58" width="120" height="136" fill="#5C3720"/><rect id="b-gmilk" x="100" y="58" width="120" height="0" fill="#E9D5B8"/></g>
        <g id="b-ice"><rect x="122" y="62" width="26" height="26" rx="5" fill="#fff" opacity=".42" stroke="#fff" transform="rotate(-12 135 75)"/><rect x="152" y="66" width="26" height="26" rx="5" fill="#fff" opacity=".42" stroke="#fff" transform="rotate(10 165 79)"/><rect x="178" y="60" width="26" height="26" rx="5" fill="#fff" opacity=".42" stroke="#fff" transform="rotate(-6 191 73)"/></g></g>
      <path d="M106 42 H214 L204 185 Q203 192 196 192 H124 Q117 192 116 185 Z" fill="rgba(255,255,255,.12)" stroke="#B7BFB9" stroke-width="2"/>
      <path d="M176 10 L166 120" stroke="#E3A536" stroke-width="6" stroke-linecap="round"/>
    </g>
    <g id="b-top" style="transition:transform .5s cubic-bezier(.16,1,.3,1)">
      <g id="b-cream"><path d="M112 74 q-8 -22 22 -26 q6 -20 26 -14 q22 -6 28 14 q30 4 20 26 z" fill="#FFFDF6" stroke="#E5DFCF"/></g>
      <path id="b-dz1" d="M116 66 q11 -12 22 0 t22 0 t22 0 t22 0" fill="none" stroke="#D9893A" stroke-width="4" stroke-linecap="round"/>
      <path id="b-dz2" d="M120 74 q11 -12 22 0 t22 0 t22 0 t20 0" fill="none" stroke="#3B2216" stroke-width="4" stroke-linecap="round"/>
    </g>
  </g>
  <g class="steam" id="b-steam" fill="none" stroke="#9AA59E" stroke-width="4" stroke-linecap="round"><path d="M140 52 q-8 -12 0 -22 t0 -20"/><path d="M162 50 q-8 -12 0 -22 t0 -20"/><path d="M184 52 q-8 -12 0 -22 t0 -20"/></g>
  </svg>`,
  update(svg, sel, changed, first) {
    const $s = id => svg.querySelector('#' + id), d = B_DRINKS[sel.drink], glass = !!d.glass, anim = !first;
    const mc = B_MILKC[sel.milk] && d.m ? B_MILKC[sel.milk] : d.mc;
    $s('b-cup').style.opacity = glass ? 0 : 1; $s('b-glass').style.opacity = glass ? 1 : 0; $s('b-steam').style.opacity = glass ? 0 : 1;
    $s('b-cup').style.transition = $s('b-glass').style.transition = 'opacity .35s';
    $s('b-coffee').setAttribute('fill', d.c); $s('b-gcoffee').setAttribute('fill', d.c);
    $s('b-milk').setAttribute('height', Math.round(d.m * 114)); $s('b-milk').setAttribute('fill', mc || '#fff');
    $s('b-gmilk').setAttribute('height', Math.round(d.m * 136)); $s('b-gmilk').setAttribute('fill', mc || '#fff');
    $s('b-surf').setAttribute('fill', d.m ? mc : d.c);
    const foam = $s('b-foam'); foam.setAttribute('ry', 3 + d.f * 5); foam.setAttribute('cy', 75 - d.f * 2); foam.style.opacity = d.f && !glass ? 1 : 0;
    $s('b-ice').style.opacity = glass ? 1 : 0;
    $s('b-cupg').style.transform = `scale(${{ small: .86, regular: 1, large: 1.14 }[sel.size]})`;
    const n = { none: 0, less: 1, regular: 2, extra: 3 }[sel.sugar]; [...$s('b-sugar').children].forEach((c, i) => { const on = i < n; const was = c.dataset.on === '1'; c.dataset.on = on ? '1' : '0'; c.style.opacity = on ? 1 : 0; if (on && !was && anim) bAnim(c, [{ opacity: 0, transform: 'translateY(-14px)' }, { opacity: 1, transform: 'none' }], { duration: 480 }); });
    const ex = k => sel.extra.includes(k);
    bToggle($s('b-shot'), ex('shot'), anim); bToggle($s('b-nuts'), ex('hazelnut'), anim); bToggle($s('b-vanilla'), ex('vanilla'), anim);
    bToggle($s('b-cream'), ex('cream'), anim); bToggle($s('b-dz1'), ex('caramel'), anim); bToggle($s('b-dz2'), ex('choc'), anim);
    $s('b-top').style.transform = glass ? 'translateY(-26px)' : ex('cream') ? 'translateY(-4px)' : 'translateY(0)';
    $s('b-dz2').style.transform = ex('cream') ? 'translateY(-10px)' : 'none';
    if (anim && (changed === 'drink' || changed === 'milk')) { bAnim(glass ? $s('b-gliq') : $s('b-liq'), [{ transform: 'scaleY(.05)' }, { transform: 'scaleY(1)' }], { duration: 760 }); }
    if (first) { bAnim($s('b-liq'), [{ transform: 'scaleY(.05)' }, { transform: 'scaleY(1)' }], { duration: 900 }); }
  }
};

/* ───────── DOSA ───────── */
const B_SIDES = { coconut: { x: 100, y: 60, c: '#F1F3E4', fleck: '#8DB36B' }, sambar: { x: 160, y: 52, c: '#E0953A' }, tomato: { x: 220, y: 60, c: '#D8553E' }, podi: { x: 238, y: 206, c: '#8E2A1E', r: 15 } };
BSTAGE.dosa = {
  svg: () => `<svg viewBox="0 0 320 250" role="img" aria-label="" style="overflow:visible">
  <defs><radialGradient id="bpl" cx=".35" cy=".3" r=".9"><stop offset="0" stop-color="#F6F8F5"/><stop offset=".6" stop-color="#DBE0DC"/><stop offset="1" stop-color="#C2C9C4"/></radialGradient>
  <linearGradient id="bdg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#EBB85A"/><stop offset="1" stop-color="#C98F3C"/></linearGradient></defs>
  <ellipse cx="160" cy="135" rx="150" ry="102" fill="url(#bpl)" stroke="#B7BFB9" stroke-width="2"/><ellipse cx="160" cy="135" rx="132" ry="86" fill="none" stroke="rgba(31,58,43,.14)"/>
  <g id="b-sides">${Object.entries(B_SIDES).map(([k, s]) => `<g id="bs-${k}" data-k="${k}"><circle cx="${s.x}" cy="${s.y}" r="${(s.r || 22) + 3}" fill="#E8ECE8" stroke="#B7BFB9" stroke-width="1.5"/><circle class="in" cx="${s.x}" cy="${s.y}" r="${s.r || 22}" fill="${s.c}" style="transform-box:fill-box;transform-origin:center"/>${s.fleck ? `<circle cx="${s.x - 7}" cy="${s.y - 4}" r="2" fill="${s.fleck}"/><circle cx="${s.x + 6}" cy="${s.y + 5}" r="2" fill="${s.fleck}"/><circle cx="${s.x + 3}" cy="${s.y - 9}" r="1.6" fill="${s.fleck}"/>` : ''}</g>`).join('')}</g>
  <g transform="rotate(-8 160 136)"><g id="b-dosa" style="transform-box:fill-box;transform-origin:center">
    <g id="dz-roll"><rect x="48" y="108" width="224" height="56" rx="28" fill="url(#bdg)" stroke="#B9822F" stroke-width="1.5"/>
      <path d="M70 120 q60 -6 120 2 M80 138 q70 -6 150 2 M70 152 q70 -5 130 1" stroke="#B9822F" opacity=".45" fill="none" stroke-width="2" stroke-linecap="round"/>
      <ellipse cx="268" cy="136" rx="11" ry="27" fill="#C98F3C" stroke="#B9822F"/><ellipse id="dz-fillend" cx="270" cy="136" rx="7" ry="20" fill="#E5B53C"/><path id="dz-red" d="M262 124 q9 12 0 24" stroke="#B0332A" stroke-width="4" fill="none" stroke-linecap="round"/></g>
    <g id="dz-cone"><path d="M40 140 L276 80 Q292 76 292 94 L292 178 Q292 194 276 188 Z" fill="url(#bdg)" stroke="#B9822F" stroke-width="1.5" stroke-linejoin="round"/><path d="M70 138 L270 96 M80 148 L272 118 M92 156 L274 144" stroke="#B9822F" opacity=".4" stroke-width="2" fill="none" stroke-linecap="round"/></g>
    <g id="dz-disc"><circle cx="160" cy="135" r="88" fill="#DDA94E" stroke="#B9822F" stroke-width="1.5"/>${[[120,100],[160,92],[200,104],[100,135],[140,125],[182,130],[220,140],[118,165],[158,160],[198,170],[146,190],[176,188],[130,142],[204,118]].map(([x,y]) => `<circle cx="${x}" cy="${y}" r="${5 + (x + y) % 4}" fill="#F3DDB0" opacity=".8"/>`).join('')}</g>
    <g id="dz-set">${[[104,142],[160,124],[216,142]].map(([x,y]) => `<circle cx="${x}" cy="${y}" r="46" fill="#EBC47C" stroke="#C9923B" stroke-width="1.5"/>${[[-14,-10],[10,-16],[16,10],[-8,14],[0,0]].map(([a,b]) => `<circle cx="${x + a}" cy="${y + b}" r="3" fill="#C9923B" opacity=".6"/>`).join('')}`).join('')}</g>
  </g></g>
  <g id="b-tops">
    <g id="bt-cheese"><path d="M104 130 q6 -14 18 -4 q14 -6 12 10 q-8 12 -24 6z M150 138 q8 -12 22 -2 q12 -2 10 12 q-12 10 -28 0z M192 126 q8 -12 20 -2 q12 2 6 14 q-14 8 -24 -2z" fill="#F8E08A" stroke="#E5C45A"/></g>
    <g id="bt-paneer">${[[118,120],[152,142],[184,124],[206,146]].map(([x,y]) => `<rect x="${x}" y="${y}" width="13" height="13" rx="2" fill="#FBF4E3" stroke="#D9CFB2" transform="rotate(${x % 17} ${x + 6} ${y + 6})"/>`).join('')}</g>
    <g id="bt-palya">${[[108,138],[134,126],[158,142],[190,130],[214,142],[176,120]].map(([x,y]) => `<circle cx="${x}" cy="${y}" r="9" fill="#E9C24A" stroke="#C99C27"/>`).join('')}</g>
    <g id="bt-onion">${[[124,128],[148,146],[170,124],[196,142],[214,126]].map(([x,y]) => `<path d="M${x} ${y} q8 -10 16 0" fill="none" stroke="#C99BCB" stroke-width="3.5" stroke-linecap="round"/>`).join('')}</g>
    <g id="bt-egg"><ellipse cx="166" cy="134" rx="30" ry="22" fill="#fff" stroke="#E5DFCF"/><circle cx="166" cy="134" r="10" fill="#F2A62C"/></g>
    <g id="bf-butter"><g transform="rotate(-8 150 126)"><rect x="132" y="116" width="28" height="16" rx="3" fill="#F7E27A" stroke="#D8B94A"/><rect x="135" y="119" width="12" height="3" rx="1.5" fill="#FFF6BF"/></g></g>
    <g id="bf-gheef"><ellipse cx="160" cy="134" rx="100" ry="20" fill="#FFE9A0" opacity=".5"/><path d="M110 128 q25 -10 55 -4" stroke="#fff" stroke-width="3" opacity=".7" fill="none" stroke-linecap="round"/></g>
  </g></svg>`,
  update(svg, sel, changed, first) {
    const $s = id => svg.querySelector('#' + id), anim = !first, type = sel.type;
    const shape = { plain: 'roll', masala: 'roll', mysore: 'roll', ghee: 'cone', rava: 'disc', set: 'set' }[type];
    ['roll', 'cone', 'disc', 'set'].forEach(s => { const g = $s('dz-' + s), on = s === shape; g.style.opacity = on ? 1 : 0; g.style.transition = 'opacity .35s'; });
    $s('dz-fillend').style.opacity = type === 'masala' || type === 'mysore' ? 1 : 0; $s('dz-red').style.opacity = type === 'mysore' ? 1 : 0;
    if (anim && changed === 'type') bAnim($s('b-dosa'), [{ transform: 'scale(.55,.9)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 700 });
    if (first) bAnim($s('b-dosa'), [{ transform: 'scale(.55,.9)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 800 });
    ['cheese', 'paneer', 'palya', 'onion', 'egg'].forEach(k => bToggle($s('bt-' + k), sel.fill.includes(k), anim));
    bToggle($s('bf-butter'), sel.fat === 'butter', anim); bToggle($s('bf-gheef'), sel.fat === 'gheef', anim);
    Object.keys(B_SIDES).forEach(k => { const g = $s('bs-' + k), on = sel.side.includes(k), was = g.dataset.on === '1'; g.dataset.on = on ? '1' : '0'; g.style.opacity = on ? 1 : 0.0; g.style.transition = 'opacity .3s'; if (on && !was && anim) bAnim(g.querySelector('.in'), [{ transform: 'scale(.1)' }, { transform: 'none' }], { duration: 650 }); });
  }
};

/* ───────── SANDWICH ───────── */
const B_BREAD = { white: ['#D9B77A', '#F6E8C8'], brown: ['#8E5F36', '#C79A66'], multi: ['#9A6B3E', '#D2AA72'], sour: ['#B58A55', '#E8CFA0'] };
const B_XH = { cheese: 8, mayo: 7, jalapeno: 9, tomato: 9, lettuce: 11, onion: 8, olives: 8 };
function bBreadBot(sel) {
  const [cr, cm] = B_BREAD[sel.bread], tc = sel.style === 'toasted' ? '#A8672C' : cr;
  return `<rect x="62" y="-24" width="196" height="24" rx="10" fill="${tc}"/><rect x="68" y="-21" width="184" height="15" rx="7" fill="${cm}"/>`;
}
function bBreadTop(sel) {
  const [cr, cm] = B_BREAD[sel.bread], tc = sel.style === 'toasted' ? '#A8672C' : cr;
  return `<path d="M60 0 V-14 Q60 -38 110 -38 H210 Q260 -38 260 -14 V0 Z" fill="${tc}"/><path d="M68 -2 V-14 Q68 -31 112 -31 H208 Q252 -31 252 -14 V-2 Z" fill="${cm}" opacity=".0"/>`
    + (sel.bread === 'multi' ? [[100,-30],[130,-34],[165,-33],[198,-34],[226,-28],[84,-20],[240,-18]].map(([x,y]) => `<ellipse cx="${x}" cy="${y}" rx="3" ry="1.6" fill="#F6E8C8" transform="rotate(${x % 40} ${x} ${y})"/>`).join('') : '')
    + (sel.style === 'grilled' ? `<g stroke="#5A3A1E" stroke-width="3.5" opacity=".55" stroke-linecap="round"><path d="M96 -34 l-8 20"/><path d="M130 -36 l-8 24"/><path d="M164 -36 l-8 24"/><path d="M198 -36 l-8 24"/><path d="M232 -34 l-8 20"/></g>` : '');
}
function bFillLayer(f) {
  const base = { vegg: '#7FB069', cheesecorn: '#F2C94C', paneer: '#F4E8C8', chicken: '#B77A4A', egg: '#F6EFD2', pbb: '#C9976A' }[f];
  let inner = `<rect x="66" y="-30" width="188" height="30" rx="7" fill="${base}"/>`;
  if (f === 'vegg') inner += `<path d="M70 -20 q24 -8 48 0 t48 0 t48 0 t20 -2 V-12 H70z" fill="#E7873A"/><path d="M70 -8 q24 -7 48 0 t48 0 t48 0 t20 -2 V0 H70z" fill="#C8453A" opacity=".9"/>`;
  if (f === 'cheesecorn') inner += [[84,-16],[108,-8],[132,-20],[156,-10],[180,-22],[204,-12],[228,-18],[96,-24],[170,-4],[218,-4]].map(([x,y]) => `<circle cx="${x}" cy="${y}" r="5" fill="#FBE27A" stroke="#E0B53A"/>`).join('');
  if (f === 'paneer') inner += [[90,-14],[124,-18],[158,-12],[192,-18],[226,-14]].map(([x,y]) => `<rect x="${x - 10}" y="${y - 10}" width="20" height="20" rx="3" fill="#FBF4E3" stroke="#D9CFB2"/>`).join('') + `<path d="M76 -4 l6 -6 M150 -26 l6 5 M214 -6 l6 -6" stroke="#5E8A4C" stroke-width="3" stroke-linecap="round"/>`;
  if (f === 'chicken') inner += `<g stroke="#7A4A26" stroke-width="4" opacity=".6" stroke-linecap="round"><path d="M84 -22 l14 18"/><path d="M118 -24 l14 20"/><path d="M152 -24 l14 20"/><path d="M186 -24 l14 20"/><path d="M220 -22 l14 18"/></g>`;
  if (f === 'egg') inner += [[100,-15],[160,-15],[220,-15]].map(([x,y]) => `<ellipse cx="${x}" cy="${y}" rx="24" ry="11" fill="#fff" stroke="#E5DFCF"/><circle cx="${x}" cy="${y}" r="7" fill="#F2B632"/>`).join('');
  if (f === 'pbb') inner += [[92,-15],[128,-15],[164,-15],[200,-15],[234,-15]].map(([x,y]) => `<circle cx="${x}" cy="${y}" r="12" fill="#F4DD7A" stroke="#D9BC4A"/>`).join('');
  return inner;
}
function bExtraLayer(k) {
  switch (k) {
    case 'cheese': return `<path d="M62 0 V-8 H258 V0 L240 6 L222 0 L100 0 L80 6 Z" fill="#F6C945" stroke="#D9A82A"/>`;
    case 'mayo': return `<path d="M68 0 V-4 q16 -8 32 0 t32 0 t32 0 t32 0 t32 0 V0 Z" fill="#FFFDF4" stroke="#E5DFCF"/>`;
    case 'jalapeno': return [88,118,148,178,208,238].map((x, i) => `<circle cx="${x}" cy="${-5 - (i % 2)}" r="5.2" fill="#6FA34A" stroke="#4E7A33"/>`).join('');
    case 'tomato': return [92,132,172,212,244].map(x => `<ellipse cx="${x}" cy="-5" rx="19" ry="5.4" fill="#D9473A" stroke="#B2312A"/>`).join('');
    case 'lettuce': return `<path d="M62 0 q12 -14 24 0 t24 0 t24 0 t24 0 t24 0 t24 0 t24 0 t24 0 V0 Z" fill="#8CC063" stroke="#5E9A3F"/>`;
    case 'onion': return [86,126,166,206,244].map(x => `<ellipse cx="${x}" cy="-5" rx="17" ry="5" fill="none" stroke="#C99BCB" stroke-width="3"/>`).join('');
    case 'olives': return [90,122,154,186,218,246].map(x => `<circle cx="${x}" cy="-5" r="5.4" fill="#3C3A2E"/><circle cx="${x}" cy="-5" r="1.8" fill="#9A9A7A"/>`).join('');
  }
  return '';
}
BSTAGE.sandwich = {
  svg: () => `<svg viewBox="0 64 320 172" role="img" aria-label="" style="overflow:visible">
  <ellipse cx="160" cy="214" rx="130" ry="13" fill="#DDE2DE" stroke="#B7BFB9"/><ellipse cx="160" cy="210" rx="128" ry="12" fill="#F1F4F1"/>
  <g id="b-layers"></g></svg>`,
  update(svg, sel, changed, first) {
    const host = svg.querySelector('#b-layers'), lay = svg._lay || (svg._lay = {}), anim = !first;
    const want = [['bot', bBreadBot(sel), 24], ['fill', bFillLayer(sel.filling), 30],
      ...bCfg('sandwich').groups.find(g => g.k === 'extra').opts.filter(o => sel.extra.includes(o.k)).map(o => ['x-' + o.k, bExtraLayer(o.k), B_XH[o.k]]), ['top', bBreadTop(sel), 38]];
    const keys = want.map(w => w[0]);
    Object.keys(lay).forEach(k => { if (!keys.includes(k)) { const g = lay[k]; delete lay[k]; if (anim && !bReduce() && g.animate) { g.firstChild.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-40px)' }], { duration: 260, easing: 'ease-out' }).onfinish = () => g.remove(); } else g.remove(); } });
    let y = 205, order = 0;
    want.forEach(([k, html, h]) => {
      let g = lay[k], isNew = false;
      if (!g) { g = svgEl('g', { 'data-l': k }); g.style.transition = 'transform .55s cubic-bezier(.16,1,.3,1)'; g.appendChild(svgEl('g', {})); lay[k] = g; host.appendChild(g); isNew = true; g.style.transform = `translateY(${y}px)`; }
      g.firstChild.innerHTML = html;
      g.style.transform = `translateY(${y}px)`;
      if (isNew && anim) bAnim(g.firstChild, [{ opacity: 0, transform: 'translateY(-90px)' }, { opacity: 1, transform: 'none' }], { duration: 640 });
      if (isNew && first) bAnim(g.firstChild, [{ opacity: 0, transform: 'translateY(-60px)' }, { opacity: 1, transform: 'none' }], { duration: 640, delay: order * 90, fill: 'backwards' });
      y -= (h - 2); order++;
    });
  }
};
