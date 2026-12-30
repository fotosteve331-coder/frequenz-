(function () {
'use strict';

/* ---------- Helfer ---------- */
const $ = (s, root = document) => root.querySelector(s);

/* DOM-Aufbau; Texte landen immer als Textknoten (kein innerHTML). */
function el(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'value') e.value = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    e.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return e;
}
const btn = (text, onclick, cls = '', extra = {}) => el('button', { type: 'button', class: 'btn ' + cls, onclick, ...extra }, text);

const store = {
  settings: {}, products: [], tabs: [], view: 'kasse', csrf: '',
  category: '', search: '', tabId: null, showPaid: false, period: 'today', from: '', to: '',
};

const money = c => (c / 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ' + (store.settings.currency || '€');
const num = (v, d = 3) => Number(v).toLocaleString('de-DE', { maximumFractionDigits: d });
const promille = v => v.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ‰';
const clock = t => new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
const dateTime = t => new Date(t).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const smartTime = t => new Date(t).toDateString() === new Date().toDateString() ? clock(t) : dateTime(t);
const unit = p => p.kind === 'volume' ? 'l' : 'Stk.';
/* "Pils Flasche" + "Flasche" nicht doppelt nennen */
const itemName = i => i.name.endsWith(i.label) ? i.name : i.name + ' ' + i.label;

/* Dezimalzahl mit Komma oder Punkt; NaN bei Unsinn. */
function parseDec(s) {
  s = String(s).trim().replace(/\s/g, '');
  if (s.includes(',') && s.includes('.')) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else s = s.replace(',', '.');
  return /^-?(\d+(\.\d*)?|\.\d+)$/.test(s) ? Number(s) : NaN;
}
const parseCents = s => Math.round(parseDec(s) * 100);
const decStr = v => v === null || v === undefined ? '' : String(v).replace('.', ',');

function uuid() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function toast(text, type = '') {
  const t = el('div', { class: 'toast ' + type, role: type === 'error' ? 'alert' : 'status' }, text);
  // Normale Meldungen ersetzen einander, damit sie nichts zudecken; Warnungen bleiben stehen.
  if (!type) $('#toasts').querySelectorAll('.toast:not(.warn):not(.error)').forEach(n => n.remove());
  $('#toasts').append(t);
  while ($('#toasts').children.length > 3) $('#toasts').firstChild.remove();
  setTimeout(() => t.remove(), type ? 6000 : 2800);
}

/* ---------- API ---------- */
async function api(action, body, params) {
  const url = 'api.php?' + new URLSearchParams({ a: action, ...params });
  const opts = { credentials: 'same-origin', headers: {} };
  if (body !== undefined) {
    opts.method = 'POST';
    opts.headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': store.csrf };
    opts.body = JSON.stringify(body);
  }
  let res, data;
  try {
    res = await fetch(url, opts);
    data = await res.json();
  } catch (e) {
    throw new Error('Keine Verbindung zum Server.');
  }
  if (!res.ok) {
    if (res.status === 401) await showLogin('Sitzung abgelaufen. Bitte neu anmelden.');
    const err = new Error(data.error || 'Fehler');
    err.status = res.status;
    throw err;
  }
  return data;
}

/* Fängt Fehler ab und zeigt sie an. */
const guard = fn => async (...a) => {
  try { return await fn(...a); } catch (e) { if (e.status !== 401) toast(e.message, 'error'); }
};

async function reload() {
  const s = await api('state');
  Object.assign(store, { settings: s.settings, products: s.products, tabs: s.tabs });
  document.title = store.settings.bar_name;
}

/* ---------- Dialoge und Popover ---------- */
const layers = [];
const closeTop = () => layers.length && layers[layers.length - 1].close();
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && layers.length) { e.preventDefault(); closeTop(); }
});

function openLayer(box, { onClose, cls = '' } = {}) {
  const back = el('div', { class: 'backdrop ' + cls });
  const before = document.activeElement;
  const layer = {
    el: back,
    close() {
      const i = layers.indexOf(layer);
      if (i < 0) return;
      layers.splice(i, 1);
      back.remove();
      if (onClose) onClose();
      if (before && before.isConnected) before.focus({ preventScroll: true });
    },
  };
  back.addEventListener('pointerdown', e => { back.downOutside = e.target === back; });
  back.addEventListener('click', e => { if (e.target === back && back.downOutside) layer.close(); });
  back.append(box);
  document.body.append(back);
  layers.push(layer);
  return layer;
}
const closeAll = () => { while (layers.length) closeTop(); };

function modal(title, body, actions = [], opts = {}) {
  const box = el('div', { class: 'modal ' + (opts.wide ? 'wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1' },
    el('header', {}, el('h2', {}, title), btn('Schließen', () => layer.close(), 'small')),
    el('div', { class: 'body' }, body),
    actions.length ? el('footer', {}, actions) : null);
  const layer = openLayer(box, opts);
  box.focus({ preventScroll: true });
  return layer;
}

const confirmBox = (title, text, yes) => new Promise(resolve => {
  let answer = false;
  const layer = modal(title, el('p', {}, text), [
    btn('Abbrechen', () => layer.close()),
    btn(yes, () => { answer = true; layer.close(); }, 'primary'),
  ], { onClose: () => resolve(answer) });
});

/* Scrollbare Auswahlliste. items: [{value,label,sub}] -> Promise (undefined = abgebrochen) */
function picker(title, items, { selected, search = items.length > 8 } = {}) {
  return new Promise(resolve => {
    let result;
    const list = el('div', { class: 'options', role: 'listbox', 'aria-label': title });
    const fill = term => {
      list.textContent = '';
      items.filter(i => (i.label + ' ' + (i.sub || '')).toLowerCase().includes(term.toLowerCase())).forEach(i => {
        list.append(el('button', {
          type: 'button', role: 'option', class: 'option', 'aria-selected': String(i.value === selected),
          onclick: () => { result = i.value; layer.close(); },
        }, el('span', {}, i.label), i.sub ? el('small', {}, i.sub) : null));
      });
      if (!list.children.length) list.append(el('p', { class: 'muted' }, 'Keine Treffer'));
    };
    const input = search ? el('input', { type: 'search', placeholder: 'Suchen', 'aria-label': 'Suchen', oninput: e => fill(e.target.value) }) : null;
    const box = el('div', { class: 'popover', role: 'dialog', 'aria-label': title, tabindex: '-1' }, el('h2', {}, title), input, list);
    const layer = openLayer(box, { onClose: () => resolve(result) });
    box.addEventListener('keydown', e => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const all = [...list.querySelectorAll('.option')];
      const i = all.indexOf(document.activeElement);
      const next = all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length];
      if (next) { next.focus(); e.preventDefault(); }
    });
    fill('');
    const first = list.querySelector('[aria-selected="true"]') || list.querySelector('.option');
    if (first) first.focus();
  });
}

/* Auswahlfeld als Ersatz für <select>. */
function choice(label, items, value, onChange) {
  const b = btn('', async () => {
    const v = await picker(label, items, { selected: b.value_ });
    if (v !== undefined) { set(v); if (onChange) onChange(v); }
  }, 'choice', { 'aria-haspopup': 'listbox' });
  const set = v => { b.value_ = v; b.textContent = (items.find(i => i.value === v) || { label: 'Bitte wählen' }).label; };
  set(value);
  return { el: el('div', { class: 'field' }, el('span', {}, label), b), get: () => b.value_, set };
}

function field(label, value = '', attrs = {}) {
  const input = el('input', { value, autocomplete: 'off', ...attrs });
  const caption = el('span', {}, label);
  return { el: el('label', {}, caption, input), input, caption, get: () => input.value.trim() };
}
const decimalField = (label, value = '') => field(label, value, { inputmode: 'decimal' });

/* Speichern-Knopf, der Doppeltipps verhindert. */
function submitBtn(text, fn, cls = 'primary') {
  const b = btn(text, guard(async () => {
    b.disabled = true;
    try { await fn(); } finally { b.disabled = false; }
  }), cls);
  return b;
}

/* ---------- Vollbild ---------- */
let leftFullscreen = false, wasFullscreen = false;
const root = document.documentElement;
function enterFullscreen() {
  const f = root.requestFullscreen || root.webkitRequestFullscreen;
  if (!f || document.fullscreenElement || document.webkitFullscreenElement) return;
  if (matchMedia('(display-mode: fullscreen)').matches) return;
  try { const p = f.call(root); if (p) p.catch(() => {}); } catch (e) { /* nicht unterstützt */ }
}
document.addEventListener('fullscreenchange', () => {
  if (document.fullscreenElement) wasFullscreen = true;
  else if (wasFullscreen) leftFullscreen = true;
});
document.addEventListener('pointerup', e => {
  if (!leftFullscreen && !$('#app').hidden && !e.target.closest('#fs-button')) enterFullscreen();
}, true);
$('#fs-button').onclick = () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else { leftFullscreen = false; enterFullscreen(); }
};

/* ---------- Anmeldung ---------- */
async function showLogin(message = '') {
  closeAll();
  $('#app').hidden = true;
  $('#login').hidden = false;
  $('#login-error').textContent = message;
  try { store.csrf = (await (await fetch('api.php?a=session')).json()).csrf; } catch (e) { /* beim Absenden sichtbar */ }
}
async function showApp() {
  $('#login').hidden = true;
  $('#app').hidden = false;
  await reload();
  await show(store.view);
}
$('#login-form').addEventListener('submit', async e => {
  e.preventDefault();
  if (!leftFullscreen) enterFullscreen();
  const f = e.target;
  try {
    const r = await api('login', { username: f.username.value, password: f.password.value });
    store.csrf = r.csrf;
    f.password.value = '';
    await showApp();
  } catch (err) {
    $('#login-error').textContent = err.message;
  }
});

/* ---------- Navigation ---------- */
const views = {};
const show = guard(async name => {
  store.view = name;
  for (const b of document.querySelectorAll('#nav [data-view]')) b.setAttribute('aria-current', b.dataset.view === name ? 'page' : 'false');
  const host = el('div', { class: 'view view-' + name });
  $('#view').replaceChildren(host);
  await views[name](host);
});
$('#nav').addEventListener('click', guard(async e => {
  const b = e.target.closest('[data-view]');
  if (!b) return;
  if (b.dataset.view === 'tabs') store.tabId = null;
  await reload();
  await show(b.dataset.view);
}));
const refresh = async () => { await reload(); await show(store.view); };

/* ---------- Warenkorb ---------- */
const emptyCart = () => ({ items: [], tabId: null, requestId: null });
let cart = emptyCart();
try {
  const saved = JSON.parse(localStorage.getItem('bar_cart'));
  if (saved && Array.isArray(saved.items)) cart = saved;
} catch (e) { /* leerer Korb */ }

function saveCart(changed = true) {
  if (changed) cart.requestId = null;
  try { localStorage.setItem('bar_cart', JSON.stringify(cart)); } catch (e) { /* Speicher gesperrt: Korb gilt bis zum Neuladen */ }
  drawCart();
}
function findVariant(id) {
  for (const p of store.products) {
    const v = p.variants.find(x => x.id === id);
    if (v) return { p, v };
  }
  return null;
}
const cartLines = () => cart.items.map(i => ({ ...i, ...findVariant(i.variant_id) })).filter(l => l.v && l.p.active);
const cartTotal = () => cartLines().reduce((s, l) => s + l.v.price_cents * l.qty, 0);
const variantName = (p, v) => p.variants.length > 1 || p.kind === 'volume' ? itemName({ name: p.name, label: v.label }) : p.name;

function addToCart(variantId, delta = 1) {
  const line = cart.items.find(i => i.variant_id === variantId);
  if (line) line.qty = Math.min(999, line.qty + delta);
  else cart.items.push({ variant_id: variantId, qty: delta });
  cart.items = cart.items.filter(i => i.qty > 0);
  saveCart();
}

function drawCart() {
  const box = $('#cart');
  if (!box) return;
  const lines = cartLines();
  const tab = store.tabs.find(t => t.id === cart.tabId);
  if (!tab) cart.tabId = null;
  const list = el('ul', { class: 'cart-lines' }, lines.map(l => el('li', {},
    el('div', { class: 'grow' }, el('strong', {}, variantName(l.p, l.v)), el('small', {}, money(l.v.price_cents))),
    el('div', { class: 'stepper' }, btn('−', () => addToCart(l.v.id, -1), 'step', { 'aria-label': 'Weniger' }), el('output', {}, l.qty), btn('+', () => addToCart(l.v.id, 1), 'step', { 'aria-label': 'Mehr' })),
    el('b', { class: 'sum' }, money(l.v.price_cents * l.qty)),
    btn('×', () => addToCart(l.v.id, -l.qty), 'step ghost', { 'aria-label': 'Entfernen' }))));
  if (!lines.length) list.append(el('li', { class: 'muted' }, 'Warenkorb ist leer'));
  const off = !lines.length;
  const onTab = submitBtn(tab ? 'Auf Tab buchen' : 'Auf Tab', () => tab ? checkout({ mode: 'tab', tab_id: tab.id }) : chooseTab(), 'accent');
  onTab.disabled = off;
  box.replaceChildren(
    el('div', { class: 'cart-head' },
      el('h2', {}, tab ? 'Tab: ' + tab.name : 'Warenkorb'),
      tab ? btn('Tab lösen', () => { cart.tabId = null; saveCart(); }, 'small') : null,
      btn('Leeren', () => { cart = emptyCart(); saveCart(); }, 'small', { disabled: off })),
    list,
    el('div', { class: 'total' }, el('span', {}, 'Summe'), el('strong', { id: 'cart-total' }, money(cartTotal()))),
    el('div', { class: 'pay' },
      btn('Bar', () => payCash(cartTotal(), () => checkout({ mode: 'cash' })), 'primary', { disabled: off }),
      btn('Karte', () => payCard(cartTotal(), () => checkout({ mode: 'card' })), '', { disabled: off }),
      onTab));
}

let booking = false;
async function checkout(extra) {
  if (booking) return;
  booking = true;
  try {
    cart.requestId = cart.requestId || uuid();
    saveCart(false);
    const r = await api('checkout', {
      request_id: cart.requestId,
      items: cartLines().map(l => ({ variant_id: l.variant_id, qty: l.qty })),
      expected_total: cartTotal(),
      ...extra,
    });
    cart = emptyCart();
    saveCart();
    closeAll();
    toast((extra.mode === 'tab' ? 'Auf Tab gebucht: ' : 'Bezahlt: ') + money(r.total_cents));
    r.warnings.forEach(w => toast(w, 'warn'));
    await refresh();
  } catch (e) {
    if (e.status === 409) await refresh();
    throw e;
  } finally {
    booking = false;
  }
}

async function chooseTab() {
  const v = await picker('Tab wählen', [{ value: 0, label: '+ Neuen Tab anlegen' },
    ...store.tabs.map(t => ({ value: t.id, label: t.name, sub: money(t.total_cents) }))]);
  if (v === undefined) return;
  if (v > 0) return checkout({ mode: 'tab', tab_id: v });
  const name = field('Name des Tabs', '', { maxlength: 80 });
  const save = submitBtn('Anlegen und buchen', async () => {
    if (!name.get()) throw new Error('Bitte einen Namen eingeben.');
    await checkout({ mode: 'tab', new_tab: name.get() });
  });
  modal('Neuer Tab', name.el, [save]);
  name.input.addEventListener('keydown', e => { if (e.key === 'Enter') save.click(); });
  name.input.focus();
}

function payCash(total, done) {
  const given = decimalField('Gegeben');
  const change = el('p', { class: 'big', 'aria-live': 'polite' });
  const update = () => {
    const g = parseCents(given.get());
    change.textContent = given.get() === '' ? 'Passend' : Number.isNaN(g) ? 'Ungültiger Betrag' : g < total ? 'Es fehlen ' + money(total - g) : 'Rückgeld ' + money(g - total);
    ok.disabled = given.get() !== '' && !(g >= total);
  };
  const quick = [total, ...[500, 1000, 2000, 5000, 10000].filter(v => v > total)].slice(0, 5);
  const ok = submitBtn('Bezahlt', done);
  given.input.addEventListener('input', update);
  modal('Barzahlung ' + money(total), [given.el,
    el('div', { class: 'row wrap' }, quick.map((v, i) => btn(i ? money(v) : 'Passend', () => { given.input.value = decStr((v / 100).toFixed(2)); update(); }))),
    change], [ok]);
  update();
}
function payCard(total, done) {
  modal('Kartenzahlung ' + money(total), el('p', {}, 'Bitte am Kartenterminal kassieren. Hier wird nur die Zahlungsart vermerkt.'),
    [submitBtn('Kartenzahlung erhalten', done)]);
}

/* ---------- Kasse ---------- */
views.kasse = async host => {
  const chips = el('div', { class: 'chips' });
  const grid = el('div', { class: 'tiles' });
  const search = el('input', { type: 'search', placeholder: 'Artikel suchen', 'aria-label': 'Artikel suchen', value: store.search, autocomplete: 'off' });
  const active = store.products.filter(p => p.active);
  const categories = [...new Set(active.map(p => p.category).filter(Boolean))];
  if (!categories.includes(store.category)) store.category = '';

  const draw = () => {
    chips.replaceChildren(...['', ...categories].map(c => btn(c || 'Alle', () => { store.category = c; draw(); }, 'chip', { 'aria-pressed': String(c === store.category) })));
    const term = store.search.toLowerCase();
    const list = active.filter(p => (!store.category || p.category === store.category) && p.name.toLowerCase().includes(term));
    grid.replaceChildren(...list.map(p => {
      const prices = p.variants.map(v => v.price_cents);
      const low = p.stock <= p.min_stock;
      return el('button', { type: 'button', class: 'tile', onclick: () => pickVariant(p) },
        el('strong', {}, p.name),
        el('span', {}, (p.variants.length > 1 ? 'ab ' : '') + money(Math.min(...prices))),
        el('small', { class: p.stock < 0 ? 'bad' : low ? 'low' : '' }, (p.stock <= 0 ? 'Leer: ' : low ? 'Knapp: ' : '') + num(p.stock) + ' ' + unit(p)));
    }));
    if (!list.length) grid.append(el('p', { class: 'muted' }, 'Keine Artikel. Neue Artikel werden im Lager angelegt.'));
  };
  search.addEventListener('input', () => { store.search = search.value; draw(); });
  search.addEventListener('keydown', e => {
    if (e.key === 'Enter' && search.value.trim() && findCode(search.value.trim())) {
      handleCode(search.value.trim());
      search.value = store.search = '';
      draw();
    }
  });
  host.append(
    el('section', { class: 'catalog' },
      el('div', { class: 'toolbar' }, search, btn('Scannen', () => openScanner(handleCode, true), 'accent'), btn('Letzte Verkäufe', guard(recentSales))),
      chips, grid),
    el('aside', { id: 'cart' }));
  draw();
  drawCart();
};

async function pickVariant(p) {
  if (p.variants.length === 1) return addToCart(p.variants[0].id);
  const v = await picker(p.name, p.variants.map(x => ({ value: x.id, label: x.label, sub: money(x.price_cents) })));
  if (v !== undefined) addToCart(v);
}

function findCode(code) {
  for (const p of store.products) {
    /* UPC-A wird je nach Leser mit oder ohne führende Null geliefert */
    const v = p.variants.find(x => x.barcode === code)
      || p.variants.find(x => x.barcode && (x.barcode === '0' + code || '0' + x.barcode === code));
    if (v) return { p, v };
  }
  return null;
}
function handleCode(code) {
  const hit = findCode(code);
  if (hit && hit.p.active) {
    addToCart(hit.v.id);
    toast('Hinzugefügt: ' + variantName(hit.p, hit.v));
    return 'Hinzugefügt: ' + variantName(hit.p, hit.v);
  }
  if (hit) { toast(hit.p.name + ' ist deaktiviert.', 'warn'); return hit.p.name + ' ist deaktiviert'; }
  closeAll();
  confirmBox('Unbekannter Code', `Der Code ${code} ist keinem Artikel zugeordnet. Neuen Artikel damit anlegen?`, 'Artikel anlegen')
    .then(yes => { if (yes) productForm(null, code); });
  return 'Unbekannter Code';
}

/* Tastatur-Scanner (USB/Bluetooth): schnelle Zeichenfolge + Enter */
let keys = '', lastKey = 0;
document.addEventListener('keydown', e => {
  if (store.view !== 'kasse' || $('#app').hidden || layers.length || e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.target.closest && e.target.closest('input, textarea')) return;
  const t = performance.now();
  if (t - lastKey > 100) keys = '';
  lastKey = t;
  if (e.key.length === 1) keys += e.key;
  else if (e.key === 'Enter' && keys.length >= 4) {
    e.preventDefault();
    handleCode(keys);
    keys = '';
  }
});

/* ---------- Scanner (Kamera) ---------- */
function beep() {
  try {
    const ctx = beep.ctx || (beep.ctx = new AudioContext());
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = 1200; g.gain.value = 0.08;
    o.connect(g).connect(ctx.destination);
    o.start(); o.stop(ctx.currentTime + 0.09);
  } catch (e) { /* kein Ton */ }
  if (navigator.vibrate) navigator.vibrate(60);
}

function cameraError(e) {
  if (!window.isSecureContext) return 'Die Kamera funktioniert nur über HTTPS. Bitte SSL aktivieren oder den Code eintippen.';
  if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) return 'Kamerazugriff verweigert. Bitte in den Browser-Einstellungen erlauben.';
  if (e && (e.name === 'NotFoundError' || e.name === 'OverconstrainedError')) return 'Keine Kamera gefunden.';
  return 'Die Kamera konnte nicht gestartet werden (vielleicht von einer anderen App belegt).';
}

/* onCode(code) -> Meldungstext; continuous = Dauerscan */
function openScanner(onCode, continuous) {
  const video = el('video', { playsinline: true, muted: true, autoplay: true });
  const status = el('p', { class: 'scan-status', 'aria-live': 'polite' }, 'Kamera wird gestartet …');
  const manual = field('Code manuell eingeben', '', { inputmode: 'numeric' });
  let controls = null, closed = false, last = '', lastAt = 0;
  const stop = () => {
    closed = true;
    if (controls) controls.stop();
    if (video.srcObject) video.srcObject.getTracks().forEach(t => t.stop());
    video.srcObject = null;
  };
  const accept = code => {
    beep();
    if (!continuous) layer.close();
    const msg = onCode(code);
    if (msg) status.textContent = msg;
  };
  const submit = () => { const c = manual.get(); if (c) { manual.input.value = ''; accept(c); } };
  manual.input.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
  const layer = modal('Barcode scannen', [video, status, el('div', { class: 'row end' }, manual.el, btn('Übernehmen', submit))], [], { onClose: stop, wide: true });

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    status.textContent = cameraError();
    return;
  }
  const F = ZXingBrowser.BarcodeFormat;
  const hints = new Map([[2 /* POSSIBLE_FORMATS */, [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.CODE_128, F.QR_CODE]], [3 /* TRY_HARDER */, true]]);
  const reader = new ZXingBrowser.BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: 120, delayBetweenScanSuccess: 300 });
  reader.decodeFromConstraints({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } } }, video, result => {
    if (!result || closed) return;
    const code = result.getText(), t = Date.now();
    /* Sperre läuft weiter, solange derselbe Code im Bild bleibt */
    const repeat = code === last && t - lastAt < 1500;
    last = code; lastAt = t;
    if (!repeat) accept(code);
  }).then(c => {
    controls = c;
    if (closed) stop();
    else if (status.textContent.startsWith('Kamera')) status.textContent = 'Code vor die Kamera halten';
  }).catch(e => { if (!closed) status.textContent = cameraError(e); });
}

/* ---------- Verkaufspositionen ---------- */
function itemRow(i, after, { editTime } = {}) {
  const gone = i.cancelled_at !== null;
  return el('li', { class: gone ? 'cancelled' : '' },
    el('div', { class: 'grow' },
      el('strong', {}, `${i.qty} × ${itemName(i)}`),
      el('small', {}, smartTime(i.consumed_at) + (gone ? ' · storniert' + (i.cancel_reason ? ': ' + i.cancel_reason : '') : ''))),
    el('b', { class: 'sum' }, money(i.price_cents * i.qty)),
    !gone && editTime ? btn('Zeit', () => timeDialog(i, after), 'small') : null,
    !gone ? btn('Storno', () => cancelDialog(i, after), 'small danger') : null);
}

function cancelDialog(item, after) {
  let qty = item.qty;
  const out = el('output', {}, qty);
  const step = d => { qty = Math.max(1, Math.min(item.qty, qty + d)); out.textContent = qty; };
  const reason = field('Grund (optional)', '', { maxlength: 200 });
  const layer = modal('Storno: ' + itemName(item), [
    el('div', { class: 'row' }, el('span', {}, 'Menge'), btn('−', () => step(-1), 'step', { 'aria-label': 'Weniger' }), out,
      btn('+', () => step(1), 'step', { 'aria-label': 'Mehr' }), el('span', { class: 'muted' }, 'von ' + item.qty)),
    reason.el,
  ], [btn('Abbrechen', () => layer.close()), submitBtn('Wirklich stornieren', async () => {
    const r = await api('item_cancel', { item_id: item.id, qty, have: item.qty, reason: reason.get() });
    layer.close();
    if (r.refund_cents) {
      modal('Rückzahlung', el('p', { class: 'big' }, `Bitte ${money(r.refund_cents)} zurückzahlen (${r.payment === 'cash' ? 'bar' : 'Karte'}).`), []);
    } else toast('Position storniert.');
    await reload();
    await after();
  }, 'danger')]);
}

function localInput(t) {
  const d = new Date(t);
  return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function timeDialog(item, after) {
  const time = field('Konsumiert um', localInput(item.consumed_at), { type: 'datetime-local' });
  const layer = modal('Konsumzeit ändern', time.el, [submitBtn('Speichern', async () => {
    if (!time.get()) throw new Error('Bitte einen Zeitpunkt wählen.');
    await api('item_time', { item_id: item.id, consumed_at: new Date(time.get()).toISOString() });
    layer.close();
    await reload();
    await after();
  })]);
}

async function recentSales() {
  const body = el('div');
  const draw = async () => {
    const { sales } = await api('recent');
    body.replaceChildren(...sales.map(s => el('section', { class: 'sale' },
      el('h3', {}, `#${s.id} · ${smartTime(s.created_at)} · ` + (s.payment === 'cash' ? 'bar bezahlt' : s.payment === 'card' ? 'mit Karte bezahlt' : 'offen'),
        s.tab_name ? ' · Tab ' + s.tab_name : ''),
      el('ul', { class: 'items' }, s.items.map(i => itemRow(i, async () => { await draw(); if (store.view === 'kasse') await show('kasse'); }))))));
    if (!sales.length) body.append(el('p', { class: 'muted' }, 'Noch keine Verkäufe.'));
  };
  await draw();
  modal('Letzte Verkäufe', body, [], { wide: true });
}

/* ---------- Tabs ---------- */
const person = t => ({ sex: t.sex, age: t.age, weight: t.weight_kg, height: t.height_cm });
const toDrinks = list => list.map(d => ({ ml: d.ml, abv: d.abv, time: Date.parse(d.time) }));
const threshold = () => Number(store.settings.threshold) || 0.8;
const disclaimer = () => el('p', { class: 'disclaimer' }, 'Nur Schätzung – nicht zur Beurteilung der Fahrtüchtigkeit');

views.tabs = async host => {
  if (store.tabId) return tabDetail(host, store.tabId);
  const paid = store.showPaid;
  const list = paid ? (await api('tabs_paid')).tabs : store.tabs;
  const toggle = v => () => { store.showPaid = v; show('tabs'); };
  host.append(
    el('div', { class: 'toolbar' },
      btn('Offen', toggle(false), 'chip', { 'aria-pressed': String(!paid) }),
      btn('Abgeschlossen', toggle(true), 'chip', { 'aria-pressed': String(paid) }),
      el('span', { class: 'grow' }),
      btn('Promillerechner', freeCalculator),
      btn('Neuer Tab', () => tabForm(null), 'primary')),
    el('div', { class: 'scroll tiles wide-tiles' }, list.map(t => {
      let bac = null, hot = false;
      if (!paid && t.drinks.length) {
        const r = BAC.calculate(person(t), toDrinks(t.drinks), Date.now());
        bac = r.missing ? 'Promille: Angaben fehlen' : 'ca. ' + promille(r.current);
        hot = !r.missing && r.current >= threshold();
      }
      const warn = BAC.ageWarning(t.age, t.drinks.length > 0);
      return el('button', { type: 'button', class: 'tile tab-tile' + (hot || warn ? ' hot' : ''), onclick: () => { store.tabId = t.id; show('tabs'); } },
        el('strong', {}, t.name),
        el('span', {}, money(t.total_cents)),
        el('small', {}, paid
          ? (t.status === 'paid' ? (t.payment_method === 'cash' ? 'bar' : 'Karte') : 'leer geschlossen') + ' · ' + dateTime(t.closed_at)
          : 'offen seit ' + smartTime(t.opened_at)),
        bac ? el('small', {}, bac) : null,
        warn ? el('small', { class: 'bad' }, 'Jugendschutz beachten') : null);
    }), list.length ? null : el('p', { class: 'muted' }, paid ? 'Keine abgeschlossenen Tabs.' : 'Keine offenen Tabs.')));
};

async function tabDetail(host, id) {
  const { tab, items } = await api('tab', undefined, { id });
  if (!host.isConnected) return;
  const open = tab.status === 'open';
  const live = items.filter(i => !i.cancelled_at);
  const total = live.reduce((s, i) => s + i.price_cents * i.qty, 0);
  const after = () => show('tabs');
  const drinks = live.filter(i => i.abv > 0 && i.ml > 0).map(i => ({ ml: i.ml * i.qty, abv: i.abv, time: Date.parse(i.consumed_at), text: `${i.qty}× ${i.name}` }));
  const finish = async (action, body) => {
    await api(action, { id: tab.id, ...body });
    closeAll();
    store.tabId = null;
    toast(action === 'tab_pay' ? 'Tab bezahlt.' : 'Tab geschlossen.');
    await refresh();
  };
  const pay = payment => async () => {
    try { await finish('tab_pay', { payment, expected_total: total }); }
    catch (e) { if (e.status === 409) { closeAll(); await refresh(); } throw e; }
  };
  const bacBox = el('section', { class: 'panel' });
  host.append(
    el('div', { class: 'toolbar' },
      btn('Zurück', () => { store.tabId = null; show('tabs'); }),
      el('h1', { class: 'grow' }, tab.name),
      btn('Name und Personendaten', () => tabForm(tab)),
      open ? btn('Artikel hinzufügen', () => { cart.tabId = tab.id; saveCart(); show('kasse'); }, 'accent') : null),
    el('div', { class: 'scroll split' },
      el('section', { class: 'panel' },
        el('div', { class: 'total' }, el('span', {}, open ? 'Offen' : tab.status === 'paid' ? 'Bezahlt' : 'Geschlossen'), el('strong', {}, money(total))),
        open ? el('div', { class: 'pay' },
          btn('Bar bezahlen', () => payCash(total, pay('cash')), 'primary', { disabled: !total }),
          btn('Karte', () => payCard(total, pay('card')), '', { disabled: !total }),
          total ? null : submitBtn('Leeren Tab schließen', () => finish('tab_close', {}))) : null,
        el('ul', { class: 'items' }, items.map(i => itemRow(i, after, { editTime: true })),
          items.length ? null : el('li', { class: 'muted' }, 'Noch nichts gebucht.'))),
      bacBox));
  bacPanel(bacBox, person(tab), tab.age, drinks);
}

function bacPanel(box, who, age, drinks) {
  const r = BAC.calculate(who, drinks, Date.now());
  const warn = BAC.ageWarning(age, drinks.length > 0);
  box.replaceChildren(el('h2', {}, 'Promille'), disclaimer());
  if (warn) box.append(el('p', { class: 'alert', role: 'alert' }, warn));
  if (r.missing) return box.append(el('p', {}, 'Für die Berechnung fehlt: ' + r.missing.join(', ') + '.'));
  if (!drinks.length) return box.append(el('p', { class: 'muted' }, 'Keine alkoholischen Getränke.'));
  const stat = (label, value, hot) => el('div', { class: 'stat' + (hot ? ' hot' : '') }, el('small', {}, label), el('strong', {}, value));
  const chart = el('div', { class: 'chart' });
  box.append(el('div', { class: 'stats' },
    stat('Aktuell', promille(r.current), r.current >= threshold()),
    stat('Höchstwert', promille(r.peak), r.peak >= threshold()),
    stat('Nüchtern ca.', r.soberAt ? smartTime(r.soberAt) : 'jetzt')), chart);
  Charts.line(chart, r.series, drinks.map(d => ({ t: d.time, text: d.text || `${num(d.ml)} ml ${num(d.abv)} %` })), threshold(), promille, smartTime);
}

const sexes = [{ value: '', label: 'keine Angabe' }, { value: 'm', label: 'männlich' }, { value: 'f', label: 'weiblich' }];

function personFields(t) {
  const sex = choice('Geschlecht', sexes, t.sex || '');
  const age = field('Alter', t.age ?? '', { inputmode: 'numeric' });
  const weight = decimalField('Gewicht (kg)', decStr(t.weight_kg));
  const height = decimalField('Größe (cm)', decStr(t.height_cm));
  const value = (f, label) => {
    if (f.get() === '') return null;
    const v = parseDec(f.get());
    if (Number.isNaN(v) || v <= 0) throw new Error(label + ': bitte eine Zahl eingeben.');
    return v;
  };
  return {
    els: el('div', { class: 'cols' }, sex.el, age.el, weight.el, height.el),
    get: () => ({ sex: sex.get() || null, age: value(age, 'Alter'), weight_kg: value(weight, 'Gewicht'), height_cm: value(height, 'Größe') }),
  };
}

function tabForm(tab) {
  const name = field('Name', tab ? tab.name : '', { maxlength: 80 });
  const data = personFields(tab || {});
  const layer = modal(tab ? 'Tab bearbeiten' : 'Neuer Tab', [name.el, el('p', { class: 'muted' }, 'Personendaten sind freiwillig (nur für die Promilleschätzung).'), data.els], [
    submitBtn('Speichern', async () => {
      const r = await api('tab_save', { id: tab ? tab.id : null, name: name.get(), ...data.get() });
      layer.close();
      store.tabId = r.id;
      await reload();
      await show('tabs');
    })]);
}

function freeCalculator() {
  const data = personFields({});
  const drinks = [];
  const list = el('ul', { class: 'items' });
  const result = el('section');
  const ml = decimalField('Menge (ml)', '500');
  const abv = decimalField('Alkohol (%)', '5');
  const time = field('Uhrzeit', localInput(Date.now()).slice(11), { type: 'time' });
  const update = guard(async () => {
    list.replaceChildren(...drinks.map((d, i) => el('li', {}, el('span', { class: 'grow' }, `${smartTime(d.time)} · ${num(d.ml)} ml · ${num(d.abv)} %`),
      btn('Entfernen', () => { drinks.splice(i, 1); update(); }, 'small'))));
    const p = data.get();
    bacPanel(result, person(p), p.age, drinks);
  });
  const add = guard(async () => {
    const m = parseDec(ml.get()), a = parseDec(abv.get());
    if (!(m > 0 && m <= 5000) || !(a > 0 && a <= 96) || !time.get()) throw new Error('Bitte Menge, Alkoholgehalt und Uhrzeit angeben.');
    const d = new Date();
    d.setHours(...time.get().split(':').map(Number), 0, 0);
    if (d.getTime() > Date.now() + 300000) d.setDate(d.getDate() - 1); // vor Mitternacht
    drinks.push({ ml: m, abv: a, time: d.getTime() });
    update();
  });
  modal('Promillerechner', [data.els, el('div', { class: 'cols' }, ml.el, abv.el, time.el), btn('Getränk hinzufügen', add, 'primary'),
    list, btn('Berechnen', update), result], [], { wide: true });
  update();
}

/* ---------- Lager ---------- */
views.lager = async host => {
  let term = '';
  const list = el('ul', { class: 'items scroll' });
  const draw = () => list.replaceChildren(...store.products.filter(p => (p.name + ' ' + p.category).toLowerCase().includes(term)).map(p => {
    const low = p.active && p.stock <= p.min_stock;
    return el('li', { class: p.active ? '' : 'inactive' },
      el('div', { class: 'grow' }, el('strong', {}, p.name),
        el('small', {}, [p.category, p.variants.map(v => `${v.label} ${money(v.price_cents)}`).join(', '), p.active ? '' : 'deaktiviert'].filter(Boolean).join(' · '))),
      el('b', { class: 'sum ' + (p.stock < 0 ? 'bad' : low ? 'low' : '') }, `${num(p.stock)} ${unit(p)}`, low ? el('small', {}, 'Nachbestellen') : null),
      btn('Eingang', () => receiveForm(p.id), 'small'),
      btn('Zählen', () => correctForm(p), 'small'),
      btn('Verlauf', guard(() => history(p)), 'small'),
      btn('Bearbeiten', () => productForm(p), 'small'));
  }));
  host.append(el('div', { class: 'toolbar' },
    el('input', { type: 'search', placeholder: 'Artikel suchen', 'aria-label': 'Artikel suchen', oninput: e => { term = e.target.value.toLowerCase(); draw(); } }),
    btn('Wareneingang', () => receiveForm(null), 'accent'),
    btn('Neuer Artikel', () => productForm(null), 'primary')), list);
  draw();
};

function productForm(p, code = '') {
  const name = field('Name', p ? p.name : '', { maxlength: 100 });
  const category = field('Kategorie', p ? p.category : '', { maxlength: 60 });
  const cats = [...new Set(store.products.map(x => x.category).filter(Boolean))];
  const pickCat = btn('Vorhandene Kategorie', async () => {
    const v = await picker('Kategorie', cats.map(c => ({ value: c, label: c })));
    if (v !== undefined) category.input.value = v;
  }, '', { disabled: !cats.length, 'aria-haspopup': 'listbox' });
  const abv = decimalField('Alkohol (% vol)', p ? decStr(p.abv) : '0');
  const ml = decimalField('Inhalt je Stück (ml)', p ? decStr(p.ml_per_piece) : '');
  const min = decimalField('Mindestbestand', p ? decStr(p.min_stock) : '0');
  const initial = decimalField('Anfangsbestand', '0');
  const activeBox = el('input', { type: 'checkbox' });
  activeBox.checked = p ? !!p.active : true;
  const rows = el('div', { class: 'variants' });
  const variants = [];
  const addVariant = (v = {}) => {
    const volume = kind.get() === 'volume';
    const row = {
      id: v.id || null,
      label: field('Bezeichnung', v.label ?? (volume ? '0,3 l' : 'Flasche'), { maxlength: 40 }),
      amount: decimalField('Abzug (Stk. bzw. Liter)', decStr(v.amount ?? (volume ? 0.3 : 1))),
      price: decimalField('Preis', v.price_cents !== undefined ? decStr((v.price_cents / 100).toFixed(2)) : ''),
      barcode: field('Barcode (optional)', v.barcode || '', { maxlength: 64 }),
    };
    row.el = el('fieldset', {}, row.label.el, row.amount.el, row.price.el, row.barcode.el,
      btn('Scannen', () => openScanner(c => { row.barcode.input.value = c; return ''; }, false)),
      btn('Entfernen', () => { variants.splice(variants.indexOf(row), 1); row.el.remove(); }, 'danger'));
    variants.push(row);
    rows.append(row.el);
  };
  const onKind = k => { ml.el.hidden = k === 'volume'; };
  const kind = choice('Art', [{ value: 'piece', label: 'Stückartikel' }, { value: 'volume', label: 'Mengenartikel (Liter)' }], p ? p.kind : 'piece', onKind);
  onKind(kind.get());
  if (p) p.variants.forEach(addVariant); else addVariant({ barcode: code });

  const layer = modal(p ? 'Artikel bearbeiten' : 'Neuer Artikel', [
    el('div', { class: 'cols' }, name.el, category.el, el('div', { class: 'field' }, el('span', {}, ' '), pickCat), kind.el, abv.el, ml.el, min.el, p ? null : initial.el),
    el('label', { class: 'check' }, activeBox, ' Aktiv (in der Kasse sichtbar)'),
    el('h3', {}, 'Portionen und Preise'), rows, btn('Portion hinzufügen', () => addVariant()),
  ], [submitBtn('Speichern', async () => {
    const n = (f, label) => {
      const v = parseDec(f.get() || '0');
      if (Number.isNaN(v)) throw new Error(label + ': bitte eine Zahl eingeben.');
      return v;
    };
    await api('product_save', {
      id: p ? p.id : null, name: name.get(), category: category.get(), kind: kind.get(),
      abv: n(abv, 'Alkohol'), ml_per_piece: ml.get() === '' ? null : n(ml, 'Inhalt'), min_stock: n(min, 'Mindestbestand'),
      initial_stock: p ? null : n(initial, 'Anfangsbestand'), active: activeBox.checked,
      variants: variants.map(v => {
        const price = parseCents(v.price.get());
        if (Number.isNaN(price)) throw new Error('Bitte für jede Portion einen Preis angeben.');
        return { id: v.id, label: v.label.get(), amount: n(v.amount, 'Abzug'), price_cents: price, barcode: v.barcode.get() };
      }),
    });
    layer.close();
    toast('Artikel gespeichert.');
    await refresh();
  })], { wide: true });
}

function receiveForm(productId) {
  const items = store.products.filter(p => p.active || p.id === productId).map(p => ({ value: p.id, label: p.name, sub: `${num(p.stock)} ${unit(p)}` }));
  const count = decimalField('Anzahl', '1');
  const size = decimalField('Menge je Einheit', '1');
  const cost = decimalField('Einkaufspreis gesamt (optional)');
  const note = field('Notiz', '', { maxlength: 200 });
  const preview = el('p', { class: 'big', 'aria-live': 'polite' });
  const current = () => store.products.find(p => p.id === product.get());
  const amount = () => Math.round(parseDec(count.get()) * parseDec(size.get()) * 1000) / 1000;
  const update = () => {
    const p = current();
    size.caption.textContent = p && p.kind === 'volume' ? 'Liter je Einheit (z. B. 30 je Fass)' : 'Stück je Einheit (z. B. 24 je Kasten)';
    preview.textContent = p && amount() > 0 ? `Zugang: ${num(amount())} ${unit(p)} · neuer Bestand ${num(p.stock + amount())} ${unit(p)}` : '';
  };
  const product = choice('Artikel', items, productId, update);
  count.input.addEventListener('input', update);
  size.input.addEventListener('input', update);
  const scan = btn('Scannen', () => openScanner(code => {
    const hit = findCode(code);
    if (!hit) { toast('Unbekannter Code: ' + code, 'warn'); return ''; }
    product.set(hit.p.id);
    update();
    return '';
  }, false));
  const layer = modal('Wareneingang', [el('div', { class: 'row end' }, product.el, scan),
    el('div', { class: 'cols' }, count.el, size.el, cost.el, note.el), preview], [submitBtn('Buchen', async () => {
    if (!product.get()) throw new Error('Bitte einen Artikel wählen.');
    if (!(amount() > 0)) throw new Error('Bitte eine gültige Menge angeben.');
    const cents = cost.get() === '' ? null : parseCents(cost.get());
    if (Number.isNaN(cents)) throw new Error('Der Einkaufspreis ist ungültig.');
    await api('receive', { product_id: product.get(), qty: amount(), cost_cents: cents, note: note.get() });
    layer.close();
    toast('Wareneingang gebucht.');
    await refresh();
  })]);
  update();
}

function correctForm(p) {
  const counted = decimalField(`Gezählter Bestand (${unit(p)})`);
  const note = field('Notiz', '', { maxlength: 200 });
  const layer = modal('Bestand korrigieren: ' + p.name, [el('p', {}, `Bisher: ${num(p.stock)} ${unit(p)}`), counted.el, note.el], [submitBtn('Übernehmen', async () => {
    const v = parseDec(counted.get());
    if (!(v >= 0)) throw new Error('Bitte den gezählten Bestand eingeben.');
    await api('correct', { product_id: p.id, counted: v, note: note.get() });
    layer.close();
    await refresh();
  })]);
}

async function history(p) {
  const { movements } = await api('movements', undefined, { id: p.id });
  const types = { purchase: 'Wareneingang', sale: 'Verkauf', cancel: 'Storno', correction: 'Korrektur' };
  modal('Verlauf: ' + p.name, el('ul', { class: 'items' }, movements.map(m => el('li', {},
    el('div', { class: 'grow' }, el('strong', {}, types[m.type]),
      el('small', {}, [dateTime(m.created_at), m.note, m.cost_cents !== null ? 'EK ' + money(m.cost_cents) : ''].filter(Boolean).join(' · '))),
    el('b', { class: 'sum' }, (m.delta > 0 ? '+' : '') + num(m.delta) + ' ' + unit(p))))), [], { wide: true });
}

/* ---------- Berichte ---------- */
const periods = [
  { value: 'today', label: 'Heute' }, { value: 'yesterday', label: 'Gestern' }, { value: '7', label: 'Letzte 7 Tage' },
  { value: '30', label: 'Letzte 30 Tage' }, { value: 'free', label: 'Freier Zeitraum' },
];
const day = offset => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + offset); return d; };
const dateValue = d => localInput(d).slice(0, 10);

/* Tagesgrenzen in Ortszeit; an die API gehen UTC-Zeitpunkte. */
function range() {
  if (store.period === 'yesterday') return [day(-1), day(0)];
  if (store.period === '7') return [day(-6), day(1)];
  if (store.period === '30') return [day(-29), day(1)];
  if (store.period === 'free') {
    const from = new Date(store.from + 'T00:00'), to = new Date(store.to + 'T00:00');
    to.setDate(to.getDate() + 1);
    return [from, to];
  }
  return [day(0), day(1)];
}

function csv(lines) {
  const cell = v => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // keine Formeln in Excel
    return '"' + s.replace(/"/g, '""') + '"';
  };
  const amount = c => (c / 100).toFixed(2).replace('.', ',');
  const full = t => t ? new Date(t).toLocaleString('de-DE') : '';
  const rows = [['Verkauf', 'Gebucht', 'Bezahlt', 'Zahlart', 'Tab', 'Artikel', 'Portion', 'Menge', 'Einzelpreis', 'Summe', 'Storniert', 'Grund'],
    ...lines.map(l => [l.sale_id, full(l.created_at), full(l.paid_at), l.payment === 'cash' ? 'Bar' : l.payment === 'card' ? 'Karte' : 'offen',
      l.tab_name, l.name, l.label, l.qty, amount(l.price_cents), amount(l.price_cents * l.qty), full(l.cancelled_at), l.cancel_reason])];
  return '\ufeff' + rows.map(r => r.map(cell).join(';')).join('\r\n');
}

views.berichte = async host => {
  if (!store.from) { store.from = dateValue(day(-6)); store.to = dateValue(day(0)); }
  const body = el('div', { class: 'scroll' });
  const load = guard(async () => {
    const [from, to] = range();
    if (!(to > from)) throw new Error('Bitte einen gültigen Zeitraum wählen.');
    const data = await api('report', undefined, { from: from.toISOString(), to: to.toISOString() });
    const within = t => t && new Date(t) >= from && new Date(t) < to;
    const live = data.lines.filter(l => !l.cancelled_at);
    const sum = list => list.reduce((s, l) => s + l.price_cents * l.qty, 0);
    const paid = live.filter(l => within(l.paid_at));
    const booked = live.filter(l => within(l.created_at));

    const hourly = to - from <= 26 * 3600000;
    const buckets = new Map();
    const key = d => hourly ? d.getHours() : d.toDateString();
    for (const d = new Date(from); d < to; hourly ? d.setTime(d.getTime() + 3600000) : d.setDate(d.getDate() + 1)) {
      const label = hourly ? d.getHours() + ' h' : d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
      if (!buckets.has(key(d))) buckets.set(key(d), { label, full: hourly ? d.getHours() + ':00 Uhr' : label, value: 0 });
    }
    booked.forEach(l => { const b = buckets.get(key(new Date(l.created_at))); if (b) b.value += l.price_cents * l.qty; });

    const top = new Map();
    booked.forEach(l => {
      const k = itemName(l);
      const t = top.get(k) || { qty: 0, cents: 0 };
      t.qty += l.qty; t.cents += l.price_cents * l.qty;
      top.set(k, t);
    });
    const stat = (label, value) => el('div', { class: 'stat' }, el('small', {}, label), el('strong', {}, value));
    const chart = el('div', { class: 'chart' });
    body.replaceChildren(
      el('div', { class: 'stats' },
        stat('Umsatz bezahlt', money(sum(paid))), stat('davon Bar', money(sum(paid.filter(l => l.payment === 'cash')))),
        stat('davon Karte', money(sum(paid.filter(l => l.payment === 'card')))), stat('Jetzt offen auf Tabs', money(data.open_cents))),
      el('section', { class: 'panel' }, el('h2', {}, hourly ? 'Gebuchte Verkäufe pro Stunde' : 'Gebuchte Verkäufe pro Tag'), chart),
      el('section', { class: 'panel' }, el('h2', {}, 'Topartikel'),
        el('ul', { class: 'items' }, [...top].sort((a, b) => b[1].qty - a[1].qty).slice(0, 10).map(([k, t]) =>
          el('li', {}, el('span', { class: 'grow' }, k), el('span', {}, t.qty + ' ×'), el('b', { class: 'sum' }, money(t.cents)))),
          top.size ? null : el('li', { class: 'muted' }, 'Keine Verkäufe im Zeitraum.'))),
      btn('CSV exportieren', () => {
        const a = el('a', { href: URL.createObjectURL(new Blob([csv(data.lines)], { type: 'text/csv;charset=utf-8' })), download: `verkaeufe_${dateValue(from)}.csv` });
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      }));
    Charts.bars(chart, [...buckets.values()], (v, short) => short ? num(v / 100, 0) : money(v), [hourly ? 'Stunde' : 'Tag', 'Umsatz']);
  });
  const fromField = field('Von', store.from, { type: 'date', onchange: e => { store.from = e.target.value; load(); } });
  const toField = field('Bis', store.to, { type: 'date', onchange: e => { store.to = e.target.value; load(); } });
  const free = el('div', { class: 'row' }, fromField.el, toField.el);
  free.hidden = store.period !== 'free';
  const period = choice('Zeitraum', periods, store.period, v => { store.period = v; free.hidden = v !== 'free'; load(); });
  host.append(el('div', { class: 'toolbar' }, period.el, free), body);
  await load();
};

/* ---------- Einstellungen ---------- */
views.einstellungen = async host => {
  const s = store.settings;
  const name = field('Barname', s.bar_name, { maxlength: 60 });
  const currency = field('Währung', s.currency, { maxlength: 5 });
  const limit = decimalField('Promillewarnschwelle (‰)', decStr(s.threshold));
  const old = field('Aktuelles Passwort', '', { type: 'password', autocomplete: 'current-password' });
  const pw = field('Neues Passwort (min. 8)', '', { type: 'password', autocomplete: 'new-password' });
  const pw2 = field('Neues Passwort wiederholen', '', { type: 'password', autocomplete: 'new-password' });
  host.append(el('div', { class: 'scroll narrow' },
    el('section', { class: 'panel' }, el('h2', {}, 'Bar'), name.el, currency.el, limit.el, submitBtn('Speichern', async () => {
      await api('settings', { bar_name: name.get(), currency: currency.get(), threshold: parseDec(limit.get()) });
      toast('Gespeichert.');
      await refresh();
    })),
    el('section', { class: 'panel' }, el('h2', {}, 'Passwort ändern'), old.el, pw.el, pw2.el, submitBtn('Passwort ändern', async () => {
      if (pw.input.value !== pw2.input.value) throw new Error('Die Wiederholung stimmt nicht überein.');
      await api('password', { old: old.input.value, new: pw.input.value });
      old.input.value = pw.input.value = pw2.input.value = '';
      toast('Passwort geändert.');
    })),
    el('section', { class: 'panel' }, el('h2', {}, 'Gerät'),
      el('p', { class: 'muted' }, 'Tipp: Über „Zum Home-Bildschirm“ startet die Kasse ohne Browserleisten.'),
      el('div', { class: 'row wrap' }, btn('Vollbild umschalten', () => $('#fs-button').click()),
        submitBtn('Abmelden', async () => {
          await api('logout', {});
          cart = emptyCart();
          saveCart();
          await showLogin();
        }, 'danger')))));
};

/* ---------- Start ---------- */
(async () => {
  try {
    const s = await (await fetch('api.php?a=session')).json();
    store.csrf = s.csrf;
    if (s.auth) await showApp();
    else await showLogin();
  } catch (e) {
    await showLogin('Keine Verbindung zum Server.');
  }
})();
})();
