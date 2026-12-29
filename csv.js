// Reads a bank CSV in the browser. No bank is assumed: columns are guessed, then confirmed on screen.
'use strict';
const BankCsv = (() => {
  const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

  // UTF-8 first; French banks often export Windows-1252
  function decode(buf) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF/, ''); }
    catch (e) { return new TextDecoder('windows-1252').decode(buf); }
  }
  function split(text, sep) {
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
      else if (c === '"' && !cell.trim()) { q = true; cell = ''; }
      else if (c === sep) { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows.map((r) => r.map((x) => x.replace(/\s+/g, ' ').trim())).filter((r) => r.some((x) => x));
  }
  function date(s) {
    let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s); let y, mo, d;
    if (m) [, y, mo, d] = m;
    else { m = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4}|\d{2})(?!\d)/.exec(s); if (!m) return null; [, d, mo, y] = m; if (y.length === 2) y = '20' + y; }
    const iso = `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
    const t = new Date(iso + 'T12:00:00Z');
    return !isNaN(t) && t.toISOString().slice(0, 10) === iso ? iso : null;
  }
  function amount(s) {
    let v = String(s || '').replace(/[\s\u00a0\u202f€]|EUR/gi, '').replace(/\u2212/g, '-');
    if (!v) return null;
    const neg = /^\(.*\)$/.test(v) || /-$/.test(v);
    v = v.replace(/[()]/g, '').replace(/-$/, '');
    const c = v.lastIndexOf(','), p = v.lastIndexOf('.');
    if (c > p) v = v.replace(/\./g, '').replace(',', '.'); else if (p > c && c >= 0) v = v.replace(/,/g, '');
    if (!/^[+-]?\d+(\.\d+)?$/.test(v)) return null;
    const n = Math.round(Number(v) * 100) / 100;
    return neg ? -Math.abs(n) : n;
  }
  function parse(text) {
    const best = [';', '\t', ','].map((sep) => { const rows = split(text, sep); return { sep, rows, score: rows.filter((r) => r.length >= 3 && r.some(date)).length }; })
      .sort((a, b) => b.score - a.score)[0];
    if (!best.score) return null;
    const { rows } = best;
    const first = rows.findIndex((r) => r.length >= 3 && r.some(date));
    let head = null;
    for (let i = first - 1; i >= 0; i--) if (rows[i].length >= 3 && rows[i].some((c) => /date/.test(norm(c)))) { head = rows[i]; break; }
    const body = rows.slice(first);
    const width = Math.max(...body.map((r) => r.length), head ? head.length : 0);
    const cols = Array.from({ length: width }, (_, i) => (head && head[i]) || `Colonne ${i + 1}`);
    const find = (...res) => { for (const re of res) { const i = cols.findIndex((c) => re.test(norm(c))); if (i >= 0) return i; } return -1; };
    const map = { date: -1, label: -1, amount: -1, debit: -1, credit: -1, balance: -1 };
    if (head) {
      map.date = find(/date.*(comptab|operation|ope)/, /^date$/, /date/);
      map.debit = find(/debit/); map.credit = find(/credit/);
      map.amount = map.debit >= 0 && map.credit >= 0 && map.debit !== map.credit ? -1 : find(/montant|amount/, /debit|credit/);
      if (map.amount >= 0) map.debit = map.credit = -1;
      map.balance = find(/solde|balance/);
      map.label = find(/^libelle( operation| de l.operation| complet)?$/, /libelle/, /description|detail|operation|label/);
      if (map.label === map.date) map.label = -1;
    }
    const sample = body.slice(0, 40);
    if (map.date < 0) map.date = cols.findIndex((_, i) => sample.filter((r) => date(r[i] || '')).length > sample.length / 2);
    if (map.label < 0) {
      let len = 0;
      cols.forEach((_, i) => { const l = sample.reduce((a, r) => a + (date(r[i] || '') || amount(r[i]) !== null ? 0 : (r[i] || '').length), 0); if (l > len) { len = l; map.label = i; } });
    }
    if (map.amount < 0 && map.debit < 0) map.amount = cols.findIndex((_, i) => i !== map.date && i !== map.balance && sample.filter((r) => amount(r[i]) !== null).length > sample.length / 2);
    return { cols, body, map };
  }
  // -> { lines, skipped, end } ; n numbers identical lines of one day so that real duplicates are kept
  function lines(p, map) {
    const out = [], seen = {}; let skipped = 0;
    for (const r of p.body) {
      const d = date(r[map.date] || '');
      let a = null;
      if (map.amount >= 0) a = amount(r[map.amount]);
      else {
        const de = amount(r[map.debit]), cr = amount(r[map.credit]);
        if (cr) a = Math.abs(cr); else if (de) a = -Math.abs(de);
      }
      if (!d || !a) { skipped++; continue; }
      const label = r[map.label] || '';
      const k = `${d}|${a}|${label.toUpperCase()}`;
      seen[k] = (seen[k] || 0) + 1;
      out.push({ d, label, amount: a, balance: map.balance >= 0 ? amount(r[map.balance]) : null, n: seen[k] });
    }
    let end = null;
    if (out.length) {
      const last = out[0].d > out[out.length - 1].d ? out[0] : out[out.length - 1];
      if (last.balance !== null) end = { date: last.d, balance: last.balance };
    }
    return { lines: out, skipped, end };
  }
  return { decode, parse, lines, date, amount };
})();
if (typeof module !== 'undefined') module.exports = BankCsv;
