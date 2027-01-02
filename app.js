// Finances - page for people with access (Maia, Janko, later others).
// The publishable key is public by design. Everything this page may see or do is decided
// by the database (schema api + rulebook in schema access). No secret lives here.
'use strict';

const SUPABASE_URL = 'https://htchaucctyjirvuvejmj.supabase.co';
const SUPABASE_KEY = 'sb_publishable_uFMvWba9-gaCQh-RCGhPNQ_aCV3oxyZ';

const sb = supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
  db: { schema: 'api' },
  auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});

const S = { me: null, entity: null, lookups: {}, tab: 'dash', drafts: {}, search: '', showDeleted: false };
const $ = (id) => document.getElementById(id);

// ---------- small DOM helper (text only, never HTML from data) ----------
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) {
    if (k === null || k === undefined || k === false) continue;
    e.appendChild(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return e;
}

// ---------- formatting (French / EU) ----------
const EUR = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' });
const MONTH = new Intl.DateTimeFormat('fr-FR', { month: 'short', year: 'numeric' });
function fmt(v, f) {
  if (v === null || v === undefined || v === '') return '';
  switch (f) {
    case 'eur': return EUR.format(Number(v));
    case 'eur0': return EUR.format(Number(v)); // amount without red / green
    case 'num': return Number(v).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    case 'hours': return Number(v).toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + ' h';
    case 'int': return String(Math.round(Number(v)));
    case 'pct': return (Number(v) <= 1.5 ? Number(v) * 100 : Number(v)).toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + ' %';
    case 'date': { const [y, m, d] = String(v).slice(0, 10).split('-'); return d ? `${d}.${m}.${y}` : String(v); }
    case 'month': { const d = new Date(String(v).slice(0, 10) + 'T12:00:00'); return isNaN(d) ? String(v) : MONTH.format(d); }
    default: return String(v);
  }
}
const sign = (v) => (Number(v) < 0 ? 'neg' : Number(v) > 0 ? 'pos' : '');
const today = () => new Date().toISOString().slice(0, 10);

// ---------- messages ----------
const ERR = [
  [/payment method not allowed/, 'Ce moyen de paiement ne vous est pas autorisé.'],
  [/synced with Janko/, 'Ligne synchronisée avec les comptes de Janko : modification impossible ici.'],
  [/transfer or linked pair/, 'Virement ou paire liée : demandez à Janko.'],
  [/forecast rows/, 'Les prévisions sont générées par des règles.'],
  [/entered by someone else/, 'Ligne saisie par quelqu\'un d\'autre.'],
  [/read only|no edit right/, 'Accès en lecture seule.'],
  [/access denied/, 'Accès refusé.'],
  [/not signed in|JWT/, 'Session expirée : reconnectez-vous.'],
  [/amount required/, 'Montant obligatoire.'],
  [/invalid date/, 'Date invalide.'],
  [/retrait:/, 'Retrait : modifiez la ligne du compte bancaire, ou supprimez puis ressaisissez.'],
  [/invalid line/, 'Une ligne du fichier est illisible : vérifiez les colonnes choisies.'],
  [/import not found/, 'Import introuvable ou déjà annulé.'],
  [/invalid message/, 'Message vide ou trop long.'],
  [/already recorded/, 'Déjà enregistré : écrivez une correction.'],
  [/row is deleted/, 'Ligne supprimée : restaurez-la d\'abord.'],
  [/Failed to fetch|NetworkError/, 'Pas de connexion. Réessayez.'],
];
function nice(msg) { for (const [re, t] of ERR) if (re.test(msg)) return t; return msg; }
let toastTimer;
function toast(msg, isErr) {
  const t = $('toast'); t.textContent = msg; t.className = isErr ? 'err' : ''; t.style.display = 'block';
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.style.display = 'none'), isErr ? 6000 : 2500);
}

async function call(fn, args) {
  const { data, error } = await sb.rpc(fn, args || {});
  if (error) throw new Error(nice(error.message || String(error)));
  return data;
}

// ---------- sheet (detail / forms) ----------
function openSheet(...content) {
  const p = $('panel'); p.textContent = '';
  p.appendChild(h('button', { class: 'close', 'aria-label': 'Fermer', onclick: closeSheet }, '×'));
  content.forEach((c) => { if (c) p.appendChild(c); });
  $('sheet').classList.add('open');
}
function closeSheet() { $('sheet').classList.remove('open'); }
$('sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') closeSheet(); });

// ---------- demo mode (invented data, schema showcase) ----------
// While it is open nothing real is on screen: no other space, no messages, no documents, no names.
// The address ends in #demo, so a reload or a bookmark opens the demo directly, never the real figures first.
const DEMO = 'showcase';
const demoOn = () => location.hash === '#demo';
function setDemo(on) {
  history.replaceState(null, '', location.pathname + location.search + (on ? '#demo' : ''));
  closeSheet(); $('main').textContent = '';
  S.entity = on ? DEMO : S.me.entities[0].entity; S.tab = 'dash'; S.search = ''; S.showDeleted = false;
  drawHeader(); render(); window.scrollTo(0, 0);
}
window.addEventListener('hashchange', () => { if (S.me) setDemo(demoOn()); });

// ---------- app shell ----------
let rendering = null;
function render() { rendering = (rendering || Promise.resolve()).then(doRender, doRender); return rendering; }

async function doRender() {
  const main = $('main');
  const { data: { session } } = await sb.auth.getSession();
  if (!session) {
    $('nav').hidden = true; $('who').textContent = ''; $('title').textContent = 'Finances';
    main.textContent = '';
    main.appendChild(h('div', { class: 'center' },
      h('p', {}, 'Connectez-vous avec votre compte Google.'),
      h('button', { class: 'btn', onclick: () => sb.auth.signInWithOAuth({
        provider: 'google', options: { redirectTo: location.origin + location.pathname } }) }, 'Se connecter avec Google')));
    return;
  }
  try {
    if (!S.me) {
      S.me = await call('me');
      if (!S.me.entities.length) throw new Error('Aucun accès configuré pour ce compte.');
      const first = pendingQ();
      if (demoOn() && !S.me.entities.some((x) => x.entity === DEMO)) history.replaceState(null, '', location.pathname);
      if (demoOn()) S.entity = DEMO;
      S.entity = S.entity || (first ? first.entity : S.me.entities[0].entity);
      if (journalOn()) call('journal').then((j) => { S.questions = j.questions; if (S.me) drawHeader(); }, () => {});
    }
  } catch (e) {
    main.textContent = '';
    main.appendChild(h('div', { class: 'center' }, h('p', {}, e.message),
      h('button', { class: 'btn light', onclick: signOut }, 'Se déconnecter')));
    return;
  }
  drawHeader();
  $('nav').hidden = false;
  showTab(S.tab);
}

async function signOut() { S.me = null; S.entity = null; S.docs = null; S.channel = null; S.questions = 0; S.drafts = {}; S.lookups = {}; await sb.auth.signOut(); }

// window "what Maia sees": a space of its own, view only
const PREVIEW = '__preview';
const inPreview = () => S.entity === PREVIEW;
function grant() { return S.me.entities.find((x) => x.entity === S.entity) || { label: `Ce que ${S.me.preview} voit`, role: 'viewer', features: ['overview'] }; }
function canWrite() { return grant().role === 'editor'; }
// questionnaire still to answer (for one entity, or any)
function pendingQ(entity) { return (demoOn() ? [] : S.me.questionnaires || []).find((q) => !q.submitted && (!entity || q.entity === entity)); }
// messages are shared by the people of one entity (family, France Aufguss), but open from every space
function hasChannel() { return !demoOn() && S.me.entities.some((x) => (x.features || []).includes('messages')); }
// short lines for Claude: Janko only, open from every space
function journalOn() { return !demoOn() && S.me.entities.some((x) => (x.features || []).includes('journal')); }
function feature(f) { return (grant().features || []).includes(f); }

function drawHeader() {
  const g = grant(), demo = demoOn();
  $('title').textContent = g.label;
  const who = $('who'); who.textContent = '';
  // a partner's space stays out of the switch of people who have other spaces
  const own = S.me.entities.filter((x) => !(x.features || []).includes('partner'));
  const spaces = (own.length ? own : S.me.entities).concat(S.me.preview ? [{ entity: PREVIEW, label: S.me.preview }] : []);
  const many = spaces.length > 1 && !demo;
  $('switch').hidden = !many;
  $('switch').textContent = '';
  if (many) spaces.forEach((x) => $('switch').appendChild(h('button', { type: 'button', class: x.entity === S.entity ? 'on' : '',
    'aria-pressed': String(x.entity === S.entity), onclick: () => { if (x.entity === DEMO) return setDemo(true); if (x.entity !== S.entity) { S.entity = x.entity; S.search = ''; render(); } } }, spaces.length > 2 ? x.label.split(' (')[0] : x.label)));
  who.appendChild(demo
    ? h('button', { class: 'btn light', style: 'padding:.3rem .6rem;margin-left:.4rem', onclick: () => { if (confirm('Quitter la démo ?')) setDemo(false); } }, 'Fermer la démo')
    : h('button', { class: 'btn light', style: 'padding:.3rem .6rem;margin-left:.4rem', onclick: signOut, title: S.me.name }, 'Quitter'));
  document.querySelectorAll('nav button').forEach((b) => {
    b.onclick = () => (b.dataset.tab === 'add' ? openForm() : showTab(b.dataset.tab));
    if (b.dataset.tab === 'msg') { b.hidden = !hasChannel(); b.textContent = S.me.unread ? `Messages (${S.me.unread})` : 'Messages'; }
    if (b.dataset.tab === 'add') b.hidden = !canWrite() || !!pendingQ(S.entity) || !!S.me.preview; // Janko enters with Claude
    if (b.dataset.tab === 'import') b.hidden = !(canWrite() && feature('import')) || !!pendingQ(S.entity);
    if (b.dataset.tab === 'ops') b.hidden = !!pendingQ(S.entity) || feature('overview');
    if (b.dataset.tab === 'docs') b.hidden = demo || !(S.me.preview || feature('documents'));
  });
  const jb = document.querySelector('nav [data-tab=journal]');
  jb.hidden = !journalOn(); jb.textContent = S.questions ? `Saisir (${S.questions})` : 'Saisir';
  if ((pendingQ(S.entity) && S.tab !== 'msg') || (S.tab === 'docs' && !S.me.preview && !feature('documents')) || (S.tab === 'import' && !feature('import')) || (S.tab === 'ops' && feature('overview'))) S.tab = 'dash';
}

function showTab(tab) {
  S.tab = tab;
  $('title').textContent = tab === 'docs' ? 'Documents' : tab === 'journal' ? 'Saisir' : grant().label;
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  refresh();
}

// ---------- dashboard ----------
async function drawDash() {
  if (inPreview()) return drawPreview();
  const main = $('main'); main.textContent = '';
  const quest = (S.me.questionnaires || []);
  const pending = pendingQ(S.entity);
  if (pending) {
    const card = h('section', { class: 'card' }, h('div', { class: 'muted' }, 'Chargement…')); main.appendChild(card);
    try { const nodes = await questionnaireForm(pending.key); card.textContent = ''; nodes.forEach((n) => card.appendChild(n)); }
    catch (e) { card.textContent = e.message; }
    return;
  }
  const entity = S.entity;
  const widgets = S.me.widgets.filter((w) => w.entity === S.entity);
  if (!widgets.length) { main.appendChild(h('div', { class: 'center muted' }, 'Aucun élément de tableau de bord.')); return; }
  if (demoOn()) main.appendChild(h('div', { class: 'example', style: 'margin-top:0' }, h('b', {}, 'DÉMO'), ' Toutes les données sont fictives.'));
  const slots = widgets.map((w) => {
    const c = h('section', { class: 'card' }, h('h2', {}, w.label), h('div', { class: 'muted' }, 'Chargement…'));
    main.appendChild(c); return [w, c];
  });
  for (const [w, c] of slots) {
    if (S.entity !== entity || S.tab !== 'dash') return;
    try { fillWidget(c, await call('widget', { p_widget_key: w.key }), w.description); }
    catch (e) { c.lastChild.textContent = e.message; }
  }
  if (S.entity !== entity || S.tab !== 'dash') return;
  quest.filter((q) => q.submitted && q.entity === S.entity).forEach((q) =>
    main.appendChild(h('button', { class: 'btn light', onclick: () => openQuestionnaire(q.key) }, q.title + ' : revoir mes réponses')));
}

// view only: rows of an overview or of the preview do not open anything
function fillWidget(card, d, description) {
  const still = inPreview() || feature('overview');
  card.lastChild.remove();
  if (description && d.entity !== 'family') card.appendChild(h('p', { class: 'muted', style: 'margin:0 0 .5rem' }, description));
  const rows = d.rows || [];
  const cols = d.columns || (rows[0] ? Object.keys(rows[0]).map((c) => ({ col: c, label: c, fmt: 'text' })) : []);
  if (!rows.length) { card.appendChild(h('div', { class: 'muted' }, 'Rien à afficher.')); return; }
  if (d.display === 'kpi') {
    const r = rows[0];
    card.appendChild(h('div', { class: 'kpi' }, cols.map((c) =>
      h('div', {}, h('small', {}, c.label), h('b', { class: c.fmt === 'eur' ? sign(r[c.col]) : '' }, fmt(r[c.col], c.fmt) || '–')))));
    return;
  }
  if (d.display === 'bars') { card.appendChild(bars(rows, cols)); return; }
  if (cols.some((c) => c.role === 'line')) { lineCharts(card, rows, cols); return; }
  const LIMIT = 12; let shown = LIMIT;
  const wrap = h('div', { class: 'scroll' });
  const more = h('button', { class: 'btn light more' });
  const draw = () => {
    wrap.textContent = '';
    const num = (c) => ['eur', 'eur0', 'num', 'hours', 'int', 'pct'].includes(c.fmt);
    wrap.appendChild(h('table', {},
      h('thead', {}, h('tr', {}, cols.map((c) => h('th', { class: num(c) ? 'num' : '' }, c.label)))),
      h('tbody', {}, rows.slice(0, shown).map((r) => h('tr', {
        class: r.transaction_id && !still ? 'click' : '', onclick: r.transaction_id && !still ? () => openDetail(r.transaction_id) : null },
        cols.map((c) => h('td', { class: (num(c) ? 'num ' : '') + (c.fmt === 'eur' ? sign(r[c.col]) : '') }, fmt(r[c.col], c.fmt))))))));
    more.hidden = rows.length <= shown;
    more.textContent = `Afficher plus (${rows.length - shown})`;
  };
  more.onclick = () => { shown += 50; draw(); };
  card.appendChild(wrap); card.appendChild(more); draw();
}

// one bar per row: value, with a mark at the planned amount (limit: more is too much, goal: more is fine)
function bars(rows, cols) {
  const by = (role) => cols.find((c) => c.role === role);
  const L = by('label'), V = by('value'), lim = by('limit'), T = lim || by('goal');
  const n = (r, c) => Math.max(0, Number(r[c.col]) || 0);
  const max = Math.max(...rows.map((r) => Math.max(n(r, V), n(r, T)))) || 1;
  const pc = (x) => `${Math.min(100, (x / max) * 100).toFixed(1)}%`;
  return h('div', {}, rows.map((r) => {
    const over = lim && n(r, V) > n(r, T) * 1.005;
    const text = `${fmt(r[V.col], V.fmt)} / ${fmt(r[T.col], T.fmt)}`;
    return h('div', { class: 'bar', title: `${r[L.col]} : ${V.label} ${fmt(r[V.col], V.fmt)}, ${T.label} ${fmt(r[T.col], T.fmt)}` },
      h('div', { class: 'l' }, h('span', {}, r[L.col], over ? h('span', { class: 'tag warn' }, 'dépassé') : null), h('span', {}, text)),
      h('div', { class: 'track', 'aria-hidden': 'true' },
        h('div', { class: 'fill' + (over ? ' over' : ''), style: `width:${pc(n(r, V))}` }),
        n(r, T) ? h('div', { class: 'mark', style: `left:calc(${pc(n(r, T))} - 2px)` }) : null));
  }), h('div', { class: 'muted', style: 'margin-top:.5rem' }, `Barre : ${V.label.toLowerCase()}. Trait vertical : ${T.label.toLowerCase()}.`));
}

// one chart per column with role line (first column = day). Solid = until today, dashed = forecast.
function lineCharts(card, rows, cols) {
  const D = cols[0].col, now = rows.reduce((a, r, i) => (r[D] <= today() ? i : a), 0);
  cols.filter((c) => c.role === 'line').forEach((c) => {
    const extra = cols.filter((x) => x.with === c.col);
    const val = (i) => Number(rows[i][c.col]);
    const read = h('div', { class: 'read', 'aria-live': 'polite' });
    const box = h('div', { class: 'plot', tabindex: '0', role: 'img' });
    const v = rows.map((_, i) => val(i));
    const low = v.indexOf(Math.min(...v)), under = v.findIndex((x, i) => i >= now && x < 0);
    const note = c.zero ? (under >= 0 ? `Sous zéro à partir du ${fmt(rows[under][D], 'date')}. ` : '') + `Plus bas : ${fmt(v[low], 'eur')} le ${fmt(rows[low][D], 'date')}.` : '';
    box.setAttribute('aria-label', `${c.label}, du ${fmt(rows[0][D], 'date')} au ${fmt(rows[rows.length - 1][D], 'date')}. Aujourd'hui ${fmt(v[now], 'eur')}, à la fin ${fmt(v[v.length - 1], 'eur')}. ${note}`);
    card.appendChild(h('div', { class: 'chart' }, h('h3', {}, c.label), read, box, note ? h('div', { class: under >= 0 ? 'lock' : 'muted' }, note) : null));
    drawLine(box, read, rows, D, c, extra, v, now);
  });
  const ends = rows.filter((r, i) => i === rows.length - 1 || rows[i + 1][D].slice(0, 7) !== r[D].slice(0, 7));
  const show = cols.slice(1);
  card.appendChild(h('div', { class: 'muted' }, 'Trait plein : réel. Pointillé : prévu. Touchez une courbe pour lire un jour.'));
  card.appendChild(h('details', { style: 'margin-top:.5rem' }, h('summary', {}, 'Chiffres en fin de mois'), h('div', { class: 'scroll' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, 'Jour'), show.map((c) => h('th', { class: 'num' }, c.label)))),
    h('tbody', {}, ends.map((r) => h('tr', {}, h('td', {}, fmt(r[D], 'date')), show.map((c) => h('td', { class: 'num' }, fmt(r[c.col], 'eur'))))))))));
}

function drawLine(box, read, rows, D, c, extra, v, now) {
  const E = (tag, at, text) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in at) e.setAttribute(k, at[k]); if (text) e.textContent = text; return e; };
  const n = rows.length, H = 190, T = 14, B = 22, R = 8;
  let lo = Math.min(...v), hi = Math.max(...v); if (c.zero) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
  const raw = ((hi - lo) || 1) / 4, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 5, 10].find((k) => k * mag >= raw) * mag;
  lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step; if (hi === lo) hi += step;
  const lab = (x) => Math.round(x).toLocaleString('fr-FR');
  const y = (x) => T + ((hi - x) / (hi - lo)) * (H - T - B);
  let W = 0, L = 0, x, cross, dot, at = now;
  const pick = (i) => {
    at = Math.max(0, Math.min(n - 1, i));
    cross.setAttribute('x1', x(at)); cross.setAttribute('x2', x(at)); dot.setAttribute('cx', x(at)); dot.setAttribute('cy', y(v[at]));
    read.textContent = '';
    read.append(h('b', {}, fmt(v[at], 'eur')), ` ${fmt(rows[at][D], 'date')}${at > now ? ' (prévu)' : at === now ? ' (aujourd\'hui)' : ''}`,
      extra.length ? h('div', { class: 'muted' }, extra.map((k) => `${k.label} ${fmt(rows[at][k.col], 'eur')}`).join(' · ')) : '');
  };
  const paint = () => {
    if (!box.clientWidth || box.clientWidth === W) return;
    W = box.clientWidth; box.textContent = '';
    const svg = E('svg', { width: W, height: H, 'aria-hidden': 'true' });
    const ticks = []; for (let t = lo; t <= hi + step / 2; t += step) ticks.push(t);
    L = Math.max(...ticks.map((t) => lab(t).length)) * 6.5 + 8; x = (i) => L + (i / Math.max(1, n - 1)) * (W - L - R);
    ticks.forEach((t) => {
      const zero = c.zero && Math.abs(t) < step / 1e3;
      svg.append(E('line', { x1: L, x2: W - R, y1: y(t), y2: y(t), stroke: zero ? 'var(--muted)' : 'var(--line)' }), E('text', { x: L - 6, y: y(t) + 4, 'text-anchor': 'end', class: 'ax' }, lab(t)));
    });
    let last = -99;
    rows.forEach((r, i) => {
      if (r[D].slice(8) !== '01' || x(i) - last < 46 || x(i) > W - 22) return;
      last = x(i);
      const m = new Date(r[D] + 'T12:00:00').toLocaleDateString('fr-FR', { month: 'short' });
      svg.append(E('line', { x1: x(i), x2: x(i), y1: H - B, y2: H - B + 4, stroke: 'var(--muted)' }), E('text', { x: x(i), y: H - 5, 'text-anchor': 'middle', class: 'ax' }, r[D].slice(5, 7) === '01' ? `${m} ${r[D].slice(2, 4)}` : m));
    });
    svg.append(E('line', { x1: x(now), x2: x(now), y1: T, y2: H - B, stroke: 'var(--muted)', 'stroke-dasharray': '2 3' }), E('text', { x: x(now) + 4, y: 10, class: 'ax' }, 'aujourd\'hui'));
    const path = (a, b) => { let d = ''; for (let i = a; i <= b; i++) d += `${d ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v[i]).toFixed(1)}`; return d; };
    const st = { fill: 'none', stroke: 'var(--brand)', 'stroke-width': 2, 'stroke-linejoin': 'round' };
    svg.append(E('path', { d: path(0, now), ...st })); if (now < n - 1) svg.append(E('path', { d: path(now, n - 1), ...st, 'stroke-dasharray': '5 3' }));
    cross = E('line', { y1: T, y2: H - B, stroke: 'var(--ink)', 'stroke-width': 1 }); dot = E('circle', { r: 4, fill: 'var(--brand)', stroke: '#fff', 'stroke-width': 2 });
    svg.append(cross, dot); box.appendChild(svg); pick(at);
  };
  const move = (e) => { if (x) pick(Math.round(((e.clientX - box.getBoundingClientRect().left - L) / (W - L - R)) * (n - 1))); };
  box.addEventListener('pointermove', move); box.addEventListener('pointerdown', move);
  box.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') pick(now); });
  box.addEventListener('keydown', (e) => { const k = { ArrowLeft: -1, ArrowRight: 1, PageUp: -30, PageDown: 30 }[e.key]; if (k) { e.preventDefault(); pick(at + k); } });
  new ResizeObserver(paint).observe(box); paint();
}

// ---------- what the other person sees (view only, no function) ----------
async function drawPreview() {
  const main = $('main'); main.textContent = '';
  const here = () => inPreview() && S.tab === 'dash';
  main.appendChild(h('div', { class: 'muted' }, 'Chargement…'));
  let P;
  try { P = await call('preview'); } catch (e) { if (here()) main.textContent = e.message; return; }
  if (!here()) return;
  const cur = P.entities.find((x) => x.entity === S.previewEntity) || P.entities[0];
  if (!cur) { main.textContent = ''; return; }
  main.textContent = '';
  main.appendChild(h('div', { class: 'lock' }, `Vue seule de la page de ${P.name} : rien n'y est modifiable.`));
  main.appendChild(h('div', { class: 'seg', role: 'group', 'aria-label': `Espaces de ${P.name}`, style: 'margin:.6rem 0' }, P.entities.map((x) =>
    h('button', { type: 'button', class: x === cur ? 'on' : '', 'aria-pressed': String(x === cur), onclick: () => { S.previewEntity = x.entity; showTab('dash'); } }, x.label))));
  if (cur.example) main.appendChild(h('div', { class: 'example' }, h('b', {}, 'EXEMPLE'), ` Chiffres inventés, pas ceux de ${P.name}.`));
  const q = P.questionnaires.find((x) => x.entity === cur.entity);
  if (q && !q.submitted) {
    main.appendChild(h('details', { class: 'card' }, h('summary', {}, `En ce moment, ${P.name} voit d'abord ce questionnaire (pas encore rempli)`),
      h('h2', { style: 'margin-top:.8rem' }, q.title), h('p', { class: 'muted' }, q.intro),
      q.questions.map((x) => h('fieldset', { disabled: true }, h('legend', {}, x.label), x.help ? h('div', { class: 'muted' }, x.help) : null,
        (x.options || []).map((o) => h('label', { class: 'opt' }, h('input', { type: x.type === 'multi' ? 'checkbox' : 'radio' }), o.label)),
        x.options ? null : h('div', { class: 'muted' }, '(réponse libre)')))));
    main.appendChild(h('p', { class: 'muted' }, 'Ensuite, son tableau :'));
  }
  const slots = P.widgets.filter((w) => w.entity === cur.entity).map((w) => {
    const c = h('section', { class: 'card' }, h('h2', {}, w.label, cur.example ? h('span', { class: 'tag warn' }, 'exemple') : null), h('div', { class: 'muted' }, 'Chargement…'));
    main.appendChild(c); return [w, c];
  });
  for (const [w, c] of slots) {
    if (!here() || !c.isConnected) return;
    try { const d = await call('preview_widget', { p_widget_key: w.key }); if (!c.isConnected) return; fillWidget(c, d, w.description); }
    catch (e) { c.lastChild.textContent = e.message; }
  }
}

// ---------- documents (Supabase Storage, one private bucket per space) ----------
const KINDS = [['statements', 'Relevés bancaires'], ['csv', 'Fichiers CSV'], ['bills', 'Factures et tickets'], ['other', 'Autres']];
async function drawDocs() {
  const main = $('main'); main.textContent = '';
  const card = h('section', { class: 'card' }, h('h2', {}, 'Documents'), h('div', { class: 'muted' }, 'Chargement…')); main.appendChild(card);
  let spaces;
  try { spaces = await call('document_spaces'); } catch (e) { card.lastChild.textContent = e.message; return; }
  if (!spaces.length) { card.lastChild.textContent = 'Aucun espace de documents.'; return; }
  card.lastChild.remove();
  const space = h('select', { 'aria-label': 'Espace' }, spaces.map((x) => h('option', { value: x.bucket }, x.label)));
  const kind = h('select', { 'aria-label': 'Type' }, KINDS.map(([v, t]) => h('option', { value: v }, t)));
  if (S.docs) { if (spaces.some((x) => x.bucket === S.docs.bucket)) space.value = S.docs.bucket; kind.value = S.docs.kind; }
  const list = h('div', {});
  const date = h('input', { type: 'date', value: today() });
  const file = h('input', { type: 'file', 'aria-label': 'Fichier' });
  const send = h('button', { class: 'btn', type: 'button' }, 'Envoyer');
  const up = h('div', {}, h('div', { class: 'row' }, h('div', {}, h('label', {}, 'Date du document'), date), h('div', {}, h('label', {}, 'Fichier (25 Mo maximum)'), file)), h('div', { class: 'actions' }, send));
  let turn = 0;
  const load = async () => {
    const my = ++turn; const store = sb.storage.from(space.value); const k = kind.value;
    S.docs = { bucket: space.value, kind: k };
    up.hidden = !spaces.find((x) => x.bucket === space.value).can_upload;
    list.textContent = 'Chargement…';
    try {
      const ls = async (path) => { const { data, error } = await store.list(path, { limit: 1000 }); if (error) throw new Error(nice(error.message)); return data; };
      const top = await ls(k); const files = top.filter((x) => x.id).map((x) => [k, x]);
      for (const y of top.filter((x) => !x.id)) (await ls(`${k}/${y.name}`)).filter((x) => x.id).forEach((x) => files.push([`${k}/${y.name}`, x]));
      if (my !== turn) return;
      files.sort((a, b) => (a[1].name < b[1].name ? 1 : -1));
      list.textContent = '';
      if (!files.length) { list.appendChild(h('div', { class: 'muted' }, 'Aucun document ici.')); return; }
      files.forEach(([dir, f]) => list.appendChild(h('div', { class: 'op', style: 'cursor:default' },
        h('div', { class: 'main' }, h('div', { class: 't' }, f.name), h('div', { class: 's' }, `${dir.split('/')[1] || ''} · ${Math.max(1, Math.round(((f.metadata || {}).size || 0) / 1024))} Ko`)),
        h('button', { class: 'btn light', type: 'button', 'aria-label': `Ouvrir ${f.name}`, onclick: async () => {
          const w = window.open('', '_blank'); // opened on the click itself, otherwise phones block it
          const { data, error } = await store.createSignedUrl(`${dir}/${f.name}`, 60);
          if (error) { if (w) w.close(); return toast(nice(error.message), true); }
          if (w) { w.opener = null; w.location.replace(data.signedUrl); } else location.assign(data.signedUrl);
        } }, 'Ouvrir'))));
    } catch (e) { if (my === turn) list.textContent = e.message; }
  };
  send.onclick = async () => {
    const f = file.files[0];
    if (!f || !date.value) return toast('Choisissez un fichier et une date.', true);
    if (f.size > 25 * 1024 * 1024) return toast('Fichier trop volumineux (25 Mo maximum).', true);
    const clean = f.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\d{4}-\d{2}-\d{2}_/, '').slice(-80);
    send.disabled = true;
    const { error } = await sb.storage.from(space.value).upload(`${kind.value}/${date.value.slice(0, 4)}/${date.value}_${clean}`, f);
    send.disabled = false;
    if (error) return toast(/exists|duplicate/i.test(error.message) ? 'Un document porte déjà ce nom : renommez le fichier.' : nice(error.message), true);
    file.value = ''; toast('Document envoyé'); load();
  };
  space.onchange = kind.onchange = load;
  card.appendChild(h('div', { class: 'row' }, spaces.length > 1 ? space : null, kind)); card.appendChild(up);
  main.appendChild(h('section', { class: 'card' }, list));
  load();
}

// ---------- operations list ----------
let searchTimer;
async function drawOps() {
  const main = $('main'); main.textContent = '';
  const list = h('div', {}, h('div', { class: 'muted' }, 'Chargement…'));
  const search = h('input', { type: 'search', placeholder: 'Rechercher (tiers, catégorie, note, montant)…', value: S.search,
    oninput: (e) => { S.search = e.target.value; clearTimeout(searchTimer); searchTimer = setTimeout(() => loadOps(list), 350); } });
  const del = h('label', { style: 'display:flex;gap:.4rem;align-items:center;margin:.5rem 0' },
    h('input', { type: 'checkbox', style: 'width:auto', checked: S.showDeleted, onchange: (e) => { S.showDeleted = e.target.checked; loadOps(list); } }),
    'Afficher les lignes supprimées');
  main.appendChild(h('section', { class: 'card' }, search, del, list));
  loadOps(list);
}

async function loadOps(list) {
  try {
    const ops = await call('operations', { p_entity: S.entity, p_limit: 200, p_include_deleted: S.showDeleted, p_search: S.search || null });
    list.textContent = '';
    if (!ops.length) { list.appendChild(h('div', { class: 'muted' }, 'Aucune opération.')); return; }
    ops.forEach((o) => list.appendChild(h('div', { class: 'op' + (o.deleted_at ? ' deleted' : ''), onclick: () => openDetail(o.transaction_id) },
      h('div', { class: 'main' },
        h('div', { class: 't' }, o.contra_account || o.sub_category || '(sans tiers)',
          o.phase === 'PENDING' ? h('span', { class: 'tag warn' }, 'en attente') : null,
          o.to_review ? h('span', { class: 'tag warn' }, 'à vérifier') : null,
          o.n_comments > 0 ? h('span', { class: 'tag' }, `💬 ${o.n_comments}`) : null,
          o.lock_reason && !demoOn() ? h('span', { class: 'tag' }, '🔒') : null),
        h('div', { class: 's' }, `${fmt(o.date_action, 'date')} · ${o.sub_category} · ${o.payment_method}${o.entered_by ? ' · ' + o.entered_by : ''}`),
        o.note ? h('div', { class: 'n' }, o.note) : o.description ? h('div', { class: 'n muted' }, o.description) : null),
      h('div', { class: 'a ' + sign(o.amount) }, fmt(o.amount, 'eur')))));
  } catch (e) { list.textContent = ''; list.appendChild(h('div', { class: 'muted' }, e.message)); }
}

function refresh() { if (S.tab === 'ops') drawOps(); else if (S.tab === 'import') drawImport(); else if (S.tab === 'msg') drawMessages(); else if (S.tab === 'docs') drawDocs(); else if (S.tab === 'journal') drawJournal(); else drawDash(); }

// ---------- detail ----------
async function openDetail(id) {
  openSheet(h('div', { class: 'muted' }, 'Chargement…'));
  let o;
  try { o = await call('operation', { p_entity: S.entity, p_transaction_id: id }); }
  catch (e) { openSheet(h('p', {}, e.message)); return; }
  const F = [['Date', fmt(o.date_action, 'date')], ['Date banque', fmt(o.date_accounting, 'date') || '—'],
    ['Montant', fmt(o.amount, 'eur')], ['Moyen', o.payment_method], ['Tiers', o.contra_account || '—'],
    ['Catégorie', o.sub_category], ['Note', o.note || '—'], ['Libellé banque', o.description || '—'],
    ['Statut', { EXECUTED: 'Exécutée', PENDING: 'En attente de la banque', FORECAST: 'Prévision' }[o.phase] || o.phase],
    ['Saisie par', o.entered_by], ['N°', o.transaction_id]];
  const actions = h('div', { class: 'actions' });
  if (!o.lock_reason) {
    if (o.deleted_at) actions.appendChild(h('button', { class: 'btn', onclick: () => act('restore_operation', o.transaction_id, 'Ligne restaurée') }, 'Restaurer'));
    else {
      actions.appendChild(h('button', { class: 'btn', onclick: () => openForm(o) }, 'Modifier'));
      actions.appendChild(h('button', { class: 'btn danger', onclick: () => {
        if (confirm('Supprimer cette ligne ? (elle reste restaurable)')) act('delete_operation', o.transaction_id, 'Ligne supprimée');
      } }, 'Supprimer'));
    }
  }
  const comments = h('div', {}, (o.comments || []).map((c) =>
    h('div', { class: 'comment' }, h('div', {}, c.body), h('small', {}, `${c.by} · ${new Date(c.at).toLocaleString('fr-FR')}`))));
  const box = h('textarea', { placeholder: 'Ajouter un commentaire…', maxlength: '2000' });
  const send = h('button', { class: 'btn light', onclick: async () => {
    if (!box.value.trim()) return;
    send.disabled = true;
    try { await call('add_comment', { p_entity: S.entity, p_transaction_id: o.transaction_id, p_body: box.value }); toast('Commentaire ajouté'); openDetail(o.transaction_id); refresh(); }
    catch (e) { toast(e.message, true); send.disabled = false; }
  } }, 'Envoyer');
  openSheet(
    h('h2', { class: sign(o.amount) }, fmt(o.amount, 'eur'), o.deleted_at ? ' (supprimée)' : ''),
    o.lock_reason && !demoOn() ? h('div', { class: 'lock' }, '🔒 ' + o.lock_reason) : null,
    h('dl', {}, F.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
    actions,
    ...(demoOn() ? [] : [h('h3', { style: 'font-size:.95rem;margin-top:1.2rem' }, 'Commentaires'),
    comments, box, h('div', { class: 'actions' }, send)]));
}

async function act(fn, id, okMsg) {
  try { await call(fn, { p_entity: S.entity, p_transaction_id: id }); toast(okMsg); closeSheet(); refresh(); }
  catch (e) { toast(e.message, true); }
}

// ---------- entry / edit form ----------
async function getLookups() {
  if (!S.lookups[S.entity]) S.lookups[S.entity] = await call('lookups', { p_entity: S.entity });
  return S.lookups[S.entity];
}

async function openForm(o) {
  let L;
  try { L = await getLookups(); } catch (e) { toast(e.message, true); return; }
  const editing = !!o;
  let isOut = editing ? Number(o.amount) < 0 : true;

  const seg = h('div', { class: 'seg' });
  const segBtns = [['Dépense', true], ['Recette', false]].map(([t, v]) => h('button', { type: 'button', onclick: () => { isOut = v; paint(); } }, t));
  segBtns.forEach((b) => seg.appendChild(b));
  const paint = () => segBtns.forEach((b, i) => b.classList.toggle('on', (i === 0) === isOut));
  paint();

  const amount = h('input', { type: 'text', inputmode: 'decimal', placeholder: '0,00', value: editing ? String(Math.abs(o.amount)).replace('.', ',') : '' });
  const date = h('input', { type: 'date', value: editing ? o.date_action : today(), max: today() });
  const pm = h('select', {}, h('option', { value: '' }, '— choisir —'),
    L.payment_methods.map((p) => h('option', { value: p.name, selected: editing && p.name === o.payment_method }, p.name)));
  if (editing && !L.payment_methods.some((p) => p.name === o.payment_method)) pm.appendChild(h('option', { value: o.payment_method, selected: true }, o.payment_method));
  const dlId = 'contras';
  const contra = h('input', { list: dlId, placeholder: 'ex. MAIF, École…', value: editing ? (o.contra_account || '') : '', autocomplete: 'off' });
  const dl = h('datalist', { id: dlId }, L.contra_accounts.map((c) => h('option', { value: c.name })));
  const groups = {};
  L.sub_categories.forEach((s) => (groups[s.category] = groups[s.category] || []).push(s.name));
  const sub = h('select', {}, h('option', { value: '' }, '— choisir —'),
    Object.keys(groups).sort().map((g) => h('optgroup', { label: g }, groups[g].map((n) => h('option', { value: n, selected: editing && n === o.sub_category }, n)))));
  contra.addEventListener('change', () => {
    const c = L.contra_accounts.find((x) => x.name.toLowerCase() === contra.value.trim().toLowerCase());
    if (c) { contra.value = c.name; if (c.default_sub_category && !sub.value) sub.value = c.default_sub_category; }
  });
  const bankDate = h('input', { type: 'date', value: editing ? (o.date_accounting || '') : '' });
  const note = h('input', { type: 'text', maxlength: '500', value: editing ? (o.note || '') : '' });
  const save = h('button', { class: 'btn', type: 'button' }, editing ? 'Enregistrer' : 'Ajouter');

  save.onclick = async () => {
    const n = Number(amount.value.replace(/\s/g, '').replace(',', '.'));
    if (!n || n <= 0) return toast('Montant invalide (nombre positif).', true);
    if (!pm.value) return toast('Choisissez le moyen de paiement.', true);
    if (!sub.value) return toast('Choisissez la catégorie.', true);
    if (contra.value.trim() && !L.contra_accounts.some((c) => c.name === contra.value.trim()))
      if (!feature('free_contra')) return toast('Tiers inconnu : choisissez dans la liste ou laissez vide (et ajoutez-le en note).', true);
    const amt = isOut ? -n : n;
    save.disabled = true;
    try {
      if (!editing) {
        const r = await call('add_operation', { p_entity: S.entity, p_amount: amt, p_payment_method: pm.value,
          p_contra_account: contra.value.trim() || null, p_sub_category: sub.value, p_date_action: date.value,
          p_date_accounting: bankDate.value || null, p_note: note.value.trim() || null, p_tag: null });
        toast(`Ajouté (${r.phase === 'PENDING' ? 'en attente de la banque' : 'exécuté'})`);
      } else {
        const ch = {};
        const put = (k, v, old) => { if ((v ?? null) !== (old ?? null)) ch[k] = v; };
        if (Number(o.amount) !== amt) ch.amount = amt;
        put('payment_method', pm.value, o.payment_method);
        put('contra_account', contra.value.trim() || null, o.contra_account);
        put('sub_category', sub.value, o.sub_category);
        put('date_action', date.value, o.date_action);
        put('date_accounting', bankDate.value || null, o.date_accounting);
        put('note', note.value.trim() || null, o.note);
        if (!Object.keys(ch).length) { toast('Aucun changement'); save.disabled = false; return; }
        await call('update_operation', { p_entity: S.entity, p_transaction_id: o.transaction_id, p_changes: ch });
        toast('Modifié');
      }
      if (feature('free_contra')) delete S.lookups[S.entity];
      closeSheet(); refresh();
    } catch (e) { toast(e.message, true); save.disabled = false; }
  };

  openSheet(
    h('h2', {}, editing ? 'Modifier l\'opération' : 'Nouvelle opération'),
    seg,
    h('label', {}, 'Montant (€)'), amount,
    h('div', { class: 'row' }, h('div', {}, h('label', {}, 'Date'), date), h('div', {}, h('label', {}, 'Date banque (si connue)'), bankDate)),
    h('label', {}, 'Moyen de paiement'), pm,
    h('label', {}, 'Tiers'), contra, dl,
    h('label', {}, 'Catégorie'), sub,
    h('label', {}, 'Note'), note,
    h('p', { class: 'muted' }, 'Carte ou virement sans date banque : la ligne reste « en attente » jusqu\'au relevé.'),
    h('div', { class: 'actions' }, save, h('button', { class: 'btn light', type: 'button', onclick: closeSheet }, 'Annuler')));
  if (!editing) setTimeout(() => amount.focus(), 50);
}

// ---------- questionnaire ----------
async function openQuestionnaire(key) {
  openSheet(h('div', { class: 'muted' }, 'Chargement…'));
  try { openSheet(...await questionnaireForm(key)); } catch (e) { openSheet(h('p', {}, e.message)); }
}

async function questionnaireForm(key) {
  const q = await call('questionnaire', { p_key: key });
  const known = S.drafts[key] || q.answers; // unsaved answers survive a switch to the other space
  const read = {};
  const fields = q.questions.map((x) => {
    const old = known[x.key];
    const help = x.help ? h('div', { class: 'muted' }, x.help) : null;
    if (x.type === 'choice' || x.type === 'multi') {
      const multi = x.type === 'multi';
      const inputs = x.options.map((o) => h('input', { type: multi ? 'checkbox' : 'radio', name: 'q_' + x.key, value: o.value,
        checked: multi ? (old || []).includes(o.value) : old === o.value }));
      read[x.key] = () => { const v = inputs.filter((i) => i.checked).map((i) => i.value); return multi ? (v.length ? v : null) : (v[0] || null); };
      return h('fieldset', {}, h('legend', {}, x.label), help, x.options.map((o, i) => h('label', { class: 'opt' }, inputs[i], o.label)));
    }
    const el = x.type === 'longtext' ? h('textarea', { maxlength: '8000', 'aria-label': x.label }) : h('input', { type: 'text', maxlength: '300', 'aria-label': x.label });
    el.value = old || '';
    read[x.key] = () => el.value.trim() || null;
    return h('fieldset', {}, h('legend', {}, x.label), help, el);
  });
  const save = h('button', { class: 'btn', type: 'button' }, 'Enregistrer');
  const collect = () => {
    const answers = {};
    for (const k of Object.keys(read)) { const v = read[k](); if (v !== null) answers[k] = v; }
    return answers;
  };
  fields.forEach((f) => ['input', 'change'].forEach((ev) => f.addEventListener(ev, () => { S.drafts[key] = collect(); })));
  save.onclick = async () => {
    const answers = collect();
    save.disabled = true;
    try {
      await call('save_questionnaire', { p_key: key, p_answers: answers });
      const m = S.me.questionnaires.find((y) => y.key === key); if (m) m.submitted = true;
      delete S.drafts[key];
      toast('Réponses enregistrées'); closeSheet(); drawHeader(); showTab(S.tab); window.scrollTo(0, 0);
    } catch (e) { toast(e.message, true); save.disabled = false; }
  };
  return [h('h2', {}, q.title), h('p', { class: 'muted' }, q.intro), ...fields, h('div', { class: 'actions' }, save)];
}

// ---------- messages ----------
async function drawMessages() {
  const main = $('main'); main.textContent = '';
  const wait = h('div', { class: 'muted' }, 'Chargement…'); main.appendChild(wait);
  let chans;
  try { chans = await call('channels'); } catch (e) { wait.textContent = e.message; return; }
  if (S.tab !== 'msg' || !wait.isConnected) return;
  const cur = chans.find((c) => c.channel === S.channel) || chans.find((c) => c.unread) || chans[0];
  main.textContent = '';
  if (!cur) return;
  const channel = S.channel = cur.channel;
  if (chans.length > 1) main.appendChild(h('div', { class: 'seg', role: 'group', 'aria-label': 'Conversation', style: 'margin-bottom:.8rem' }, chans.map((c) =>
    h('button', { type: 'button', class: c === cur ? 'on' : '', 'aria-pressed': String(c === cur), onclick: () => { S.channel = c.channel; drawMessages(); } },
      c.label.split(' (')[0] + (c.unread && c !== cur ? ` (${c.unread})` : '')))));
  const draft = 'msg_' + channel, family = channel === 'family';
  const box = h('textarea', { maxlength: '4000', 'aria-label': 'Nouveau message', placeholder: family ? 'Une idée, un changement souhaité, une note qui manque…' : 'Votre message…' });
  box.value = S.drafts[draft] || '';
  box.addEventListener('input', () => { S.drafts[draft] = box.value; });
  const send = h('button', { class: 'btn', type: 'button', onclick: async () => {
    if (!box.value.trim()) return;
    send.disabled = true;
    try { await call('add_message', { p_channel: channel, p_body: box.value }); delete S.drafts[draft]; toast('Message envoyé'); drawMessages(); }
    catch (e) { toast(e.message, true); send.disabled = false; }
  } }, 'Envoyer');
  main.appendChild(h('section', { class: 'card' }, h('h2', {}, 'Messages'),
    h('p', { class: 'muted' }, (cur.people.length ? `Visibles par vous et ${cur.people.join(', ')}.` : 'Visibles par vous seul pour le moment.') + (family ? ' Pour une opération précise, le commentaire dans sa fiche reste le plus simple.' : '')),
    box, h('div', { class: 'actions' }, send)));
  const list = h('section', { class: 'card' }, h('div', { class: 'muted' }, 'Chargement…')); main.appendChild(list);
  const change = async (id, action) => { try { await call('set_message', { p_message_id: id, p_action: action }); drawMessages(); } catch (e) { toast(e.message, true); } };
  try {
    const ms = await call('messages', { p_channel: channel });
    if (S.tab !== 'msg' || !list.isConnected) return;
    const left = chans.reduce((n, c) => n + (c === cur ? 0 : c.unread), 0);
    if (S.me.unread !== left) { S.me.unread = left; drawHeader(); }
    list.textContent = '';
    if (!ms.length) { list.appendChild(h('div', { class: 'muted' }, 'Aucun message pour le moment.')); return; }
    ms.forEach((m) => list.appendChild(h('div', { class: 'msg' + (m.done ? ' done' : '') },
      h('div', { class: 'b' }, m.body),
      h('div', { class: 'f' }, h('span', { class: 'muted' }, `${m.by} · ${new Date(m.at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}`),
        m.done ? h('span', { class: 'tag' }, 'traité') : null,
        h('button', { class: 'btn light', type: 'button', onclick: () => change(m.message_id, m.done ? 'reopen' : 'done') }, m.done ? 'Rouvrir' : 'Marquer traité'),
        m.mine ? h('button', { class: 'btn light', type: 'button', onclick: () => { if (confirm('Supprimer ce message ?')) change(m.message_id, 'delete'); } }, 'Supprimer') : null))));
  } catch (e) { list.textContent = e.message; }
}

// ---------- short lines (money, time), recorded once a day by Claude ----------
async function drawJournal() {
  const main = $('main'); main.textContent = '';
  const box = h('textarea', { maxlength: '4000', rows: '4', 'aria-label': 'Nouvelles lignes', placeholder: 'boulanger 4,50 CB moi\ncourses 32 wallet fam\n9h-11h OYA' });
  box.value = S.drafts.journal || '';
  box.addEventListener('input', () => { S.drafts.journal = box.value; });
  const send = h('button', { class: 'btn', type: 'button', onclick: async () => {
    if (!box.value.trim()) return;
    send.disabled = true;
    try { const x = await call('add_journal', { p_body: box.value }); delete S.drafts.journal; toast(x.n > 1 ? `${x.n} lignes notées` : 'Noté'); drawJournal(); }
    catch (e) { toast(e.message, true); send.disabled = false; }
  } }, 'Noter');
  const last = h('span', { class: 'muted' });
  main.appendChild(h('section', { class: 'card' }, h('h2', {}, 'Argent et temps'),
    h('p', { class: 'muted', style: 'margin-top:0' }, 'Une ligne par opération ou activité. Sans date : aujourd\'hui. Visible par vous seul.'),
    box, h('div', { class: 'actions', style: 'align-items:center' }, send, last)));
  const list = h('div', {}, h('div', { class: 'muted' }, 'Chargement…')); main.appendChild(list);
  let j;
  try { j = await call('journal'); } catch (e) { list.textContent = e.message; return; }
  if (S.tab !== 'journal' || !list.isConnected) return;
  S.questions = j.questions; drawHeader();
  last.textContent = j.last_check ? 'Dernier contrôle : ' + new Date(j.last_check).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : 'Contrôle chaque matin';
  list.textContent = '';
  [['question', 'À préciser'], ['new', 'En attente du contrôle'], ['done', 'Enregistré']].forEach(([st, title]) => {
    const rows = j.entries.filter((x) => x.status === st);
    if (rows.length) list.appendChild(h('section', { class: 'card' }, h('h2', {}, title), rows.map(journalRow)));
  });
}

function journalRow(x) {
  const act = async (fn, args, ok) => { try { await call(fn, args); toast(ok); drawJournal(); } catch (e) { toast(e.message, true); } };
  const key = 'journal' + x.id;
  const input = h('input', { type: 'text', maxlength: '1000', 'aria-label': `Réponse pour : ${x.body}`, placeholder: x.status === 'done' ? 'Correction…' : 'Réponse…', oninput: (e) => { S.drafts[key] = e.target.value; } });
  input.value = S.drafts[key] || '';
  const form = h('form', { class: 'row', style: 'margin-top:.4rem', hidden: x.status !== 'question' && !input.value, onsubmit: (e) => {
    e.preventDefault(); if (!input.value.trim()) return;
    const v = input.value; delete S.drafts[key]; act('reply_journal', { p_entry_id: x.id, p_body: v }, 'Noté');
  } }, input, h('button', { class: 'btn', type: 'submit', style: 'flex:0 0 auto' }, 'OK'));
  return h('div', { class: 'msg' }, h('div', { class: 'b' }, x.body), x.result ? h('div', { class: 'muted' }, x.result) : null,
    x.dialog.map((d) => h('div', { class: 'comment' }, h('small', {}, d.by === 'jan' ? 'Vous : ' : 'Claude : '), d.text)), form,
    h('div', { class: 'f' }, h('span', { class: 'muted' }, new Date(x.at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })),
      x.status !== 'question' ? h('button', { class: 'btn light', type: 'button', onclick: () => { form.hidden = false; input.focus(); } }, x.status === 'done' ? 'Corriger' : 'Préciser') : null,
      !x.recorded ? h('button', { class: 'btn light', type: 'button', onclick: () => act('cancel_journal', { p_entry_id: x.id }, 'Annulé') }, 'Annuler') : null));
}

// ---------- bank statement import ----------
async function drawImport() {
  const main = $('main'); main.textContent = '';
  const box = h('div', {});
  const file = h('input', { type: 'file', accept: '.csv,.txt,text/csv', 'aria-label': 'Fichier CSV' });
  file.onchange = async () => {
    const f = file.files[0]; if (!f) return;
    box.textContent = '';
    if (f.size > 5e6) { toast('Fichier trop volumineux (5 Mo maximum).', true); return; }
    const p = BankCsv.parse(BankCsv.decode(await f.arrayBuffer()));
    if (!p) { toast('Aucune opération trouvée. Le fichier doit être un CSV.', true); return; }
    drawMapping(box, p, f.name);
  };
  main.appendChild(h('section', { class: 'card' }, h('h2', {}, 'Importer un relevé'),
    h('p', { class: 'muted' }, 'Fichier CSV téléchargé sur le site de la banque, même pour une période passée. Une opération déjà importée n\'est jamais ajoutée deux fois.'),
    file, box));

  const d = h('input', { type: 'date', max: today(), value: today() });
  const b = h('input', { type: 'text', inputmode: 'decimal', placeholder: '0,00' });
  const ok = h('button', { class: 'btn light', type: 'button', onclick: async () => {
    const v = BankCsv.amount(b.value);
    if (v === null || !d.value) return toast('Date ou montant invalide.', true);
    ok.disabled = true; await fixBalance(d.value, v); ok.disabled = false;
  } }, 'Caler le solde');
  main.appendChild(h('section', { class: 'card' }, h('h2', {}, 'Solde connu'),
    h('p', { class: 'muted' }, 'Le solde affiché par la banque à la fin d\'un jour donné. Tous les autres soldes sont calculés à partir de lui.'),
    h('div', { class: 'row' }, h('div', {}, h('label', {}, 'Date'), d), h('div', {}, h('label', {}, 'Solde (€)'), b)), h('div', { class: 'actions' }, ok)));

  const hist = h('section', { class: 'card' }, h('h2', {}, 'Imports précédents')); main.appendChild(hist);
  try {
    const list = await call('imports', { p_entity: S.entity });
    if (!list.length) hist.appendChild(h('div', { class: 'muted' }, 'Aucun import pour le moment.'));
    list.forEach((i) => hist.appendChild(h('div', { class: 'op' + (i.undone_at ? ' deleted' : ''), style: 'cursor:default' },
      h('div', { class: 'main' }, h('div', { class: 't' }, i.file_name || 'Relevé'),
        h('div', { class: 's' }, `${fmt(i.imported_at, 'date')} · ${i.n_created} ajoutées · ${i.n_matched} rapprochées · ${i.n_known} déjà connues`)),
      i.undone_at ? null : h('button', { class: 'btn light', type: 'button', onclick: async () => {
        if (!confirm('Annuler cet import ? Les lignes qu\'il a ajoutées seront supprimées.')) return;
        try { await call('undo_import', { p_entity: S.entity, p_import_id: i.import_id }); toast('Import annulé'); drawImport(); } catch (e) { toast(e.message, true); }
      } }, 'Annuler'))));
  } catch (e) { hist.appendChild(h('div', { class: 'muted' }, e.message)); }
}

async function fixBalance(date, balance) {
  try { await call('set_known_balance', { p_entity: S.entity, p_date: date, p_balance: balance }); toast(`Solde calé : ${fmt(balance, 'eur')} au ${fmt(date, 'date')}`); return true; }
  catch (e) { toast(e.message, true); return false; }
}

function drawMapping(box, p, name) {
  const map = { ...p.map };
  const preview = h('div', {});
  const go = h('button', { class: 'btn', type: 'button' }, 'Importer');
  let cur;
  const pick = (key, label, optional) => {
    const sel = h('select', { onchange: (e) => { map[key] = Number(e.target.value); show(); } },
      h('option', { value: '-1' }, optional ? '— aucune —' : '— choisir —'),
      p.cols.map((c, i) => h('option', { value: String(i), selected: map[key] === i }, c)));
    return h('div', {}, h('label', {}, label), sel);
  };
  const show = () => {
    cur = BankCsv.lines(p, map);
    preview.textContent = '';
    const l = cur.lines;
    const sum = (f) => l.filter(f).reduce((a, x) => a + x.amount, 0);
    go.disabled = !l.length || map.date < 0;
    if (!l.length) { preview.appendChild(h('div', { class: 'lock' }, 'Aucune ligne lisible avec ces colonnes.')); return; }
    const days = l.map((x) => x.d).sort();
    preview.appendChild(h('p', {}, `${l.length} opérations du ${fmt(days[0], 'date')} au ${fmt(days[days.length - 1], 'date')}. Entrées ${fmt(sum((x) => x.amount > 0), 'eur')}, sorties ${fmt(sum((x) => x.amount < 0), 'eur')}.`));
    if (cur.skipped) preview.appendChild(h('div', { class: 'lock' }, `${cur.skipped} lignes du fichier sans date ou sans montant seront ignorées.`));
    preview.appendChild(h('div', { class: 'scroll' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Date'), h('th', {}, 'Libellé'), h('th', { class: 'num' }, 'Montant'))),
      h('tbody', {}, l.slice(0, 6).map((x) => h('tr', {}, h('td', {}, fmt(x.d, 'date')), h('td', {}, x.label), h('td', { class: 'num ' + sign(x.amount) }, fmt(x.amount, 'eur'))))))));
  };
  go.onclick = async () => {
    go.disabled = true;
    const { lines, end } = cur; const SIZE = 200; let id = null, res = null;
    try {
      for (let i = 0; i < lines.length; i += SIZE) {
        go.textContent = `Import… ${Math.round((i / lines.length) * 100)} %`;
        res = await call('import_statement', { p_entity: S.entity, p_file_name: name, p_import_id: id, p_lines: lines.slice(i, i + SIZE) });
        id = res.import_id;
      }
    } catch (e) {
      toast(e.message + (id ? ' Relancez le même fichier : les lignes déjà importées seront reconnues.' : ''), true);
      go.disabled = false; go.textContent = 'Importer'; return;
    }
    delete S.lookups[S.entity];
    box.textContent = '';
    box.appendChild(h('p', {}, `${res.n_created} opérations ajoutées, ${res.n_matched} rapprochées d'une saisie, ${res.n_known} déjà connues. ${res.n_to_classify} à classer.`));
    const acts = h('div', { class: 'actions' });
    if (end && end.date <= today()) {
      const b = h('button', { class: 'btn', type: 'button', onclick: async () => { b.disabled = true; if (await fixBalance(end.date, end.balance)) b.remove(); else b.disabled = false; } },
        `Caler le solde : ${fmt(end.balance, 'eur')} au ${fmt(end.date, 'date')}`);
      acts.appendChild(b);
    }
    acts.appendChild(h('button', { class: 'btn light', type: 'button', onclick: () => showTab('dash') }, 'Voir le tableau'));
    box.appendChild(acts);
  };
  box.textContent = '';
  box.appendChild(h('div', { class: 'row' }, pick('date', 'Date'), pick('label', 'Libellé')));
  box.appendChild(h('div', { class: 'row' }, pick('amount', 'Montant (une seule colonne)', true), pick('balance', 'Solde', true)));
  box.appendChild(h('div', { class: 'row' }, pick('debit', 'ou Débit', true), pick('credit', 'et Crédit', true)));
  box.appendChild(preview); box.appendChild(h('div', { class: 'actions' }, go)); show();
}

// ---------- start ----------
sb.auth.onAuthStateChange((event, session) => {
  const uid = session ? session.user.id : null;
  // SIGNED_IN also fires each time the page comes back to the front (file picker, other app): same person, keep the screen as it is
  if (event === 'SIGNED_IN' && S.me && uid === S.uid) return;
  if (uid !== S.uid) { S.me = null; S.entity = null; S.docs = null; S.channel = null; S.questions = 0; S.drafts = {}; S.lookups = {}; }
  S.uid = uid;
  if (['INITIAL_SESSION', 'SIGNED_IN', 'SIGNED_OUT'].includes(event)) setTimeout(render, 0);
});
