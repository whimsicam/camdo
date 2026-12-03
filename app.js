'use strict';
/* CAM Do — to-do list di CAM. Claude scrive il piano, CAM spunta.
   I dati stanno in data/ di questo stesso repo (whimsicam/camdo), letti e scritti con la GitHub API.
   Senza token l'app legge i dati pubblicati e non può spuntare. */

const DOW = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'];
const DOW_LONG = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];
const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
const TAGS = ['lavoro', 'projects', 'personale'];
const TASKS_PATH = 'data/tasks.json';
const CAL_PATH = 'data/calendar.json';
const KEY = { cfg: 'camdo.cfg', cache: 'camdo.cache', queue: 'camdo.queue' };

/* ---------- stato ---------- */
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* pieno o bloccato */ } }
};
let cfg = Object.assign({ owner: 'whimsicam', repo: 'camdo', token: '', theme: 'auto' }, store.get(KEY.cfg, {}));
let queue = store.get(KEY.queue, []);           // modifiche non ancora salvate su GitHub
const cache = store.get(KEY.cache, null);
const state = {
  tasks: cache ? cache.tasks : [],
  cal: cache ? cache.cal : { updated: null, days: {} },
  savedAt: cache ? cache.savedAt : null,
  readonly: !cfg.token,
  busy: false,
  error: null,
  calDay: 0,
  draft: ''
};

/* ---------- date ---------- */
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const parseYmd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
const today = () => ymd(new Date());
const toMin = (hhmm) => { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + (m || 0); };
const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
const hhmm = (d) => pad(d.getHours()) + ':' + pad(d.getMinutes());
function isoNow() {
  const d = new Date(), off = -d.getTimezoneOffset(), s = off >= 0 ? '+' : '-';
  return ymd(d) + 'T' + hhmm(d) + ':' + pad(d.getSeconds()) + s + pad(Math.floor(Math.abs(off) / 60)) + ':' + pad(Math.abs(off) % 60);
}
function dayShort(s) { const d = parseYmd(s); return DOW[d.getDay()] + ' ' + d.getDate(); }
function sinceLabel(date) {
  const t = today();
  if (date === addDays(t, -1)) return 'da ieri';
  return 'da ' + DOW[parseYmd(date).getDay()];
}

/* ---------- utilità ---------- */
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const normTag = (t) => { t = String(t || '').toLowerCase(); if (/^(k[oō]ki|siti|projects?|progetti)$/.test(t)) return 'projects'; return TAGS.includes(t) ? t : ''; };
const newId = () => 't_' + today().replace(/-/g, '') + '_' + Math.random().toString(36).slice(2, 7);

function taskFromText(text, by, date) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  const m = raw.match(/#(lavoro|projects?|progetti|k[oō]ki|siti|personale)\b/i);
  const title = raw.replace(/#(lavoro|projects?|progetti|k[oō]ki|siti|personale)\b/gi, '').replace(/\s+/g, ' ').trim();
  if (!title) return null;
  return { id: newId(), title, tag: m ? normTag(m[1]) : '', date: date === undefined ? today() : date, block: null,
    done: false, doneAt: null, createdAt: isoNow(), by, note: '' };
}

/* ---------- GitHub ---------- */
const b64decode = (s) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\n/g, '')), (c) => c.charCodeAt(0)));
function b64encode(s) { const bytes = new TextEncoder().encode(s); let bin = ''; for (const b of bytes) bin += String.fromCharCode(b); return btoa(bin); }

async function gh(path, opts) {
  opts = opts || {};
  const res = await fetch('https://api.github.com/repos/' + encodeURIComponent(cfg.owner) + '/' + encodeURIComponent(cfg.repo) + '/contents/' + path, {
    method: opts.method || 'GET',
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    cache: 'no-store',
    headers: { Authorization: 'Bearer ' + cfg.token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }
  });
  if (!res.ok) { const e = new Error('GitHub ' + res.status); e.status = res.status; throw e; }
  return res.status === 204 ? null : res.json();
}
async function readJson(path) {
  try { const f = await gh(path); return { data: JSON.parse(b64decode(f.content)), sha: f.sha }; }
  catch (e) { if (e.status === 404) return { data: null, sha: null }; throw e; }
}
async function writeJson(path, data, sha, message) {
  const r = await gh(path, { method: 'PUT', body: { message, content: b64encode(JSON.stringify(data, null, 2) + '\n'), sha: sha || undefined } });
  return r.content.sha;
}
/* ---------- modifiche (idempotenti, si possono riapplicare dopo un conflitto) ---------- */
function applyOps(tasks, ops) {
  const out = tasks.map((t) => Object.assign({}, t));
  for (const op of ops) {
    if (op.type === 'add') { if (!out.some((t) => t.id === op.task.id)) out.push(Object.assign({}, op.task)); }
    else if (op.type === 'del') { const i = out.findIndex((x) => x.id === op.id); if (i >= 0) out.splice(i, 1); }
    else if (op.type === 'set') { const t = out.find((x) => x.id === op.id); if (t) { t.done = op.done; t.doneAt = op.doneAt; } }
  }
  return out;
}
function opMessage(ops) {
  if (ops.length === 1 && ops[0].type === 'set') return (ops[0].done ? 'fatto: ' : 'riaperto: ') + (ops[0].title || ops[0].id);
  if (ops.length === 1 && ops[0].type === 'add') return 'aggiunto: ' + ops[0].task.title;
  if (ops.length === 1 && ops[0].type === 'del') return 'eliminato: ' + (ops[0].title || ops[0].id);
  return 'CAM Do: ' + ops.length + ' modifiche';
}

/* ---------- sincronizzazione ---------- */
let chain = Promise.resolve();
const serial = (fn) => (chain = chain.then(fn, fn));

function saveLocal() {
  store.set(KEY.queue, queue);
  store.set(KEY.cache, { tasks: state.tasks, cal: state.cal, savedAt: state.savedAt });
}

async function pushOnce(withCal) {
  const [t, c] = await Promise.all([readJson(TASKS_PATH), withCal ? readJson(CAL_PATH) : Promise.resolve(null)]);
  if (c) state.cal = c.data || { updated: null, days: {} };
  const sent = queue.length;
  const ops = queue.slice(0, sent);
  let tasks = (t.data && t.data.tasks) || [];
  if (ops.length) {
    tasks = applyOps(tasks, ops);
    await writeJson(TASKS_PATH, { updated: isoNow(), tasks }, t.sha, opMessage(ops));
    state.savedAt = hhmm(new Date());
  }
  queue = queue.slice(sent);
  state.tasks = applyOps(tasks, queue);
}

/* senza token: legge i file pubblicati con il sito (sola lettura) */
async function readPublished() {
  const get = async (p) => { const r = await fetch(p + '?t=' + Date.now(), { cache: 'no-store' }); if (!r.ok) throw new Error(r.status); return r.json(); };
  const [t, c] = await Promise.all([get(TASKS_PATH), get(CAL_PATH)]);
  state.tasks = t.tasks || []; state.cal = c || { updated: null, days: {} };
}

function sync(withCal) {
  return serial(async () => {
    if (state.readonly) {
      try { await readPublished(); state.error = null; } catch (e) { state.error = navigator.onLine ? 'non trovo i dati' : null; }
      saveLocal(); render(); return;
    }
    if (!navigator.onLine) { state.error = null; render(); return; }
    state.busy = true; render();
    for (let attempt = 0; attempt < 4; attempt++) {
      try { await pushOnce(withCal); state.error = null; break; }
      catch (e) {
        if ((e.status === 409 || e.status === 422) && attempt < 3) continue; // file cambiato nel frattempo: rileggo e riapplico
        state.error = e.status === 401 ? 'token non valido' : e.status === 404 ? 'repo o file non trovato' : e.status === 403 ? 'il token non ha i permessi' : 'non riesco a salvare (' + (e.status || 'rete') + ')';
        break;
      }
    }
    state.busy = false;
    saveLocal(); render();
  });
}

function change(op) {
  if (state.readonly) { state.error = null; flash('per spuntare e aggiungere serve il token (⚙)'); return; }
  queue.push(op);
  state.tasks = applyOps(state.tasks, [op]);
  saveLocal(); render();
  sync(false);
}

let flashMsg = '', flashTimer = null, undoTask = null;
function flash(msg, undo) { flashMsg = msg; undoTask = undo || null; render(); clearTimeout(flashTimer); flashTimer = setTimeout(() => { flashMsg = ''; undoTask = null; render(); }, undo ? 7000 : 4000); }

/* ---------- viste ---------- */
const $app = document.getElementById('app');
const view = () => (location.hash.replace('#', '') || 'oggi');

function tagHtml(t, withName) {
  const tag = normTag(t.tag);
  return '<span class="tag"><span class="dot ' + esc(tag) + '"></span>' + (withName ? esc(tag) : '') + '</span>';
}
function taskHtml(t, from) {
  return '<li class="task' + (t.done ? ' done' : '') + '">' +
    '<button class="check" type="button" data-id="' + esc(t.id) + '" aria-label="' + (t.done ? 'Riapri: ' : 'Segna come fatta: ') + esc(t.title) + '"><span class="box">' + (t.done ? '✓' : '') + '</span></button>' +
    '<span class="title">' + esc(t.title) + (from ? '<span class="from">' + esc(from) + '</span>' : '') + '</span>' +
    tagHtml(t, true) + '</li>';
}
function blocksOf(date) { return ((state.cal.days || {})[date] || []).slice().sort((a, b) => toMin(a.start) - toMin(b.start)); }
function calNote() {
  if (!state.cal.updated) return 'calendario non ancora scritto da Claude';
  const d = new Date(state.cal.updated);
  return 'calendario aggiornato ' + (ymd(d) === today() ? 'oggi' : dayShort(ymd(d))) + ' alle ' + hhmm(d);
}
function statusHtml() {
  let s;
  if (flashMsg) s = esc(flashMsg) + (undoTask ? ' · <button class="linkbtn" type="button" id="undo">annulla</button>' : '');
  else if (state.readonly) s = 'sola lettura · <a href="#impostazioni">aggiungi il token</a> per spuntare e aggiungere';
  else if (state.error) s = esc(state.error) + ' · <a href="#impostazioni">impostazioni</a>';
  else if (!navigator.onLine && queue.length) s = 'offline · ' + queue.length + (queue.length === 1 ? ' modifica in attesa' : ' modifiche in attesa');
  else if (!navigator.onLine) s = 'offline · ultima versione salvata';
  else if (state.busy) s = 'salvataggio…';
  else s = state.savedAt ? 'salvato alle ' + esc(state.savedAt) : 'aggiornato';
  return '<p class="status" role="status">' + s + '</p>';
}

/* Oggi: rimaste in cima, poi la giornata blocco per blocco, poi "quando capita". */
function oggiModel() {
  const T = today(), nm = nowMin();
  const blocks = blocksOf(T);
  const blockByStart = {};
  blocks.forEach((b) => { blockByStart[b.start] = b; });
  const doneToday = (t) => t.done && t.doneAt && t.doneAt.slice(0, 10) === T;
  const rimaste = [], groups = blocks.map((b) => ({ b, tasks: [] })), loose = [];
  for (const t of state.tasks) {
    if (!t.date) continue;
    if (t.date < T) { if (!t.done || doneToday(t)) rimaste.push({ t, from: sinceLabel(t.date) }); continue; }
    if (t.date !== T) continue;
    const b = t.block ? blockByStart[t.block] : null;
    // finito il blocco, chi non è fatto sale tra le rimaste (e ci resta anche se lo spunti dopo)
    const doneMin = t.doneAt ? (ymd(new Date(t.doneAt)) === T ? toMin(hhmm(new Date(t.doneAt))) : -1) : -1;
    if (b && toMin(b.end) <= nm && (!t.done || doneMin > toMin(b.end))) { rimaste.push({ t, from: b.start }); continue; }
    if (b) groups.find((g) => g.b === b).tasks.push(t); else loose.push(t);
  }
  return { T, nm, rimaste, groups, loose };
}
/* Una riga della lista: casella, titolo, nota grigia (ora o "da ieri"), pallino dell'etichetta. */
function rowHtml(t, note) {
  const tag = normTag(t.tag);
  return '<li class="row' + (t.done ? ' done' : '') + '">' +
    '<button class="check" type="button" data-id="' + esc(t.id) + '" aria-label="' + (t.done ? 'Riapri: ' : 'Segna come fatta: ') + esc(t.title) + '"><span class="box">' + (t.done ? '✓' : '') + '</span></button>' +
    '<span class="title">' + esc(t.title) + '</span>' +
    (note ? '<span class="when">' + esc(note) + '</span>' : '') +
    '<span class="dot ' + esc(tag) + '" title="' + esc(tag) + '"></span>' +
    '<button class="del" type="button" data-del="' + esc(t.id) + '" aria-label="Elimina: ' + esc(t.title) + '"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 7V4.5h4V7M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5"/></svg></button></li>';
}
const byTime = (a, b) => toMin(a.block || '99:99') - toMin(b.block || '99:99');

const legendHtml = () => '<p class="legend" aria-label="Legenda colori">' + TAGS.map((t) => '<span><span class="dot ' + t + '"></span>' + t + '</span>').join('') + '</p>';

/* Oggi: una lista sola. Prima le rimaste, poi in ordine di orario, poi quelle senza orario. */
function renderOggi() {
  const m = oggiModel(), d = parseYmd(m.T);
  const rest = m.groups.flatMap((g) => g.tasks).concat(m.loose).sort(byTime);
  const rows = m.rimaste.map((x) => rowHtml(x.t, x.from)).concat(rest.map((t) => rowHtml(t, t.block || '')));
  const all = m.rimaste.length + rest.length;
  const done = m.rimaste.filter((x) => x.t.done).length + rest.filter((t) => t.done).length;
  return '<div class="narrow stack">' +
    '<div><h1>' + DOW_LONG[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS[d.getMonth()] + '</h1><p class="sub">' + done + ' fatte su ' + all + '</p>' + legendHtml() + '</div>' +
    '<ul class="rows">' + rows.join('') +
    '<li><form class="add" id="add"><label for="quick">+</label><input id="quick" autocomplete="off" enterkeyhint="done" placeholder="aggiungi…" value="' + esc(state.draft) + '"></form></li></ul>' +
    statusHtml() + '</div>';
}

/* Settimana: 7 colonne (una per giorno; su telefono una sotto l'altra), poi "prima o poi". */
function renderSettimana() {
  const T = today();
  const keep = (t) => !t.done || (t.doneAt || '').slice(0, 10) >= addDays(T, -1);
  let h = '<div class="stack"><div><h1>la settimana</h1>' + legendHtml() + '</div><div class="wcols">';
  for (let i = 0; i < 7; i++) {
    const day = addDays(T, i);
    let rows;
    if (i === 0) {
      const m = oggiModel();
      rows = m.rimaste.map((x) => rowHtml(x.t, x.from)).concat(m.groups.flatMap((g) => g.tasks).concat(m.loose).sort(byTime).map((t) => rowHtml(t, t.block || '')));
    } else {
      rows = state.tasks.filter((t) => t.date === day).sort(byTime).map((t) => rowHtml(t, t.block || ''));
    }
    h += '<section class="wday' + (i === 0 ? ' today' : '') + '"><h2>' + dayShort(day) + (i === 0 ? ' · oggi' : '') + '</h2>' +
      (rows.length ? '<ul class="rows">' + rows.join('') + '</ul>' : '<p class="nothing">niente</p>') + '</section>';
  }
  const later = state.tasks.filter((t) => !t.date && keep(t));
  h += '</div><section class="wday narrow" style="margin:0"><h2>prima o poi</h2>' + (later.length ? '<ul class="rows">' + later.map((t) => rowHtml(t, '')).join('') + '</ul>' : '<p class="nothing">niente</p>') + '</section>';
  return h + statusHtml() + '</div>';
}

/* Calendario: griglia 8–24 sui 7 giorni (PC), un giorno alla volta (telefono). */
function renderCalendario() {
  const T = today(), START = 8, END = 24;
  const evs = (day, H) => blocksOf(day).map((b) => {
    const s = Math.max(toMin(b.start), START * 60), e = Math.min(Math.max(toMin(b.end), s + 15), END * 60);
    const mine = state.tasks.filter((t) => t.date === day && t.block === b.start);
    const cnt = mine.length ? mine.filter((t) => t.done).length + '/' + mine.length + ' fatte' : '';
    return '<div class="ev" style="top:' + ((s - START * 60) / 60 * H) + 'px;height:' + ((e - s) / 60 * H) + 'px"><span class="n">' + esc(b.title) + '</span><span class="h">' + esc(b.start) + '–' + esc(b.end) + '</span>' + (cnt ? '<span class="c">' + cnt + '</span>' : '') + '</div>';
  }).join('');
  const hours = (H) => { let s = ''; for (let x = START; x <= END; x += 2) s += '<span class="hl" style="top:' + ((x - START) * H) + 'px">' + x + ':00</span>'; return s; };
  const nm = nowMin(), nowTop = (H) => (nm >= START * 60 && nm <= END * 60) ? '<div class="nowline" style="top:' + ((nm - START * 60) / 60 * H) + 'px"></div>' : '';
  const PH = 44, MH = 40;
  let h = '<div class="stack"><div><h1>calendario</h1><p class="note" style="margin-top:10px">sola lettura · ' + esc(calNote()) + '</p></div>';
  h += '<div class="grid-wrap"><div class="grid"><div class="hours"><div class="track" style="height:' + ((END - START) * PH) + 'px">' + hours(PH) + '</div></div>';
  for (let i = 0; i < 7; i++) {
    const day = addDays(T, i);
    h += '<section class="col' + (i === 0 ? ' today' : '') + '"><h2>' + dayShort(day) + '</h2><div class="track" style="height:' + ((END - START) * PH) + 'px;background-size:100% ' + (PH * 2) + 'px">' + evs(day, PH) + (i === 0 ? nowTop(PH) : '') + '</div></section>';
  }
  h += '</div></div>';
  const sel = state.calDay, selDay = addDays(T, sel);
  h += '<div class="chips" role="tablist" aria-label="Giorno">';
  for (let i = 0; i < 7; i++) { const d = parseYmd(addDays(T, i)); h += '<button type="button" role="tab" data-day="' + i + '" aria-selected="' + (i === sel) + '"><span class="d">' + DOW[d.getDay()] + '</span><span class="n">' + d.getDate() + '</span></button>'; }
  h += '</div><div class="oneday track" style="height:' + ((END - START) * MH) + 'px;background-size:100% ' + (MH * 2) + 'px">' + hours(MH) + evs(selDay, MH) + (sel === 0 ? nowTop(MH) : '') + '</div>';
  h += '<p class="status">per spostare un evento aprilo in Google Calendar: qui si vede al prossimo giro di Claude</p></div>';
  return h;
}

function renderImpostazioni() {
  return '<div class="narrow stack"><h1>impostazioni</h1>' +
    '<form class="form" id="settings">' +
    '<div class="field"><label for="s-owner">proprietario del repo</label><input id="s-owner" value="' + esc(cfg.owner) + '" autocomplete="off" autocapitalize="off"></div>' +
    '<div class="field"><label for="s-repo">repo</label><input id="s-repo" value="' + esc(cfg.repo) + '" autocomplete="off" autocapitalize="off"></div>' +
    '<div class="field"><label for="s-token">token GitHub (fine-grained, solo Contents su quel repo)</label><input id="s-token" type="password" value="' + esc(cfg.token) + '" autocomplete="off" autocapitalize="off" spellcheck="false"></div>' +
    '<div class="field"><label for="s-theme">tema</label><select id="s-theme">' + ['auto', 'chiaro', 'scuro'].map((t) => '<option' + (cfg.theme === t ? ' selected' : '') + '>' + t + '</option>').join('') + '</select></div>' +
    '<button class="btn" type="submit">salva</button></form>' +
    '<p class="note">Il token resta solo in questo browser. Serve un token per dispositivo.</p>' +
    (cfg.token ? '<button class="btn ghost" type="button" id="logout">togli il token da questo dispositivo</button>' : '') +
    '</div>';
}

function render() {
  const v = view();
  document.querySelectorAll('[data-view]').forEach((a) => a.classList.toggle('on', a.dataset.view === v));
  document.querySelectorAll('[data-view]').forEach((a) => { if (a.dataset.view === v) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  const focused = document.activeElement && document.activeElement.id === 'quick';
  $app.innerHTML = v === 'settimana' ? renderSettimana() : v === 'calendario' ? renderCalendario() : v === 'impostazioni' ? renderImpostazioni() : renderOggi();
  if (focused) { const q = document.getElementById('quick'); if (q) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); } }
}

/* ---------- eventi ---------- */
$app.addEventListener('click', (e) => {
  const c = e.target.closest('.check');
  if (c) {
    const t = state.tasks.find((x) => x.id === c.dataset.id);
    if (!t) return;
    const done = !t.done;
    change({ type: 'set', id: t.id, title: t.title, done, doneAt: done ? isoNow() : null });
    return;
  }
  const del = e.target.closest('.del');
  if (del) {
    const t = state.tasks.find((x) => x.id === del.dataset.del);
    if (!t || state.readonly) { change({ type: 'del' }); return; }
    change({ type: 'del', id: t.id, title: t.title });
    flash('eliminato «' + t.title + '»', t);
    return;
  }
  if (e.target.id === 'undo' && undoTask) {
    const t = undoTask; flashMsg = ''; undoTask = null; clearTimeout(flashTimer);
    change({ type: 'add', task: t });
    return;
  }
  const chip = e.target.closest('[data-day]');
  if (chip) { state.calDay = Number(chip.dataset.day); render(); return; }
  if (e.target.id === 'logout') { cfg.token = ''; store.set(KEY.cfg, cfg); location.reload(); }
});
$app.addEventListener('input', (e) => { if (e.target.id === 'quick') state.draft = e.target.value; });
$app.addEventListener('submit', (e) => {
  e.preventDefault();
  if (e.target.id === 'add') {
    const task = taskFromText(state.draft, 'cam');
    state.draft = '';
    if (task) change({ type: 'add', task }); else render();
  }
  if (e.target.id === 'settings') {
    cfg = { owner: document.getElementById('s-owner').value.trim(), repo: document.getElementById('s-repo').value.trim(), token: document.getElementById('s-token').value.trim(), theme: document.getElementById('s-theme').value };
    store.set(KEY.cfg, cfg);
    applyTheme();
    if (!cfg.token) { location.reload(); return; }
    state.readonly = false;
    location.hash = 'oggi';
    sync(true);
  }
});
window.addEventListener('hashchange', () => { render(); $app.focus({ preventScroll: true }); window.scrollTo(0, 0); });
window.addEventListener('online', () => sync(true));
window.addEventListener('offline', render);
document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(true); });
setInterval(() => { if (!document.hidden) render(); }, 60 * 1000); // "adesso", rimaste e linea dell'ora

function applyTheme() { document.documentElement.dataset.theme = cfg.theme || 'auto'; }

/* ---------- avvio ---------- */
applyTheme();
render();
sync(true);
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((r) => r.update()).catch(() => {});
  // quando arriva una versione nuova dell'app, ricarica una volta da sola
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded && navigator.serviceWorker.controller) { reloaded = true; location.reload(); } });
}
