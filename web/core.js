/* Kaadu core: the stand-in backend shared by the customer app and the staff screen.
   Everything lives in localStorage + BroadcastChannel, so both apps work live in the same browser.
   Every function here maps to a future API call (see build plan): the apps never touch the data directly. */
(function () {
  const KEY = 'kaadu.db';
  // storage can be blocked in some embedded viewers: fall back to memory so the app still runs (single window only)
  const REMOTE = !!window.KC_REMOTE;   // served by the real backend: the data lives on the server, this page only keeps a mirror in memory
  const mem = {};
  const LS = { get(k) { if (REMOTE) return mem[k] || null; try { return localStorage.getItem(k); } catch (e) { return mem[k] || null; } }, set(k, v) { if (REMOTE) { mem[k] = v; return; } try { localStorage.setItem(k, v); } catch (e) { mem[k] = v; } } };
    const ALERT = { unacked: 3, unserved: 3, call: 2, clearing: 4 };   // minutes before staff are nudged
  const DRIVER_FREE_AT = 15;     // group size that earns a free driver meal; 30+ earns two (driver + cleaner)

  const CATS = { si: 'South Indian', meals: 'Meals & rice', bev: 'Beverages', snack: 'Snacks', dessert: 'Desserts', pack: 'Made by us · to go', combo: 'Combos' };
  // prep = minutes of one station's time; eat = minutes to eat. Placeholders until the real highway menu arrives.
  const MENU = [
    { id:'idli',       name:'Idli Sambar',        desc:'2 soft rice cakes with sambar & 2 chutneys',        price:80,  cat:'si',     veg:true, prep:4, eat:10 },
    { id:'vada',       name:'Medu Vada',          desc:'2 crispy vadas with sambar & coconut chutney',      price:70,  cat:'si',     veg:true, prep:5, eat:8 },
    { id:'masala',     name:'Masala Dosa',        desc:'Crispy dosa with spiced potato filling & chutneys', price:110, cat:'si',     veg:true, prep:8, eat:12 },
    { id:'ghee',       name:'Ghee Roast Dosa',    desc:'Rich, crisp and golden',                            price:120, cat:'si',     veg:true, prep:8, eat:12 },
    { id:'eggdosa',    name:'Egg Dosa',           desc:'Crisp dosa with a spiced egg spread',               price:120, cat:'si',     veg:false, prep:8, eat:12 },
    { id:'benne',      name:'Benne Dosa',         desc:'Butter dosa, golden and crisp, Davangere style',    price:120, cat:'si',     veg:true, prep:8, eat:12 },
    { id:'pongal',     name:'Ven Pongal',         desc:'Soft rice & moong dal, ghee, pepper & cashews',     price:90,  cat:'si',     veg:true, prep:5, eat:10 },
    { id:'mysore',     name:'Mysore Masala Dosa', desc:'Spicy red chutney inside, potato masala',           price:130, cat:'si',     veg:true, prep:9, eat:12 },
    { id:'idlighee',   name:'Ghee Podi Idli',     desc:'3 idlis tossed in gunpowder podi & ghee',           price:100, cat:'si',     veg:true, prep:5, eat:10 },
    { id:'minimeals',  name:'Mini Meals',         desc:'Rice, sambar, rasam, 2 curries, curd, payasam',     price:150, cat:'meals',  veg:true, prep:6, eat:20 },
    { id:'lemonrice',  name:'Lemon Rice',         desc:'Tempered with peanuts & curry leaves',              price:90,  cat:'meals',  veg:true, prep:4, eat:10 },
    { id:'vbiryani',   name:'Veg Biryani',        desc:'Slow-cooked with raita',                            price:160, cat:'meals',  veg:true, prep:12, eat:18 },
    { id:'parotta',    name:'Parotta Kurma',      desc:'2 flaky parottas with veg kurma',                   price:110, cat:'meals',  veg:true, prep:9, eat:14 },
    { id:'chickbiryani', name:'Chicken Biryani',  desc:'Slow-cooked, with raita',                           price:190, cat:'meals',  veg:false, prep:12, eat:18 },
    { id:'coffee',     name:'Filter Coffee',      desc:'Tumbler-style south Indian filter kaapi',           price:50,  cat:'bev',    veg:true, prep:2, eat:5 },
    { id:'coldcoffee', name:'Cold Coffee',        desc:'Rich & creamy, house blend',                        price:170, cat:'bev',    veg:true, prep:4, eat:8 },
    { id:'masalatea',  name:'Masala Tea',         desc:'Ginger, cardamom, tulsi, forest blend',             price:50,  cat:'bev',    veg:true, prep:2, eat:5 },
    { id:'lemon',      name:'Fresh Lime Soda',    desc:'Sweet or salted, with mint',                        price:70,  cat:'bev',    veg:true, prep:2, eat:5 },
    { id:'coconut',    name:'Tender Coconut',     desc:'Fresh from the grove',                              price:90,  cat:'bev',    veg:true, prep:1, eat:5 },
    { id:'sandwich',   name:'Veg Club Sandwich',  desc:'3-layer, grilled, with chips',                      price:140, cat:'snack',  veg:true, prep:7, eat:10 },
    { id:'cutlet',     name:'Veg Cutlet',         desc:'Spiced potato & peas, 2 pcs with mint chutney',     price:110, cat:'snack',  veg:true, prep:6, eat:8 },
    { id:'chickcutlet', name:'Chicken Cutlet',    desc:'Crumb-fried, 2 pcs with mint chutney',              price:130, cat:'snack',  veg:false, prep:7, eat:8 },
    { id:'gulab',      name:'Gulab Jamun',        desc:'2 pcs, warm, served with ice cream',                price:100, cat:'dessert',veg:true, prep:2, eat:5 },
    { id:'halwa',      name:'Kesari Bhath',       desc:'Rava halwa, saffron, cashews & raisins',            price:80,  cat:'dessert',veg:true, prep:2, eat:5 },
    // packaged in Dhanya's processing unit; stock and expiry come from the supply link
    { id:'chips',      name:'Banana Chips 200 g', desc:'Sun-fried in coconut oil · made by us',             price:120, cat:'pack',   veg:true, prep:0, eat:0, pack:true },
    { id:'jackfruit',  name:'Jackfruit Halwa 250 g', desc:'Small-batch, ghee-rich · made by us',            price:220, cat:'pack',   veg:true, prep:0, eat:0, pack:true },
    { id:'pickle',     name:'Mango Pickle 300 g', desc:'Stone-ground spices · made by us',                  price:160, cat:'pack',   veg:true, prep:0, eat:0, pack:true },
  ];

  // Allergen and spice info. PLACEHOLDERS: the kitchen must confirm every line before this goes live.
  // a = allergens (dairy, nuts, gluten, peanuts), s = spice level 0 (mild) to 3 (hot)
  const INFO = {
    idli:{a:[],s:1}, vada:{a:[],s:1}, masala:{a:['dairy'],s:2}, ghee:{a:['dairy'],s:1}, benne:{a:['dairy'],s:0}, pongal:{a:['dairy','nuts'],s:1},
    mysore:{a:['dairy'],s:3}, idlighee:{a:['dairy','peanuts'],s:2}, minimeals:{a:['dairy','nuts','gluten'],s:2}, lemonrice:{a:['peanuts'],s:1},
    vbiryani:{a:['dairy','nuts'],s:2}, parotta:{a:['gluten','dairy'],s:2}, coffee:{a:['dairy'],s:0}, coldcoffee:{a:['dairy'],s:0}, masalatea:{a:['dairy'],s:1},
    lemon:{a:[],s:0}, coconut:{a:[],s:0}, sandwich:{a:['gluten','dairy'],s:1}, cutlet:{a:['gluten'],s:2}, gulab:{a:['dairy','gluten','nuts'],s:0},
    eggdosa:{a:['egg','dairy'],s:1}, chickbiryani:{a:['dairy','nuts'],s:2}, chickcutlet:{a:['gluten','egg'],s:2},
    halwa:{a:['dairy','nuts','gluten'],s:0}, chips:{a:[],s:1}, jackfruit:{a:['dairy','nuts'],s:0}, pickle:{a:[],s:3}
  };
  const ALLERGEN_NAMES = { egg: 'Egg', dairy: 'Dairy', nuts: 'Nuts', gluten: 'Gluten', peanuts: 'Peanuts' };
  MENU.forEach(m => { const i = INFO[m.id] || { a: [], s: 0 }; m.allergens = i.a; m.spice = i.s; });
  // Owner-set badges. PLACEHOLDERS: later "popular" can be computed from real sales.
  ['masala','idli','coffee','minimeals'].forEach(id => { MENU.find(m => m.id === id).pop = true; });
  ['mysore','benne','halwa'].forEach(id => { MENU.find(m => m.id === id).chef = true; });
  // Combos: a priced bundle that goes to the kitchen as one line. PLACEHOLDER prices and discounts.
  [ { id:'cb1', name:'Quick Breakfast',       inc:['idli','coffee'],                price:120, prep:5, eat:12 },
    { id:'cb2', name:'Dosa & Filter Coffee',  inc:['masala','coffee'],              price:145, prep:8, eat:14 },
    { id:'cb3', name:'Highway Meal',          inc:['minimeals','lemon','halwa'],    price:260, prep:6, eat:22 },
    { id:'cb4', name:'Tea-time Snack',        inc:['cutlet','masalatea'],           price:140, prep:6, eat:9 } ].forEach(c => {
    const parts = c.inc.map(id => MENU.find(m => m.id === id));
    MENU.push({ id:c.id, name:c.name, desc:parts.map(p => p.name).join(' + '), price:c.price, cat:'combo', veg:parts.every(p => p.veg !== false),
      prep:c.prep, eat:c.eat, includes:c.inc, was:parts.reduce((s, p) => s + p.price, 0), pop:c.id === 'cb3',
      allergens:[...new Set(parts.flatMap(p => p.allergens))], spice:Math.max(...parts.map(p => p.spice)) });
  });
  // Kannada names. PLACEHOLDERS: a Kannada speaker should check every line before launch.
  const KN = { idli:'ಇಡ್ಲಿ ಸಾಂಬಾರ್', vada:'ಮೆದು ವಡೆ', masala:'ಮಸಾಲೆ ದೋಸೆ', ghee:'ತುಪ್ಪದ ರೋಸ್ಟ್ ದೋಸೆ', eggdosa:'ಮೊಟ್ಟೆ ದೋಸೆ', benne:'ಬೆಣ್ಣೆ ದೋಸೆ', pongal:'ವೆನ್ ಪೊಂಗಲ್', mysore:'ಮೈಸೂರು ಮಸಾಲೆ ದೋಸೆ', idlighee:'ತುಪ್ಪ ಪೊಡಿ ಇಡ್ಲಿ',
    minimeals:'ಮಿನಿ ಮೀಲ್ಸ್', lemonrice:'ನಿಂಬೆ ಚಿತ್ರಾನ್ನ', vbiryani:'ವೆಜ್ ಬಿರಿಯಾನಿ', parotta:'ಪರೋಟ ಕುರ್ಮ', chickbiryani:'ಚಿಕನ್ ಬಿರಿಯಾನಿ', coffee:'ಫಿಲ್ಟರ್ ಕಾಫಿ', coldcoffee:'ಕೋಲ್ಡ್ ಕಾಫಿ', masalatea:'ಮಸಾಲೆ ಚಹಾ', lemon:'ನಿಂಬೆ ಸೋಡಾ', coconut:'ಎಳನೀರು',
    sandwich:'ವೆಜ್ ಕ್ಲಬ್ ಸ್ಯಾಂಡ್‌ವಿಚ್', cutlet:'ವೆಜ್ ಕಟ್ಲೆಟ್', chickcutlet:'ಚಿಕನ್ ಕಟ್ಲೆಟ್', gulab:'ಗುಲಾಬ್ ಜಾಮೂನ್', halwa:'ಕೇಸರಿ ಬಾತ್', chips:'ಬಾಳೆಕಾಯಿ ಚಿಪ್ಸ್ 200 ಗ್ರಾಂ', jackfruit:'ಹಲಸಿನ ಹಲ್ವಾ 250 ಗ್ರಾಂ', pickle:'ಮಾವಿನ ಉಪ್ಪಿನಕಾಯಿ 300 ಗ್ರಾಂ',
    cb1:'ಬೆಳಗಿನ ಕಾಂಬೋ', cb2:'ದೋಸೆ ಮತ್ತು ಕಾಫಿ', cb3:'ಹೈವೇ ಊಟ', cb4:'ಟೀ ಟೈಮ್ ಸ್ನ್ಯಾಕ್' };
  MENU.forEach(m => { m.kn = KN[m.id] || m.name; });
  const SETS = [   // group sets cooked in batches
    { id:'gs1', name:'Idli · Vada · Coffee set', desc:'2 idli, 1 vada, filter coffee', price:140, prep:5, eat:12 },
    { id:'gs2', name:'Dosa & Coffee set',        desc:'Masala dosa, filter coffee',    price:150, prep:8, eat:14 },
    { id:'gs3', name:'Mini Meals set',           desc:'Full meals plate',              price:150, prep:6, eat:20 },
  ];
  const TABLES = ['T01','T02','T03','T04','T05','T06','T07','T08'];
  const BAYS = ['P1','P2','P3','P4','P5','P6'];

  // ── build-your-own thali: the plate is described by its id, so every screen can price and read it ──
  // id form: thali_<base>_<katori>-<katori>..._<sweet|none>_<side|none>   (all prices are placeholders)
  const THALI = {
    basePrice: 60, maxKatori: 4,
    base: [ { k:'rice', n:'Steamed rice', add:0, kn:'ಅನ್ನ' }, { k:'mudde', n:'Ragi mudde', add:10, kn:'ರಾಗಿ ಮುದ್ದೆ' }, { k:'rotti', n:'Jolada rotti (2)', add:20, kn:'ಜೋಳದ ರೊಟ್ಟಿ' }, { k:'chapati', n:'Chapati (2)', add:10, kn:'ಚಪಾತಿ' } ],
    katori: [ { k:'sambar', n:'Sambar', p:20, kn:'ಸಾಂಬಾರ್' }, { k:'rasam', n:'Rasam', p:15, kn:'ರಸಂ' }, { k:'dal', n:'Dal tadka', p:30, kn:'ದಾಲ್ ತಡ್ಕಾ' }, { k:'kurma', n:'Veg kurma', p:35, kn:'ವೆಜ್ ಕುರ್ಮಾ' },
              { k:'palya', n:'Seasonal palya', p:30, kn:'ಪಲ್ಯ' }, { k:'gojju', n:'Gojju', p:30, kn:'ಗೊಜ್ಜು' }, { k:'curd', n:'Curd', p:20, kn:'ಮೊಸರು' },
              { k:'chickcurry', n:'Chicken curry', p:70, veg:false, kn:'ಚಿಕನ್ ಕರಿ' }, { k:'eggcurry', n:'Egg curry', p:45, veg:false, kn:'ಮೊಟ್ಟೆ ಕರಿ' } ],
    sweet: [ { k:'payasam', n:'Payasam', p:30, kn:'ಪಾಯಸ' }, { k:'kesari', n:'Kesari bhath', p:30, kn:'ಕೇಸರಿ ಬಾತ್' }, { k:'holige', n:'Holige', p:40, kn:'ಹೋಳಿಗೆ' } ],
    side: [ { k:'papad', n:'Papad', p:10, kn:'ಹಪ್ಪಳ' }, { k:'pickle', n:'Pickle', p:5, kn:'ಉಪ್ಪಿನಕಾಯಿ' }, { k:'buttermilk', n:'Buttermilk', p:20, kn:'ಮಜ್ಜಿಗೆ' } ]
  };
  const thaliId = s => ['thali', s.base, (s.k || []).filter(Boolean).sort((a, b) => THALI.katori.findIndex(x => x.k === a) - THALI.katori.findIndex(x => x.k === b)).join('-') || 'none', s.sweet || 'none', s.side || 'none'].join('_');
  function thaliItem(id) {
    const p = String(id).split('_'); if (p[0] !== 'thali' || p.length !== 5) return undefined;
    const base = THALI.base.find(x => x.k === p[1]); if (!base) return undefined;
    const ks = p[2] === 'none' ? [] : p[2].split('-'); if (ks.length > THALI.maxKatori || new Set(ks).size !== ks.length) return undefined;
    const kat = ks.map(k => THALI.katori.find(x => x.k === k)); if (kat.some(x => !x)) return undefined;
    const sw = p[3] === 'none' ? null : THALI.sweet.find(x => x.k === p[3]); if (p[3] !== 'none' && !sw) return undefined;
    const sd = p[4] === 'none' ? null : THALI.side.find(x => x.k === p[4]); if (p[4] !== 'none' && !sd) return undefined;
    const parts = [base, ...kat, ...(sw ? [sw] : []), ...(sd ? [sd] : [])];
    return { id, thali: true, custom: true, name: 'Your Thali', kn: 'ನಿಮ್ಮ ಥಾಲಿ', desc: parts.map(x => x.n).join(' · '), descKn: parts.map(x => x.kn).join(' · '), parts: parts.map(x => x.k),
      price: THALI.basePrice + base.add + kat.reduce((s, x) => s + x.p, 0) + (sw ? sw.p : 0) + (sd ? sd.p : 0), cat: 'meals', veg: parts.every(x => x.veg !== false), prep: 5 + kat.length + (sw ? 1 : 0), eat: 20 };
  }

  // ── "make it your way" builders: dosa, coffee, sandwich. The id carries the choices, so every screen can read and price it. ──
  // id form: bld_<builder>_<group1>_<group2>...   a group is one option key, or several joined by "-", or "none".  All dishes and prices are placeholders.
  const o = (k, n, kn, p, veg) => veg === false ? { k, n, kn, p, veg: false } : { k, n, kn, p };
  const BUILDERS = {
    dosa: { name: 'Your Dosa', kn: 'ನಿಮ್ಮ ದೋಸೆ', title: 'Build your dosa', titleKn: 'ನಿಮ್ಮ ದೋಸೆ ಮಾಡಿ', blurb: 'Pick the dosa, what goes inside, and what comes with it.', blurbKn: 'ದೋಸೆ, ಒಳಗೆ ಏನು, ಜೊತೆಗೆ ಏನು ಆರಿಸಿ.', cat: 'si', prep: 6, eat: 12, groups: [
      { k: 'type', label: 'The dosa', one: true, base: true, def: 'masala', opts: [ o('plain', 'Plain dosa', 'ಸಾದಾ ದೋಸೆ', 60), o('masala', 'Masala dosa', 'ಮಸಾಲೆ ದೋಸೆ', 90), o('mysore', 'Mysore masala', 'ಮೈಸೂರು ಮಸಾಲೆ', 110), o('ghee', 'Ghee roast', 'ತುಪ್ಪದ ರೋಸ್ಟ್', 100), o('rava', 'Rava dosa', 'ರವಾ ದೋಸೆ', 95), o('set', 'Set dosa (3)', 'ಸೆಟ್ ದೋಸೆ (3)', 80) ] },
      { k: 'fill', label: 'Add inside', many: true, max: 2, opts: [ o('cheese', 'Cheese', 'ಚೀಸ್', 30), o('paneer', 'Paneer', 'ಪನೀರ್', 40), o('palya', 'Extra potato palya', 'ಹೆಚ್ಚು ಆಲೂ ಪಲ್ಯ', 20), o('onion', 'Onion', 'ಈರುಳ್ಳಿ', 10), o('egg', 'Egg', 'ಮೊಟ್ಟೆ', 25, false) ] },
      { k: 'side', label: 'Served with', many: true, max: 3, def: ['coconut', 'sambar'], opts: [ o('coconut', 'Coconut chutney', 'ತೆಂಗಿನ ಚಟ್ನಿ', 0), o('tomato', 'Tomato chutney', 'ಟೊಮೆಟೊ ಚಟ್ನಿ', 0), o('sambar', 'Sambar', 'ಸಾಂಬಾರ್', 0), o('podi', 'Gunpowder podi', 'ಖಾರದ ಪುಡಿ', 5) ] },
      { k: 'fat', label: 'Finish', one: true, opts: [ o('asis', 'As it comes', 'ಹಾಗೇ', 0), o('butter', 'Butter', 'ಬೆಣ್ಣೆ', 15), o('gheef', 'Ghee', 'ತುಪ್ಪ', 20) ] } ] },
    coffee: { name: 'Your Coffee', kn: 'ನಿಮ್ಮ ಕಾಫಿ', title: 'Make your coffee', titleKn: 'ನಿಮ್ಮ ಕಾಫಿ ಮಾಡಿ', blurb: 'Choose the drink, size, milk and sweetness.', blurbKn: 'ಪಾನೀಯ, ಗಾತ್ರ, ಹಾಲು, ಸಿಹಿ ಆರಿಸಿ.', cat: 'bev', prep: 3, eat: 8, groups: [
      { k: 'drink', label: 'The drink', one: true, base: true, def: 'cappuccino', opts: [ o('filter', 'Filter coffee', 'ಫಿಲ್ಟರ್ ಕಾಫಿ', 40), o('americano', 'Americano', 'ಅಮೆರಿಕಾನೋ', 70), o('cappuccino', 'Cappuccino', 'ಕ್ಯಾಪುಚಿನೋ', 90), o('latte', 'Latte', 'ಲಾಟೆ', 100), o('mocha', 'Mocha', 'ಮೋಕಾ', 120), o('cold', 'Cold coffee', 'ಕೋಲ್ಡ್ ಕಾಫಿ', 110), o('hotchoc', 'Hot chocolate', 'ಹಾಟ್ ಚಾಕೊಲೇಟ್', 110) ] },
      { k: 'size', label: 'Size', one: true, def: 'regular', opts: [ o('small', 'Small', 'ಸಣ್ಣ', 0), o('regular', 'Regular', 'ಮಧ್ಯಮ', 20), o('large', 'Large', 'ದೊಡ್ಡ', 40) ] },
      { k: 'milk', label: 'Milk', one: true, opts: [ o('full', 'Full cream', 'ಪೂರ್ಣ ಹಾಲು', 0), o('toned', 'Toned', 'ಟೋನ್ಡ್', 0), o('oat', 'Oat', 'ಓಟ್', 30), o('almond', 'Almond', 'ಬಾದಾಮಿ', 30) ] },
      { k: 'sugar', label: 'Sugar', one: true, def: 'regular', opts: [ o('none', 'No sugar', 'ಸಕ್ಕರೆ ಬೇಡ', 0), o('less', 'Less', 'ಕಡಿಮೆ', 0), o('regular', 'Regular', 'ಸಾಮಾನ್ಯ', 0), o('extra', 'Extra', 'ಹೆಚ್ಚು', 0) ] },
      { k: 'extra', label: 'Extras', many: true, max: 3, opts: [ o('shot', 'Extra shot', 'ಹೆಚ್ಚು ಶಾಟ್', 30), o('vanilla', 'Vanilla', 'ವೆನಿಲ್ಲಾ', 20), o('caramel', 'Caramel', 'ಕ್ಯಾರಮೆಲ್', 20), o('hazelnut', 'Hazelnut', 'ಹ್ಯಾಝಲ್‌ನಟ್', 20), o('cream', 'Whipped cream', 'ಕ್ರೀಮ್', 20), o('choc', 'Chocolate drizzle', 'ಚಾಕೊಲೇಟ್', 15) ] } ] },
    sandwich: { name: 'Your Sandwich', kn: 'ನಿಮ್ಮ ಸ್ಯಾಂಡ್‌ವಿಚ್', title: 'Stack your sandwich', titleKn: 'ನಿಮ್ಮ ಸ್ಯಾಂಡ್‌ವಿಚ್ ಮಾಡಿ', blurb: 'Pick the bread and filling, then stack on extras.', blurbKn: 'ಬ್ರೆಡ್, ಫಿಲ್ಲಿಂಗ್ ಆರಿಸಿ, ಹೆಚ್ಚುವರಿ ಸೇರಿಸಿ.', cat: 'snack', prep: 6, eat: 10, groups: [
      { k: 'bread', label: 'Bread', one: true, opts: [ o('white', 'White', 'ಬಿಳಿ', 0), o('brown', 'Brown', 'ಬ್ರೌನ್', 5), o('multi', 'Multigrain', 'ಮಲ್ಟಿಗ್ರೇನ್', 10), o('sour', 'Sourdough', 'ಸೋರ್‌ಡೋ', 25) ] },
      { k: 'filling', label: 'Filling', one: true, base: true, def: 'cheesecorn', opts: [ o('vegg', 'Grilled veg', 'ಗ್ರಿಲ್ಡ್ ತರಕಾರಿ', 60), o('cheesecorn', 'Cheese corn', 'ಚೀಸ್ ಕಾರ್ನ್', 70), o('paneer', 'Paneer tikka', 'ಪನೀರ್ ಟಿಕ್ಕಾ', 90), o('pbb', 'Peanut butter banana', 'ಪೀನಟ್ ಬಟರ್ ಬಾಳೆ', 60), o('egg', 'Egg mayo', 'ಮೊಟ್ಟೆ ಮೇಯೊ', 70, false), o('chicken', 'Chicken', 'ಚಿಕನ್', 100, false) ] },
      { k: 'extra', label: 'Stack on', many: true, max: 3, opts: [ o('cheese', 'Cheese slice', 'ಚೀಸ್ ಸ್ಲೈಸ್', 20), o('mayo', 'Mayo', 'ಮೇಯೊ', 10), o('jalapeno', 'Jalapeño', 'ಜಲಪೆನೋ', 10), o('tomato', 'Tomato', 'ಟೊಮೆಟೊ', 5), o('lettuce', 'Lettuce', 'ಲೆಟ್ಯೂಸ್', 5), o('onion', 'Onion rings', 'ಈರುಳ್ಳಿ', 5), o('olives', 'Olives', 'ಆಲಿವ್', 15) ] },
      { k: 'style', label: 'Style', one: true, opts: [ o('grilled', 'Grilled', 'ಗ್ರಿಲ್ಡ್', 0), o('toasted', 'Toasted', 'ಟೋಸ್ಟೆಡ್', 0), o('cold', 'Cold', 'ತಣ್ಣಗೆ', 0) ] } ] }
  };
  const buildSel = (key, sel) => BUILDERS[key].groups.map(g => g.one ? (sel[g.k] || 'none') : ((sel[g.k] || []).slice().sort((a, b) => g.opts.findIndex(x => x.k === a) - g.opts.findIndex(x => x.k === b)).join('-') || 'none'));
  const buildId = (key, sel) => ['bld', key, ...buildSel(key, sel)].join('_');
  function buildItem(id) {
    const p = String(id).split('_'); if (p[0] !== 'bld' || !BUILDERS[p[1]]) return undefined;
    const B = BUILDERS[p[1]]; if (p.length !== 2 + B.groups.length) return undefined;
    const picked = [];
    for (let i = 0; i < B.groups.length; i++) {
      const g = B.groups[i], v = p[2 + i], ks = v === 'none' ? [] : v.split('-');
      if (g.one && ks.length !== 1) return undefined;
      if (g.many && (ks.length > g.max || new Set(ks).size !== ks.length)) return undefined;
      for (const k of ks) { const op = g.opts.find(x => x.k === k); if (!op) return undefined; picked.push(op); }
    }
    const extras = B.groups.filter(g => g.many).reduce((n, g) => n + p[2 + B.groups.indexOf(g)].split('-').filter(x => x !== 'none').length, 0);
    return { id, custom: true, built: p[1], name: B.name, kn: B.kn, desc: picked.map(x => x.n).join(' · '), descKn: picked.map(x => x.kn).join(' · '),
      price: picked.reduce((s, x) => s + x.p, 0), cat: B.cat, veg: picked.every(x => x.veg !== false), prep: B.prep + Math.floor(extras / 2), eat: B.eat };
  }
  const byId = id => MENU.find(m => m.id === id) || SETS.find(s => s.id === id) || thaliItem(id) || buildItem(id);
  const label = p => p === 'GRP' ? 'Group area' : p === 'CTR' ? 'Counter' : p[0] === 'T' ? 'Table ' + p.slice(1) : 'Parking ' + p;

  const day = () => new Date().toDateString();
  function fresh() {
    return { v: 1, day: day(), tokenSeq: 0, orders: [], places: {}, calls: [], soldOut: {}, groups: [], buses: [], reviews: [], receipts: [], customers: {},
      settings: { speed: 1, serverUp: true, banStart: 21, gstRate: 5, gstMode: 'incl', gstin: '', cafe: 'Kaadu Café', googleReviewUrl: '' }, bills: [], invoiceSeq: 0, restocks: [],
      drivers: { 'KA094412': { veh: 'KA09 4412', name: 'Ramesh', op: 'Sri Ganesh Travels', visits: 6, brought: 214, free: 6 },
                 'KA017731': { veh: 'KA01 7731', name: 'Mahesh', op: 'VRL Tours', visits: 2, brought: 58, free: 2 } },
      supply: { chips: { stock: 24, batch: 'BC-1102', made: -6, shelf: 60 }, jackfruit: { stock: 8, batch: 'JH-0420', made: -20, shelf: 25 }, pickle: { stock: 15, batch: 'MP-0311', made: -90, shelf: 180 } } };
  }
  const read = () => { try { const d = JSON.parse(LS.get(KEY)); if (d && d.v === 1) return d; } catch (e) {} return null; };
  let bc = null; if (!REMOTE) { try { bc = new BroadcastChannel('kaadu'); } catch (e) {} }
  const subs = [];
  function db() {
    let d = read();
    if (!d) { d = fresh(); LS.set(KEY, JSON.stringify(d)); }
    d.reviews = d.reviews || []; d.receipts = d.receipts || []; d.customers = d.customers || {}; d.bills = d.bills || []; d.invoiceSeq = d.invoiceSeq || 0; d.restocks = d.restocks || [];
    d.settings = Object.assign({ gstRate: 5, gstMode: 'incl', gstin: '', cafe: 'Kaadu Café', googleReviewUrl: '' }, d.settings);
    return d;
  }
  function tx(fn) {
    const d = db();
    const r = fn(d);
    LS.set(KEY, JSON.stringify(d));
    if (bc) bc.postMessage('x');
    subs.forEach(f => f());
    return r;
  }
  function on(f) { subs.push(f); }
  if (bc) bc.onmessage = () => subs.forEach(f => f());
  window.addEventListener('storage', e => { if (e.key === KEY) subs.forEach(f => f()); });

  const speed = () => REMOTE ? 1 : (db().settings.speed || 1);
  const elapsed = ts => ts ? Math.max(0, (Date.now() - ts) / 60000 * speed()) : 0;   // minutes, scaled by demo speed

  // ── kitchen load model: two lines, so a coffee never waits behind a dosa queue ──
  const LINES = { k: 3, b: 1 };   // stations: 3 on the main kitchen line, 1 on the bar/dessert line
  const STATIONS = LINES.k;
  const lineOf = id => { const m = byId(id); return m && (m.cat === 'bev' || m.cat === 'dessert') ? 'b' : 'k'; };
  const batchFactor = 0.12, singleFactor = 0.35;
  function workOf(items, batch) {
    const w = { k: 0, b: 0 };
    items.forEach(i => { const m = byId(i.id); if (m && m.prep) w[lineOf(i.id)] += m.prep * (1 + (batch ? batchFactor : singleFactor) * (i.qty - 1)); });
    return w;
  }
  const spanOf = items => Math.max(0, ...items.map(i => (byId(i.id) || { prep: 0 }).prep)) + 2;
  const active = d => d.orders.filter(o => o.status === 'new' || o.status === 'cooking');
  function remaining(o) { const f = o.status === 'cooking' ? Math.max(0.15, 1 - elapsed(o.cookAt) / (o.span || 8)) : 1; return { k: o.work.k * f, b: o.work.b * f }; }
  function backlog() { if (window.KC_BACKLOG) return window.KC_BACKLOG(); return active(db()).reduce((s, o) => { const r = remaining(o); return { k: s.k + r.k, b: s.b + r.b }; }, { k: 0, b: 0 }); }
  // minutes until a NEW order with these items would be ready
  function waitMin(items, batch) {
    const own = workOf(items, batch), bl = backlog(); let best = 0;
    ['k', 'b'].forEach(L => { if (!own[L]) return;
      const longest = Math.max(0, ...items.filter(i => lineOf(i.id) === L).map(i => byId(i.id).prep));
      best = Math.max(best, Math.ceil(bl[L] / LINES[L] + Math.max(longest, own[L] / LINES[L]) + 1)); });
    return best;
  }
  function etaMin(o) {
    if (REMOTE && o.etaSrv != null) { if (o.status === 'ready' || o.status === 'served' || o.status === 'paid') return 0; return Math.max(1, Math.ceil(o.etaSrv - (Date.now() - o.etaAt) / 60000)); }   // the server's own estimate, counted down between updates
    const d = db();
    if (o.status === 'ready' || o.status === 'served' || o.status === 'paid') return 0;
    const ahead = active(d).filter(x => x.id !== o.id && x.createdAt < o.createdAt).reduce((s, x) => { const r = remaining(x); return { k: s.k + r.k, b: s.b + r.b }; }, { k: 0, b: 0 });
    const me = remaining(o); let best = 1;
    ['k', 'b'].forEach(L => { if (me[L]) best = Math.max(best, Math.ceil(ahead[L] / LINES[L] + me[L] / LINES[L] + 1)); });
    return best;
  }
  // ── who is ahead of this order in the kitchen (only orders that share a cooking line with it) ──
  function queueFor(id) {
    const d = db(), me = d.orders.find(o => o.id === id);
    if (!me || !(me.status === 'new' || me.status === 'cooking')) return null;
    const lines = ['k', 'b'].filter(L => me.work && me.work[L] > 0);
    const ahead = active(d).filter(x => x.id !== me.id && x.createdAt < me.createdAt && lines.some(L => x.work && x.work[L] > 0))
      .sort((a, b) => a.createdAt - b.createdAt).map(x => ({ token: x.token, status: x.status, dishes: x.items.reduce((n, i) => n + i.qty, 0) }));
    return { ahead, mine: { token: me.token, status: me.status }, cooking: ahead.filter(x => x.status === 'cooking').length };
  }
  const eatMin = items => { const e = items.map(i => (byId(i.id) || { eat: 0 }).eat).sort((a, b) => b - a); return e.length ? Math.round(e[0] + 0.25 * e.slice(1).reduce((s, x) => s + x, 0)) : 0; };
  // item fits if wait + eat is within the guest's time budget (minutes; 0 means no limit)
  function fits(item, budget, mode) {
    if (!budget || item.pack) return true;
    return waitMin([{ id: item.id, qty: 1 }]) + (mode === 'take' ? 0 : item.eat) <= budget;
  }

  // ── places and their camera-free state ──
  function placeOrders(d, p) { return d.orders.filter(o => (o.assignedTable || o.place) === p || o.place === p); }
  function placeState(p) {
    const d = db(), os = d.orders.filter(o => (o.assignedTable === p) || (!o.assignedTable && o.place === p)).filter(o => o.status !== 'paid');
    const pl = d.places[p] || {};
    const open = os.filter(o => o.status === 'new' || o.status === 'cooking' || o.status === 'ready');
    if (open.length) {
      const un = open.find(o => o.status === 'new' && elapsed(o.createdAt) >= ALERT.unacked);
      const un2 = open.find(o => o.status === 'ready' && elapsed(o.readyAt) >= ALERT.unserved);
      const call = (d.calls || []).find(c => c.place === p && !c.done && elapsed(c.at) >= ALERT.call);
      if (un || un2 || call) return { s: 'waiting', since: (un || un2 || call).createdAt || (un2 && un2.readyAt) || call.at, orders: os };
      return { s: 'ordered', since: Math.min(...open.map(o => o.createdAt)), orders: os };
    }
    if (os.some(o => o.status === 'served')) return { s: 'dining', since: Math.min(...os.map(o => o.servedAt)), orders: os };
    if (pl.clearing) return { s: 'clearing', since: pl.clearing, orders: [] };
    if (pl.scanAt && elapsed(pl.scanAt) < 10) return { s: 'browsing', since: pl.scanAt, orders: [] };
    return { s: 'free', since: 0, orders: [] };
  }
  function alerts() {
    const d = db(), out = [];
    d.orders.forEach(o => {
      if (o.status === 'new' && elapsed(o.createdAt) >= ALERT.unacked) out.push({ k: 'o' + o.id, place: o.place, kind: 'unacked', msg: `${label(o.assignedTable || o.place)} order #${o.token} is waiting`, mins: Math.floor(elapsed(o.createdAt)) });
      if (o.status === 'ready' && elapsed(o.readyAt) >= ALERT.unserved) out.push({ k: 'r' + o.id, place: o.place, kind: 'unserved', msg: `#${o.token} is ready and waiting for ${label(o.assignedTable || o.place)}`, mins: Math.floor(elapsed(o.readyAt)) });
    });
    (d.calls || []).filter(c => !c.done && elapsed(c.at) >= ALERT.call).forEach(c => out.push({ k: 'c' + c.at, place: c.place, kind: 'call', ck: c.kind || 'waiter', msg: `${label(c.place)} asked for ${CALL_KINDS[c.kind || 'waiter']}`, mins: Math.floor(elapsed(c.at)) }));
    buses().filter(b => b.due).forEach(b => out.push({ k: 'b' + b.id, place: 'GRP', kind: 'bus', msg: `Bus ${b.vehicle || b.name} (${b.headcount} people) arrives in`, mins: b.mins }));
    TABLES.forEach(p => { const s = placeState(p); if (s.s === 'clearing' && elapsed(s.since) >= ALERT.clearing) out.push({ k: 'x' + p, place: p, kind: 'clearing', msg: `${label(p)} needs clearing`, mins: Math.floor(elapsed(s.since)) }); });
    return out.sort((a, b) => b.mins - a.mins);
  }

  // ── orders ──
  function itemsPriced(items) { return items.map(i => { const m = byId(i.id); return { id: i.id, name: m.name, qty: i.qty, price: m.price }; }); }
  // submit is idempotent on the key. Returns { ok, queued, order }. If the café network is down the order is queued on the phone.
  function submit(o) {
    if (!db().settings.serverUp) return { ok: false, queued: true };
    return tx(d => {
      const dup = d.orders.find(x => x.idem === o.idem);
      if (dup) return { ok: true, order: dup };
      if (d.day !== day()) { d.day = day(); d.tokenSeq = 0; }
      const items = itemsPriced(o.items);
      for (const i of items) { const m = byId(i.id); if (d.soldOut[i.id]) return { ok: false, error: m.name + ' just ran out' }; if (m.pack) { const s = d.supply[i.id]; if (!s || s.stock < i.qty) return { ok: false, error: m.name + ' is out of stock' }; } }
      items.forEach(i => { if (byId(i.id).pack) d.supply[i.id].stock -= i.qty; });
      const batch = o.kind === 'group';
      const cookItems = items.filter(i => !(byId(i.id) || {}).pack);
      const ord = Object.assign({}, o, { id: 'o' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), token: ++d.tokenSeq, items, total: items.reduce((s, i) => s + i.price * i.qty, 0),
        createdAt: Date.now(), status: cookItems.length ? 'new' : 'ready', work: workOf(cookItems, batch), span: spanOf(cookItems) });
      if (!cookItems.length) ord.readyAt = Date.now();
      d.orders.push(ord);
      if (o.kind === 'group' && o.group && o.group.vehicle) {
        const vk = o.group.vehicle.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
        const dr = d.drivers[vk] || (d.drivers[vk] = { veh: o.group.vehicle, name: o.group.driver || 'Driver', op: o.group.name, visits: 0, brought: 0, free: 0 });
        if (o.group.driver) dr.name = o.group.driver;
        dr.visits++; dr.brought += o.group.headcount; dr.free += o.group.driverMeals || 0; dr.last = Date.now();
      }
      return { ok: true, order: ord };
    });
  }
  const find = id => db().orders.find(o => o.id === id);
  // ── rewards: a stamp card by mobile number. Placeholder rule: every 5th paid visit earns a free filter coffee. ──
  const REWARD_EVERY = 5, REWARD_ITEM = 'Filter Coffee';
  const phoneKey = p => String(p || '').replace(/\D/g, '').slice(-10);
  const validPhone = p => phoneKey(p).length === 10 && /^[6-9]/.test(phoneKey(p));
  // ── billing: invoices, GST and payment modes ──
  const PAY_MODES = { cash: 'Cash', upi: 'UPI', card: 'Card' };
  const r2 = n => Math.round(n * 100) / 100;
  function mergeItems(orders) {
    const m = {}; orders.forEach(o => o.items.forEach(i => { const x = m[i.id] || (m[i.id] = { id: i.id, name: i.name, price: i.price, qty: 0 }); x.qty += i.qty; }));
    return Object.values(m);
  }
  // GST: placeholder rate and scheme until the café's accountant confirms. Prices are treated as inclusive by default (the guest app says "Taxes included").
  function calcBill(d, items, disc) {
    const sub = items.reduce((s, i) => s + i.price * i.qty, 0);
    let discount = 0;
    if (disc && Number(disc.value) > 0) discount = disc.type === 'pct' ? Math.round(sub * Math.min(100, Number(disc.value)) / 100) : Math.min(sub, Math.round(Number(disc.value)));
    const net = sub - discount, rate = d.settings.gstRate / 100;
    let base, gst, total;
    if (d.settings.gstMode === 'excl') { base = net; gst = r2(net * rate); total = net + gst; }
    else { total = net; base = r2(net / (1 + rate)); gst = r2(net - base); }
    const rounded = Math.round(total), cgst = r2(gst / 2);
    return { sub, discount, base, gst, cgst, sgst: r2(gst - cgst), roundOff: r2(rounded - total), total: rounded, rate: d.settings.gstRate, gstMode: d.settings.gstMode };
  }
  function makeBill(d, orders, mode, disc, place, ref) {
    const items = mergeItems(orders), calc = calcBill(d, items, disc);
    const phone = (orders.find(o => o.phone) || {}).phone || '';
    const b = Object.assign({ no: 'KC-' + String(++d.invoiceSeq).padStart(4, '0'), at: Date.now(), place, orderIds: orders.map(o => o.id), tokens: orders.map(o => o.token), items,
      payMode: PAY_MODES[mode] ? mode : 'cash', ref: String(ref || '').slice(0, 30), phone, kinds: [...new Set(orders.map(o => o.kind))], cafe: d.settings.cafe, gstin: d.settings.gstin }, calc);
    d.bills.push(b); orders.forEach(o => { o.billNo = b.no; });
    return b;
  }
  function markPaid(d, o, bill) {
    if (!o.billNo) makeBill(d, [o], 'cash', null, o.assignedTable || o.place);
    o.status = 'paid'; o.paidAt = Date.now();
    if (o.phone && o.kind !== 'group' && !o.rewardCounted && validPhone(o.phone)) {
      const k = phoneKey(o.phone), c = d.customers[k] || (d.customers[k] = { phone: k, visits: 0, redeemed: 0, first: Date.now() });
      c.visits++; c.last = Date.now(); o.rewardCounted = true;
      o.reward = { visits: c.visits, earnedNow: c.visits % REWARD_EVERY === 0 };
    }
  }
  const unpaidAt = (d, p) => d.orders.filter(o => (o.assignedTable || o.place) === p && o.status !== 'paid');
  // what the cashier sees for a table or bay: served orders can be billed; anything still in the kitchen is listed as pending
  function billPreview(p, disc) {
    const d = db(), os = unpaidAt(d, p), served = os.filter(o => o.status === 'served'), pending = os.filter(o => o.status !== 'served');
    const items = mergeItems(served);
    return Object.assign({ place: p, orders: served.map(o => o.token), pending: pending.map(o => ({ token: o.token, status: o.status })), items, empty: !served.length }, calcBill(d, items, disc));
  }
  function settle(p, opt) {
    opt = opt || {};
    return tx(d => {
      const os = unpaidAt(d, p).filter(o => o.status === 'served'); if (!os.length) return { ok: false, error: 'Nothing to bill yet' };
      const b = makeBill(d, os, opt.mode, opt.discount, p, opt.ref);
      os.forEach(o => markPaid(d, o, b));
      (d.places[p] = d.places[p] || {}).clearing = TABLES.includes(p) ? Date.now() : 0;
      return { ok: true, bill: b };
    });
  }
  // counter sale: the cashier takes the order and the payment together; the kitchen then cooks it as a prepaid takeaway
  function prepay(orderId, opt) {
    opt = opt || {};
    return tx(d => { const o = d.orders.find(x => x.id === orderId); if (!o) return { ok: false, error: 'Order not found' };
      if (o.billNo) return { ok: true, bill: d.bills.find(b => b.no === o.billNo) };
      const b = makeBill(d, [o], opt.mode, opt.discount, o.place, opt.ref); return { ok: true, bill: b }; });
  }
  function counterSale(opt) {
    const r = submit({ idem: opt.idem || 'cs' + Date.now() + Math.random(), place: 'CTR', kind: 'counter', mode: 'take', items: opt.items, note: opt.note || '', phone: opt.phone || '' });
    if (!r.ok) return r;
    const p = prepay(r.order.id, opt); return { ok: p.ok, error: p.error, order: find(r.order.id), bill: p.bill };
  }
  const billByNo = no => db().bills.find(b => b.no === no) || null;
  // step an order back (a mis-tap in the kitchen); paid orders cannot be reopened
  function back(id) { tx(d => { const o = d.orders.find(x => x.id === id); if (!o) return;
    if (o.status === 'cooking') { o.status = 'new'; delete o.cookAt; } else if (o.status === 'ready') { o.status = 'cooking'; delete o.readyAt; } else if (o.status === 'served' && !o.billNo) { o.status = 'ready'; delete o.servedAt; } }); }
  function restock(id, qty, batch) { qty = Math.max(0, Math.round(Number(qty) || 0)); if (!qty) return false;
    return tx(d => { const s = d.supply[id]; if (!s) return false; s.stock += qty; if (batch) { s.batch = String(batch).slice(0, 14); s.made = 0; } d.restocks.push({ id, qty, at: Date.now(), batch: s.batch }); return true; }); }
  // owner report for today, built only from bills and orders so it matches the till
  function report() {
    const d = db(), today = new Date().toDateString(), bills = d.bills.filter(b => new Date(b.at).toDateString() === today);
    const orders = d.orders.filter(o => new Date(o.createdAt).toDateString() === today);
    const sum = (a, f) => a.reduce((s, x) => s + f(x), 0), hours = {}, modes = { cash: 0, upi: 0, card: 0 }, top = {}, kinds = {};
    bills.forEach(b => { const h = new Date(b.at).getHours(); (hours[h] = hours[h] || { n: 0, sales: 0 }); hours[h].n++; hours[h].sales += b.total; modes[b.payMode] = (modes[b.payMode] || 0) + b.total;
      b.items.forEach(i => { const t = top[i.id] || (top[i.id] = { id: i.id, name: i.name, qty: 0, sales: 0 }); t.qty += i.qty; t.sales += i.qty * i.price; }); });
    orders.forEach(o => { const k = o.kind === 'bay' ? 'Car / parking' : o.kind === 'group' ? 'Bus / group' : o.kind === 'counter' ? 'Counter sale' : o.mode === 'take' ? 'Takeaway' : 'Dine-in'; kinds[k] = (kinds[k] || 0) + 1; });
    const cooked = orders.filter(o => o.cookAt && o.readyAt), waited = orders.filter(o => o.readyAt);
    const avg = (a, f) => a.length ? Math.round(sum(a, f) / a.length * 10) / 10 : 0;
    return { bills: bills.length, sales: sum(bills, b => b.total), gst: r2(sum(bills, b => b.gst)), discounts: sum(bills, b => b.discount), avgBill: bills.length ? Math.round(sum(bills, b => b.total) / bills.length) : 0,
      hours, modes, top: Object.values(top).sort((a, b) => b.qty - a.qty).slice(0, 8), kinds, orders: orders.length, open: orders.filter(o => o.status !== 'paid').length,
      avgPrep: avg(cooked, o => (o.readyAt - o.cookAt) / 60000), avgWait: avg(waited, o => (o.readyAt - o.createdAt) / 60000), slow: waited.filter(o => (o.readyAt - o.createdAt) / 60000 > 15).length,
      drivers: sum(orders.filter(o => o.group), o => o.group.driverMeals || 0), rating: overview().avg, reviews: d.reviews.length, redeemed: sum(Object.values(d.customers), c => c.redeemed), customers: Object.keys(d.customers).length };
  }
  function advance(id) {
    tx(d => { const o = d.orders.find(x => x.id === id); if (!o) return;
      if (o.status === 'new') { o.status = 'cooking'; o.cookAt = Date.now(); }
      else if (o.status === 'cooking') { o.status = 'ready'; o.readyAt = Date.now(); }
      else if (o.status === 'ready') {
        const p = o.assignedTable || o.place; o.servedAt = Date.now();
        // takeaway and packaged goods are paid at the counter as they are handed over; dine-in is paid after eating
        const goes = o.mode === 'take' || o.items.every(i => (byId(i.id) || {}).pack);
        if (goes) markPaid(d, o); else o.status = 'served';
        d.calls.forEach(c => { if (c.place === p) c.done = true; });
      } });
  }
  function ack(id) { tx(d => { const o = d.orders.find(x => x.id === id); if (o && o.status === 'new') { o.ackAt = Date.now(); } }); }
  function pay(p, opt) { return settle(p, opt); }
  function cleared(p) { tx(d => { (d.places[p] = d.places[p] || {}).clearing = 0; d.places[p].scanAt = 0; }); }
  function assign(id, table) { tx(d => { const o = d.orders.find(x => x.id === id); if (o) o.assignedTable = table; }); }
  function scan(p) { tx(d => { (d.places[p] = d.places[p] || {}).scanAt = Date.now(); }); }
  const CALL_KINDS = { waiter: 'a waiter', water: 'water', napkins: 'napkins', bill: 'the bill' };
  function callWaiter(p, kind) { kind = CALL_KINDS[kind] ? kind : 'waiter'; tx(d => { if (!d.calls.find(c => c.place === p && c.kind === kind && !c.done)) d.calls.push({ place: p, kind, at: Date.now(), done: false }); }); }
  function answerCall(p, kind) { tx(d => d.calls.forEach(c => { if (c.place === p && (!kind || (c.kind || 'waiter') === kind)) c.done = true; })); }
  const setSold = (id, v) => tx(d => { if (v) d.soldOut[id] = v; else delete d.soldOut[id]; });
  const setting = (k, v) => tx(d => { d.settings[k] = v; });
  const reset = () => { LS.set(KEY, JSON.stringify(fresh())); if (bc) bc.postMessage('x'); subs.forEach(f => f()); };

  // ── rewards, reviews, receipts, overview ──
  const rewardState = phone => {
    const c = db().customers[phoneKey(phone)]; if (!c) return { visits: 0, inCycle: 0, toNext: REWARD_EVERY, available: 0 };
    const earned = Math.floor(c.visits / REWARD_EVERY);
    return { visits: c.visits, inCycle: c.visits % REWARD_EVERY, toNext: REWARD_EVERY - (c.visits % REWARD_EVERY), available: earned - c.redeemed };
  };
  function redeemReward(phone) { return tx(d => { const c = d.customers[phoneKey(phone)]; if (!c) return false; if (Math.floor(c.visits / REWARD_EVERY) - c.redeemed <= 0) return false; c.redeemed++; return true; }); }
  // one review per order. Returns { ok, route } where route says what the guest sees next: 'google' for 4-5 stars, 'private' otherwise.
  function submitReview(orderId, stars, text) {
    stars = Math.round(Number(stars));
    if (!(stars >= 1 && stars <= 5)) return { ok: false, error: 'Pick a star rating' };
    return tx(d => {
      const o = d.orders.find(x => x.id === orderId); if (!o) return { ok: false, error: 'Order not found' };
      const dup = d.reviews.find(r => r.orderId === orderId);
      if (dup) return { ok: true, route: dup.stars >= 4 ? 'google' : 'private', review: dup };
      const r = { id: 'r' + Date.now().toString(36), orderId, token: o.token, place: o.assignedTable || o.place, stars, text: String(text || '').slice(0, 400), at: Date.now() };
      d.reviews.push(r); return { ok: true, route: stars >= 4 ? 'google' : 'private', review: r };
    });
  }
  const reviewFor = orderId => db().reviews.find(r => r.orderId === orderId) || null;
  function receiptText(o) {
    const lines = o.items.map(i => `${i.qty} x ${i.name}  Rs ${i.price * i.qty}`);
    return ['Kaadu Cafe, Bandipur - Mysuru', 'Order #' + o.token + ' - ' + new Date(o.createdAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }), '', ...lines, '', 'Total: Rs ' + o.total, 'Prices as per menu. GST invoice will be added once billing is set up.', 'Thank you for stopping by!'].join('\n');
  }
  // DEMO: this records the request in a log. Nothing is sent. Real sending needs a WhatsApp Business provider and an email service (Phase B).
  function sendReceipt(orderId, channel, to) {
    channel = channel === 'email' ? 'email' : 'whatsapp';
    to = String(to || '').trim();
    if (channel === 'whatsapp' && !validPhone(to)) return { ok: false, error: 'Enter a 10-digit mobile number' };
    if (channel === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(to)) return { ok: false, error: 'Enter a valid email address' };
    return tx(d => {
      const o = d.orders.find(x => x.id === orderId); if (!o) return { ok: false, error: 'Order not found' };
      let r = d.receipts.find(x => x.orderId === orderId && x.channel === channel && x.to === to);
      if (!r) { r = { id: 'x' + Date.now().toString(36), orderId, token: o.token, channel, to, at: Date.now(), status: 'demo-logged' }; d.receipts.push(r); }
      return { ok: true, receipt: r, text: receiptText(o) };
    });
  }
  const receiptsFor = orderId => db().receipts.filter(r => r.orderId === orderId);
  function overview() {
    const d = db(), today = new Date().toDateString();
    const todays = d.orders.filter(o => new Date(o.createdAt).toDateString() === today);
    const busy = TABLES.filter(p => placeState(p).s !== 'free').length;
    const rv = d.reviews;
    return { busy, tables: TABLES.length, orders: todays.length, sales: todays.filter(o => o.status === 'paid').reduce((s, o) => s + o.total, 0),
      toCollect: todays.filter(o => o.status !== 'paid').reduce((s, o) => s + o.total, 0),
      avg: rv.length ? Math.round(rv.reduce((s, r) => s + r.stars, 0) / rv.length * 10) / 10 : 0, reviews: rv.length };
  }
  // kitchen timer health for a ticket: how late is it, in words and a level the screen can colour
  function ticketHealth(o) {
    if (o.status === 'new') { const m = elapsed(o.createdAt); return { mins: Math.floor(m), level: m >= ALERT.unacked ? 'late' : m >= 2 ? 'slow' : 'ok' }; }
    if (o.status === 'cooking') { const m = elapsed(o.cookAt), span = o.span || 8; return { mins: Math.floor(m), level: m > span * 1.2 ? 'late' : m > span * 0.8 ? 'slow' : 'ok' }; }
    if (o.status === 'ready') { const m = elapsed(o.readyAt); return { mins: Math.floor(m), level: m >= ALERT.unserved ? 'late' : m >= 1.5 ? 'slow' : 'ok' }; }
    return { mins: 0, level: 'ok' };
  }

  // ── demo scenario: a busy evening so waits and alerts have something to show ──
  function scenario() {
    reset();
    const mk = (place, items, ageMin, status, extra) => { const idem = 'seed' + Math.random(); const r = submit(Object.assign({ idem, place, kind: place[0] === 'P' ? 'bay' : 'table', mode: 'dine', items }, extra || {}));
      tx(d => { const o = d.orders.find(x => x.id === r.order.id); o.createdAt = Date.now() - ageMin * 60000 / speed(); if (status !== 'new') { o.status = status; o.cookAt = o.createdAt + 60000; } if (status === 'ready' || status === 'served') { o.readyAt = o.createdAt + 6 * 60000 / speed(); } if (status === 'served') { o.servedAt = Date.now() - 2 * 60000 / speed(); } }); return r.order; };
    mk('T01', [{ id: 'masala', qty: 2 }, { id: 'coffee', qty: 2 }], 22, 'served');
    mk('T03', [{ id: 'minimeals', qty: 2 }], 9, 'cooking');
    mk('T04', [{ id: 'benne', qty: 1 }, { id: 'masalatea', qty: 1 }], 4, 'cooking');
    mk('T06', [{ id: 'idli', qty: 3 }, { id: 'vada', qty: 1 }], 6, 'new');
    mk('P2', [{ id: 'sandwich', qty: 1 }, { id: 'coldcoffee', qty: 1 }], 2, 'new', { mode: 'dine' });
    mk('T02', [{ id: 'vbiryani', qty: 2 }], 12, 'ready');
    tx(d => { d.places.T07 = { scanAt: Date.now() - 60000 }; d.places.T05 = { clearing: Date.now() - 5 * 60000 / speed() }; });
  }

  // ── bus arrival mode: a bus is announced before it pulls in, so the kitchen can cook ahead ──
  const BUS = { min: 5, max: 60, soonMin: 25, lateGone: 45, noticeMin: 20, keepMin: 90 };
  const busItems = b => [{ id: b.setId || 'gs1', qty: b.headcount }];
  const busMins = b => Math.max(0, (b.etaAt - Date.now()) * speed() / 60000);
  const busOrder = b => b.orderId ? db().orders.find(o => o.id === b.orderId) : null;
  function busView(b) {
    const mins = Math.ceil(busMins(b) - 1e-9), o = busOrder(b), lead = b.setId ? waitMin(busItems(b), true) : 0;
    return Object.assign({}, b, { mins, lead, order: o || null, sent: !!o, startIn: mins - lead, due: b.status === 'expected' && !!b.setId && !o && mins <= lead + 5,
      late: b.status === 'expected' && mins === 0, setName: b.setId ? (byId(b.setId) || {}).name : '', amount: b.setId ? (byId(b.setId).price * b.headcount) : 0 });
  }
  // buses still worth showing; finished ones drop off by themselves
  function buses() {
    const d = db(), now = Date.now();
    return (d.buses || []).filter(b => {
      if (b.status === 'gone') return false;
      const o = busOrder(b);
      if (b.status === 'arrived') return !(o && o.status === 'paid') && elapsed(b.arrivedAt) < BUS.keepMin;
      return elapsed(b.etaAt) < BUS.lateGone;
    }).map(busView).sort((a, b) => a.etaAt - b.etaAt);
  }
  function busAdd(x) {
    const name = String(x.name || '').trim().slice(0, 40), head = Math.round(Number(x.headcount)), eta = Math.round(Number(x.etaMin));
    if (!name) return { ok: false, error: 'Enter the tour or operator name.' };
    if (!(head >= BUS.min && head <= BUS.max)) return { ok: false, error: `People should be between ${BUS.min} and ${BUS.max}.` };
    if (!(eta >= 1 && eta <= 120)) return { ok: false, error: 'Arrival should be 1 to 120 minutes from now.' };
    if (x.setId && !SETS.some(s => s.id === x.setId)) return { ok: false, error: 'Pick one of the group sets.' };
    return tx(d => { d.buses = d.buses || []; const b = { id: 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 4), name, vehicle: String(x.vehicle || '').trim().toUpperCase().slice(0, 14), driver: String(x.driver || '').trim().slice(0, 30),
      headcount: head, setId: x.setId || '', etaAt: Date.now() + eta * 60000 / speed(), status: 'expected', createdAt: Date.now(), orderId: null }; d.buses.push(b); return { ok: true, bus: b }; });
  }
  // sends the group order to the kitchen now (the same order the guest-app group flow makes)
  function busSend(id) {
    const b = (db().buses || []).find(x => x.id === id); if (!b) return { ok: false, error: 'Bus not found.' }; if (!b.setId) return { ok: false, error: 'No set chosen for this bus.' }; if (b.orderId) return { ok: true };
    const r = submit({ idem: 'bus' + id, place: 'GRP', kind: 'group', mode: 'dine', note: 'Bus pre-order', items: busItems(b),
      group: { name: b.name, vehicle: b.vehicle, driver: b.driver, headcount: b.headcount, driverMeals: b.headcount >= DRIVER_FREE_AT * 2 ? 2 : b.headcount >= DRIVER_FREE_AT ? 1 : 0 } });
    if (!r.ok) return r;
    tx(d => { const x = d.buses.find(y => y.id === id); x.orderId = r.order.id; x.sentAt = Date.now(); }); return { ok: true, order: r.order };
  }
  function busArrive(id) {
    if (!(db().buses || []).some(x => x.id === id)) return { ok: false };
    tx(d => { const x = d.buses.find(y => y.id === id); x.status = 'arrived'; x.arrivedAt = Date.now(); });
    const b = db().buses.find(x => x.id === id); return b.setId && !b.orderId ? busSend(id) : { ok: true };
  }
  const busCancel = id => tx(d => { const x = (d.buses || []).find(y => y.id === id); if (x) x.status = 'gone'; });
  function busDemo(mins) { return busAdd({ name: 'Sri Ganesh Travels', vehicle: 'KA09 4412', driver: 'Ramesh', headcount: 38, setId: 'gs1', etaMin: mins || 15 }); }
  // what a guest may see: a heads-up with no names or vehicle numbers
  function busNotice() {
    const bs = buses().filter(b => b.status === 'arrived' ? elapsed(b.arrivedAt) < BUS.noticeMin : b.mins <= BUS.noticeMin && !b.late);
    if (!bs.length) return null; const b = bs[0], here = b.status === 'arrived';
    return { state: here ? 'here' : 'soon', mins: b.mins, people: Math.max(10, Math.round(b.headcount / 5) * 5) };
  }

  // ── rush meter: one 0-100 score from the live kitchen queue, tables and bays ──
  function rush() {
    const d = db(), bl = backlog(), q = Math.max(bl.k / LINES.k, bl.b / LINES.b);
    const used = TABLES.filter(t => { const s = placeState(t).s; return s !== 'free' && s !== 'clearing'; }).length;
    const bays = BAYS.filter(p => placeState(p).s !== 'free').length;
    const waiting = [...TABLES, ...BAYS].filter(p => placeState(p).s === 'waiting').length;
    const k = Math.min(1, q / 15), occ = used / TABLES.length, bo = bays / BAYS.length;
    const score = Math.round(100 * Math.min(1, 0.6 * k + 0.28 * occ + 0.12 * bo + (waiting ? 0.08 : 0)));
    const level = score < 25 ? 'quiet' : score < 50 ? 'steady' : score < 75 ? 'busy' : 'slammed';
    const soon = buses().filter(b => b.status === 'expected' && b.mins <= BUS.soonMin), people = soon.reduce((s, b) => s + b.headcount, 0), extra = soon.filter(b => !b.sent).reduce((s, b) => s + workOf(busItems(b), true).k, 0);
    let projected = score, projectedLevel = level;
    if (soon.length) { const q2 = Math.max((bl.k + extra) / LINES.k, bl.b / LINES.b); projected = Math.max(score, Math.round(100 * Math.min(1, 0.6 * Math.min(1, q2 / 15) + 0.28 * occ + 0.12 * bo + (waiting ? 0.08 : 0) + 0.2 * Math.min(1, people / 40)))); projectedLevel = projected < 25 ? 'quiet' : projected < 50 ? 'steady' : projected < 75 ? 'busy' : 'slammed'; }
    return { score, level, projected, projectedLevel, incoming: soon.length ? { n: soon.length, people, mins: Math.min(...soon.map(b => b.mins)) } : null, queue: Math.round(q), wait: waitMin([{ id: 'idli', qty: 2 }]), tablesUsed: used, tables: TABLES.length, baysUsed: bays, bays: BAYS.length, waiting, open: active(d).length };
  }
  // demo only: drop n orders on free places so the meter can be shown moving
  function burst(n) {
    const mains = [['masala', 2], ['idli', 2], ['vbiryani', 1], ['benne', 2], ['sandwich', 1], ['coffee', 2], ['masalatea', 2]];
    const free = [...TABLES, ...BAYS].filter(p => placeState(p).s === 'free'), all = [...TABLES, ...BAYS];
    for (let i = 0; i < n; i++) {
      const p = free.length ? free[i % free.length] : all[i % all.length], [id, qty] = mains[(i * 3 + 1) % mains.length], bay = p[0] === 'P';
      submit({ kind: bay ? 'bay' : 'table', place: p, mode: bay ? 'take' : 'dine', items: [{ id, qty }], idem: 'burst' + Date.now() + '_' + i });
    }
  }

  // ── rush forecast: modelled demand until real sales history exists (replace with averages of the last 4 same-weekday days) ──
  function forecast(dayIndex) {
    const ban = db().settings.banStart, wk = (dayIndex === 0 || dayIndex === 6) ? 1.35 : 1, out = [];
    const g = (h, c, a, w) => a * Math.exp(-Math.pow((h - c) / w, 2));
    for (let h = 7; h <= 22; h++) {
      let v = g(h, 9, 11, 1.4) + g(h, 13.2, 14, 1.6) + g(h, ban - 1.6, 27, 1.5) + 3;
      if (h >= ban) v *= 0.15;
      out.push({ h, n: Math.round(v * wk) });
    }
    return out;
  }
  function supplyRows() {
    const d = db();
    return Object.entries(d.supply).map(([id, s]) => { const left = s.shelf + s.made - 0; const daysLeft = s.shelf + s.made; const m = byId(id);
      return { id, name: m.name, stock: s.stock, batch: s.batch, daysLeft, state: s.stock === 0 ? 'out' : daysLeft <= 5 ? 'soon' : 'fresh' }; });
  }

  window.KC = { REMOTE, CATS, MENU, SETS, TABLES, BAYS, LINES, lineOf, ALERT, DRIVER_FREE_AT, byId, label, db, tx, on, speed, elapsed, workOf, backlog, waitMin, etaMin, queueFor, eatMin, fits, THALI, thaliId, BUILDERS, buildId,
    placeState, alerts, submit, find, advance, ack, pay, cleared, assign, scan, callWaiter, answerCall, setSold, setting, reset, scenario, forecast, supplyRows, rush, burst, BUS, buses, busAdd, busSend, busArrive, busCancel, busDemo, busNotice,
    ALLERGEN_NAMES, CALL_KINDS, REWARD_EVERY, REWARD_ITEM, phoneKey, validPhone, rewardState, redeemReward, submitReview, reviewFor, receiptText, sendReceipt, receiptsFor, overview, ticketHealth,
    PAY_MODES, calcBill, billPreview, settle, prepay, counterSale, billByNo, back, restock, report };
})();
