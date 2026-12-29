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
  content.forEach((c) => p.appendChild(c));
  $('sheet').classList.add('open');
}
function closeSheet() { $('sheet').classList.remove('open'); }
$('sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') closeSheet(); });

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
      S.entity = S.entity || (first ? first.entity : S.me.entities[0].entity);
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

async function signOut() { S.me = null; S.entity = null; S.drafts = {}; S.lookups = {}; await sb.auth.signOut(); }

function grant() { return S.me.entities.find((x) => x.entity === S.entity); }
function canWrite() { return grant().role === 'editor'; }
// questionnaire still to answer (for one entity, or any)
function pendingQ(entity) { return (S.me.questionnaires || []).find((q) => !q.submitted && (!entity || q.entity === entity)); }
// messages are shared by the people of one entity (family), but open from every space
function channel() { const e = S.me.entities.find((x) => (x.features || []).includes('messages')); return e ? e.entity : null; }
function feature(f) { return (grant().features || []).includes(f); }

function drawHeader() {
  const g = grant();
  $('title').textContent = g.label;
  const who = $('who'); who.textContent = '';
  const many = S.me.entities.length > 1;
  $('switch').hidden = !many;
  $('switch').textContent = '';
  if (many) S.me.entities.forEach((x) => $('switch').appendChild(h('button', { type: 'button', class: x.entity === S.entity ? 'on' : '',
    'aria-pressed': String(x.entity === S.entity), onclick: () => { if (x.entity !== S.entity) { S.entity = x.entity; S.search = ''; render(); } } }, x.label)));
  who.appendChild(h('button', { class: 'btn light', style: 'padding:.3rem .6rem;margin-left:.4rem', onclick: signOut, title: S.me.name }, 'Quitter'));
  document.querySelectorAll('nav button').forEach((b) => {
    b.onclick = () => (b.dataset.tab === 'add' ? openForm() : showTab(b.dataset.tab));
    if (b.dataset.tab === 'msg') { b.hidden = !channel(); b.textContent = S.me.unread ? `Messages (${S.me.unread})` : 'Messages'; }
    if (b.dataset.tab === 'add') b.hidden = !canWrite() || !!pendingQ(S.entity);
    if (b.dataset.tab === 'import') b.hidden = !(canWrite() && feature('import')) || !!pendingQ(S.entity);
    if (b.dataset.tab === 'ops') b.hidden = !!pendingQ(S.entity);
  });
  if ((pendingQ(S.entity) && S.tab !== 'msg') || (S.tab === 'import' && !feature('import'))) S.tab = 'dash';
}

function showTab(tab) {
  S.tab = tab;
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  refresh();
}

// ---------- dashboard ----------
async function drawDash() {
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

function fillWidget(card, d, description) {
  card.lastChild.remove();
  if (description && d.entity === 'maia') card.appendChild(h('p', { class: 'muted', style: 'margin:0 0 .5rem' }, description));
  const rows = d.rows || [];
  const cols = d.columns || (rows[0] ? Object.keys(rows[0]).map((c) => ({ col: c, label: c, fmt: 'text' })) : []);
  if (!rows.length) { card.appendChild(h('div', { class: 'muted' }, 'Rien à afficher.')); return; }
  if (d.display === 'kpi') {
    const r = rows[0];
    card.appendChild(h('div', { class: 'kpi' }, cols.map((c) =>
      h('div', {}, h('small', {}, c.label), h('b', { class: c.fmt === 'eur' ? sign(r[c.col]) : '' }, fmt(r[c.col], c.fmt) || '–')))));
    return;
  }
  const LIMIT = 12; let shown = LIMIT;
  const wrap = h('div', { class: 'scroll' });
  const more = h('button', { class: 'btn light more' });
  const draw = () => {
    wrap.textContent = '';
    const num = (c) => ['eur', 'int', 'pct'].includes(c.fmt);
    wrap.appendChild(h('table', {},
      h('thead', {}, h('tr', {}, cols.map((c) => h('th', { class: num(c) ? 'num' : '' }, c.label)))),
      h('tbody', {}, rows.slice(0, shown).map((r) => h('tr', {
        class: r.transaction_id ? 'click' : '', onclick: r.transaction_id ? () => openDetail(r.transaction_id) : null },
        cols.map((c) => h('td', { class: (num(c) ? 'num ' : '') + (c.fmt === 'eur' ? sign(r[c.col]) : '') }, fmt(r[c.col], c.fmt))))))));
    more.hidden = rows.length <= shown;
    more.textContent = `Afficher plus (${rows.length - shown})`;
  };
  more.onclick = () => { shown += 50; draw(); };
  card.appendChild(wrap); card.appendChild(more); draw();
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
          o.lock_reason ? h('span', { class: 'tag' }, '🔒') : null),
        h('div', { class: 's' }, `${fmt(o.date_action, 'date')} · ${o.sub_category} · ${o.payment_method}${o.entered_by ? ' · ' + o.entered_by : ''}`),
        o.note ? h('div', { class: 'n' }, o.note) : o.description ? h('div', { class: 'n muted' }, o.description) : null),
      h('div', { class: 'a ' + sign(o.amount) }, fmt(o.amount, 'eur')))));
  } catch (e) { list.textContent = ''; list.appendChild(h('div', { class: 'muted' }, e.message)); }
}

function refresh() { if (S.tab === 'ops') drawOps(); else if (S.tab === 'import') drawImport(); else if (S.tab === 'msg') drawMessages(); else drawDash(); }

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
    o.lock_reason ? h('div', { class: 'lock' }, '🔒 ' + o.lock_reason) : null,
    h('dl', {}, F.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
    actions,
    h('h3', { style: 'font-size:.95rem;margin-top:1.2rem' }, 'Commentaires'),
    comments, box, h('div', { class: 'actions' }, send));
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
  const box = h('textarea', { maxlength: '4000', 'aria-label': 'Nouveau message', placeholder: 'Une idée, un changement souhaité, une note qui manque…' });
  box.value = S.drafts.msg || '';
  box.addEventListener('input', () => { S.drafts.msg = box.value; });
  const send = h('button', { class: 'btn', type: 'button', onclick: async () => {
    if (!box.value.trim()) return;
    send.disabled = true;
    try { await call('add_message', { p_channel: channel(), p_body: box.value }); delete S.drafts.msg; toast('Message envoyé'); drawMessages(); }
    catch (e) { toast(e.message, true); send.disabled = false; }
  } }, 'Envoyer');
  main.appendChild(h('section', { class: 'card' }, h('h2', {}, 'Messages'),
    h('p', { class: 'muted' }, 'Visibles par Maia et Janko. Pour une opération précise, le commentaire dans sa fiche reste le plus simple.'),
    box, h('div', { class: 'actions' }, send)));
  const list = h('section', { class: 'card' }, h('div', { class: 'muted' }, 'Chargement…')); main.appendChild(list);
  const change = async (id, action) => { try { await call('set_message', { p_message_id: id, p_action: action }); drawMessages(); } catch (e) { toast(e.message, true); } };
  try {
    const ms = await call('messages', { p_channel: channel() });
    if (S.me.unread) { S.me.unread = 0; drawHeader(); }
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
sb.auth.onAuthStateChange((event) => {
  if (event === 'SIGNED_OUT') { S.me = null; S.lookups = {}; }
  if (['INITIAL_SESSION', 'SIGNED_IN', 'SIGNED_OUT'].includes(event)) setTimeout(render, 0);
});
