// One-off: reads the prototype's menu, sets, tables and bays out of app/core.js so the real database starts with the same data.
import fs from 'node:fs'; import vm from 'node:vm';
const src = fs.readFileSync(new URL('../../app/core.js', import.meta.url), 'utf8');
const store = {}; const win = { localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; } } };
win.window = win; win.addEventListener = () => {}; win.BroadcastChannel = class { postMessage() {} addEventListener() {} };
vm.runInNewContext(src, { ...win, document: {}, location: { search: '' }, console, Date, Math, JSON, setTimeout, setInterval: () => 0, clearInterval() {} });
const KC = win.KC;
const out = { cats: KC.CATS, menu: KC.MENU, sets: KC.SETS, tables: KC.TABLES, bays: KC.BAYS, builders: KC.BUILDERS, thali: KC.THALI, lines: KC.LINES };
fs.writeFileSync(new URL('../data/menu.json', import.meta.url), JSON.stringify(out, null, 1));
console.log(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, Array.isArray(v) ? v.length : Object.keys(v).length])));
