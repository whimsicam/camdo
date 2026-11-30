'use strict';
/* CAM Do — to-do list di CAM. Claude scrive il piano, CAM spunta.
   Dati in un repo privato (default whimsicam/camdo-data), letti e scritti con la GitHub API.
   Senza token l'app gira in modalità demo con dati finti. */

const DOW = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'];
const DOW_LONG = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];
const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
const TAGS = ['lavoro', 'kōki', 'siti'];
const TASKS_PATH = 'data/tasks.json';
const CAL_PATH = 'data/calendar.json';
const INBOX_PATH = 'data/inbox';
const KEY = { cfg: 'camdo.cfg', cache: 'camdo.cache', queue: 'camdo.queue' };

/* ---------- stato ---------- */
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* pieno o bloccato */ } }
};
let cfg = Object.assign({ owner: 'whimsicam', repo: 'camdo-data', token: '', theme: 'auto' }, store.get(KEY.cfg, {}));
let queue = store.get(KEY.queue, []);           // modifiche non ancora salvate su GitHub
const cache = store.get(KEY.cache, null);
const state = {
  tasks: cache ? cache.tasks : [],
  cal: cache ? cache.cal : { updated: null, days: {} },
  savedAt: cache ? cache.savedAt : null,
  demo: !cfg.token,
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
const normTag = (t) => { t = String(t || '').toLowerCase(); return t.startsWith('k') ? 'kōki' : (TAGS.includes(t) ? t : ''); };
const newId = () => 't_' + today().replace(/-/g, '') + '_' + Math.random().toString(36).slice(2, 7);

function taskFromText(text, by, date) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  const m = raw.match(/#(lavoro|k[oō]ki|siti)\b/i);
  const title = raw.replace(/#(lavoro|k[oō]ki|siti)\b/gi, '').replace(/\s+/g, ' ').trim();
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
async function readInbox() {
  let list;
  try { list = await gh(INBOX_PATH); } catch (e) { if (e.status === 404) return []; throw e; }
  const files = [];
  for (const f of (Array.isArray(list) ? list : [])) {
    if (f.type !== 'file' || f.name.startsWith('.')) continue;
    const full = await gh(f.path);
    files.push({ path: f.path, sha: full.sha, text: b64decode(full.content) });
  }
  return files;
}

/* ---------- modifiche (idempotenti, si possono riapplicare dopo un conflitto) ---------- */
function applyOps(tasks, ops) {
  const out = tasks.map((t) => Object.assign({}, t));
  for (const op of ops) {
    if (op.type === 'add') { if (!out.some((t) => t.id === op.task.id)) out.push(Object.assign({}, op.task)); }
    else if (op.type === 'set') { const t = out.find((x) => x.id === op.id); if (t) { t.done = op.done; t.doneAt = op.doneAt; } }
  }
  return out;
}
function opMessage(ops) {
  if (ops.length === 1 && ops[0].type === 'set') return (ops[0].done ? 'fatto: ' : 'riaperto: ') + (ops[0].title || ops[0].id);
  if (ops.length === 1 && ops[0].type === 'add') return 'aggiunto: ' + ops[0].task.title;
  return 'CAM Do: ' + ops.length + ' modifiche';
}

/* ---------- sincronizzazione ---------- */
let chain = Promise.resolve();
const serial = (fn) => (chain = chain.then(fn, fn));

function saveLocal() {
  if (state.demo) return;
  store.set(KEY.queue, queue);
  store.set(KEY.cache, { tasks: state.tasks, cal: state.cal, savedAt: state.savedAt });
}

async function pushOnce(withInbox) {
  const [t, c] = await Promise.all([readJson(TASKS_PATH), withInbox ? readJson(CAL_PATH) : Promise.resolve(null)]);
  if (c) state.cal = c.data || { updated: null, days: {} };
  const inbox = withInbox ? await readInbox() : [];
  // id legato al file: se la cancellazione dall'inbox fallisce, al giro dopo non si crea un doppione
  const inboxOps = inbox.map((f) => { const task = taskFromText(f.text, 'siri'); if (task) task.id = 'i_' + f.sha.slice(0, 12); return task; })
    .filter(Boolean).map((task) => ({ type: 'add', task }));
  const sent = queue.length;
  const ops = queue.slice(0, sent).concat(inboxOps);
  let tasks = (t.data && t.data.tasks) || [];
  if (ops.length) {
    tasks = applyOps(tasks, ops);
    await writeJson(TASKS_PATH, { updated: isoNow(), tasks }, t.sha, opMessage(ops));
    state.savedAt = hhmm(new Date());
    for (const f of inbox) { try { await gh(f.path, { method: 'DELETE', body: { message: 'inbox unita', sha: f.sha } }); } catch (e) { /* riprova al prossimo giro */ } }
  }
  queue = queue.slice(sent);
  state.tasks = applyOps(tasks, queue);
}

function sync(withInbox) {
  return serial(async () => {
    if (state.demo) { render(); return; }
    if (!navigator.onLine) { state.error = null; render(); return; }
    state.busy = true; render();
    for (let attempt = 0; attempt < 4; attempt++) {
      try { await pushOnce(withInbox); state.error = null; break; }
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
  queue.push(op);
  state.tasks = applyOps(state.tasks, [op]);
  saveLocal(); render();
  if (!state.demo) sync(false);
}

/* ---------- demo ---------- */
function demoData() {
  const t = today(), d = (n) => addDays(t, n);
  const mk = (title, tag, date, block, done) => ({ id: newId(), title, tag, date, block, done: !!done, doneAt: done ? t + 'T15:30:00' : null, createdAt: isoNow(), by: 'claude', note: '' });
  const days = {};
  days[t] = [{ start: '09:30', end: '09:50', title: 'Leggere Chronicam', cal: 'camlendar' }, { start: '15:00', end: '18:00', title: 'Blocco di lavoro', cal: 'work' }, { start: '20:30', end: '21:45', title: 'Palestra', cal: 'camlendar' }, { start: '22:00', end: '23:00', title: 'Kōki e siti', cal: 'camlendar' }];
  days[d(1)] = [{ start: '19:00', end: '20:00', title: 'Studio', cal: 'camlendar' }, { start: '21:30', end: '22:30', title: 'Siti', cal: 'camlendar' }];
  days[d(2)] = [{ start: '20:30', end: '21:45', title: 'Palestra', cal: 'camlendar' }];
  days[d(4)] = [{ start: '17:30', end: '18:00', title: 'Fantacalcio', cal: 'camlendar' }];
  days[d(6)] = [{ start: '21:00', end: '23:30', title: 'Film', cal: 'camlendar' }];
  return {
    cal: { updated: isoNow(), days },
    tasks: [
      mk('Cosa rimasta da ieri', 'siti', d(-1), null),
      mk('Cosa di lavoro già fatta', 'lavoro', t, '15:00', true),
      mk('Cosa di lavoro da fare', 'lavoro', t, '15:00'),
      mk('Una cosa per Kōki', 'kōki', t, '22:00'),
      mk('Una cosa per i siti', 'siti', t, '22:00'),
      mk('Cosa di domani', 'siti', d(1), '21:30'),
      mk('Altra cosa di lavoro', 'lavoro', d(2), null),
      mk('Un giorno o l’altro', 'kōki', null, null)
    ]
  };
}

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
  if (state.demo) s = 'modalità demo · <a href="#impostazioni">aggiungi il token</a> per usare i tuoi dati';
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
    if (b && toMin(b.end) <= nm && (!t.done || doneMin > toMin(b.end))) { rimaste.push({ t, from: 'era alle ' + b.start }); continue; }
    if (b) groups.find((g) => g.b === b).tasks.push(t); else loose.push(t);
  }
  return { T, nm, rimaste, groups, loose };
}
function renderOggi() {
  const m = oggiModel(), d = parseYmd(m.T);
  const all = m.rimaste.map((x) => x.t).concat(...m.groups.map((g) => g.tasks), m.loose);
  const done = all.filter((t) => t.done).length;
  let h = '<div class="narrow stack">';
  h += '<div><h1>' + DOW_LONG[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS[d.getMonth()] + '</h1><p class="sub">' + done + ' fatte su ' + all.length + '</p></div>';
  if (m.rimaste.length) {
    h += '<section aria-label="Rimaste"><p class="label">rimaste</p><ul class="list">' + m.rimaste.map((x) => taskHtml(x.t, x.from)).join('') + '</ul></section>';
  }
  h += '<section aria-label="La giornata" class="blocks">';
  for (const g of m.groups) {
    const past = toMin(g.b.end) <= m.nm, now = !past && toMin(g.b.start) <= m.nm;
    h += '<div><p class="block-head' + (past ? ' past' : '') + (now ? ' now' : '') + '"><span class="t">' + esc(g.b.start) + '–' + esc(g.b.end) + '</span><span>' + esc(g.b.title) + '</span>' + (now ? '<span class="now-l">· adesso</span>' : '') + '</p>';
    if (g.tasks.length) h += '<ul class="list' + (now ? ' strong' : '') + '">' + g.tasks.map((t) => taskHtml(t)).join('') + '</ul>';
    h += '</div>';
  }
  h += '<div><p class="block-head past"><span class="t">—</span><span>quando capita</span></p><ul class="list">' + m.loose.map((t) => taskHtml(t)).join('') + '</ul>' +
    '<form class="add" id="add"><label for="quick">+</label><input id="quick" autocomplete="off" enterkeyhint="done" placeholder="aggiungi… (#lavoro #kōki #siti)" value="' + esc(state.draft) + '"></form></div>';
  h += '<p class="note">' + esc(calNote()) + ' · se un blocco finisce, quello che resta sale in cima</p>';
  h += '</section>' + statusHtml() + '</div>';
  return h;
}

/* Settimana: 7 giorni da oggi + "prima o poi". */
function renderSettimana() {
  const T = today();
  let h = '<div class="stack"><div><h1>' + parseYmd(T).getDate() + ' ' + MONTHS[parseYmd(T).getMonth()] + ' – ' + parseYmd(addDays(T, 6)).getDate() + ' ' + MONTHS[parseYmd(addDays(T, 6)).getMonth()] + '</h1><p class="note" style="margin-top:10px">' + esc(calNote()) + '</p></div><div class="week">';
  for (let i = 0; i < 7; i++) {
    const day = addDays(T, i);
    const tasks = state.tasks.filter((t) => t.date === day || (i === 0 && t.date && t.date < T && (!t.done || (t.doneAt || '').slice(0, 10) === T)));
    tasks.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) || (toMin(a.block || '99:99') - toMin(b.block || '99:99')));
    h += '<section class="day' + (i === 0 ? ' today' : '') + '"><h2>' + dayShort(day) + (i === 0 ? ' · oggi' : '') + '</h2><div class="cal">' +
      blocksOf(day).map((b) => '<span>' + esc(b.start) + ' ' + esc(b.title) + '</span>').join('') + '</div><ul class="list">';
    h += tasks.length ? tasks.map((t) => '<li class="task' + (t.done ? ' done' : '') + '"><button class="check" type="button" data-id="' + esc(t.id) + '" aria-label="' + (t.done ? 'Riapri: ' : 'Segna come fatta: ') + esc(t.title) + '"><span class="box">' + (t.done ? '✓' : '') + '</span></button><span class="body"><span class="title">' + esc(t.title) + '</span>' + tagHtml(t, true) + '</span></li>').join('') : '<li class="empty">niente</li>';
    h += '</ul></section>';
  }
  const later = state.tasks.filter((t) => !t.date && (!t.done || (t.doneAt || '').slice(0, 10) === T));
  h += '</div><section class="narrow" style="margin:0" aria-label="Prima o poi"><h2 style="margin-bottom:6px;font-weight:500">prima o poi</h2><ul class="list">' +
    (later.length ? later.map((t) => taskHtml(t)).join('') : '<li class="empty" style="border-top:0">niente</li>') + '</ul></section>' + statusHtml() + '</div>';
  return h;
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
    '<div class="field"><label for="s-owner">proprietario del repo dei dati</label><input id="s-owner" value="' + esc(cfg.owner) + '" autocomplete="off" autocapitalize="off"></div>' +
    '<div class="field"><label for="s-repo">repo dei dati (privato)</label><input id="s-repo" value="' + esc(cfg.repo) + '" autocomplete="off" autocapitalize="off"></div>' +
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
    if (state.demo) { state.demo = false; state.tasks = []; state.cal = { updated: null, days: {} }; queue = []; }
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
if (state.demo) { const d = demoData(); state.tasks = d.tasks; state.cal = d.cal; queue = []; }
render();
sync(true);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
