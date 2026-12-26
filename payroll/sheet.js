// Reads a Maxus wage sheet, and writes one in exactly the same layout.
const ExcelJS = require('exceljs');
const { COLUMNS, NAMES, FIXED, EARNINGS, DEDUCTIONS, PROVISIONS } = require('./columns');
const { calculate, ceilingFor, round, num } = require('./calc');

const MONTHS = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
const COMPANY = 'KHFM HOSPITALITY & FACILITY MANAGEMENT SERVICES LIMITED';
const NUMBER = '###,##0.00_);_(\\-###,##0.00_);';
const problem = m => Object.assign(new Error(m), { userFacing: true });

function plain(v) {
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    if ('formula' in v || 'sharedFormula' in v) {
      if (v.result !== undefined && v.result !== null) return plain(v.result);
      const m = /^"(.*)"$/.exec(v.formula || '');         // Maxus writes text as ="0109"
      return m ? m[1].replace(/""/g, '"') : '';
    }
    if (v.richText) return v.richText.map(t => t.text).join('');
    if ('error' in v) return '';
    if ('text' in v) return v.text;
  }
  return v === null || v === undefined ? '' : v;
}

// ---------- Reading ----------
async function readWageSheet(buffer) {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buffer); } catch (e) { throw problem('This file could not be opened. Save it as .xlsx in Excel and try again.'); }
  const ws = wb.worksheets[0];
  if (!ws) throw problem('This file has no sheets.');

  let head = 0;
  for (let r = 1; r <= 15 && !head; r++) {
    const vals = (ws.getRow(r).values || []).map(plain);
    if (vals.includes('EMPCODE') && vals.includes('NETPAYABLE')) head = r;
  }
  if (!head) throw problem('This is not a Maxus "Employee monthly salary details" sheet.');
  const col = {};
  ws.getRow(head).eachCell((c, i) => { const n = String(plain(c.value)).trim(); if (NAMES.includes(n) && !col[n]) col[n] = i; });
  const missing = NAMES.filter(n => !col[n]);
  if (missing.length) throw problem('These columns are missing: ' + missing.slice(0, 6).join(', ') + (missing.length > 6 ? ' and more.' : '.'));

  let month = null;
  for (let r = 1; r < head && !month; r++) {
    const m = /FOR\s+([A-Z]+)\s*-\s*(\d{4})/i.exec(String(plain(ws.getCell(r, 1).value)));
    if (m && MONTHS.includes(m[1].toUpperCase())) month = `${m[2]}-${String(MONTHS.indexOf(m[1].toUpperCase()) + 1).padStart(2, '0')}`;
  }
  if (!month) throw problem('The month is missing. Row 3 should say, for example, "FOR NOVEMBER - 2026".');

  const rows = [];
  for (let r = head + 1; r <= ws.rowCount; r++) {
    const row = {};
    for (const c of COLUMNS) {
      const v = plain(ws.getCell(r, col[c.name]).value);
      row[c.name] = c.kind === 'n' && c.total ? num(v) : v;
    }
    if (String(row.FULLNAME).trim() && String(row.EMPCODE).trim()) rows.push(row);
  }
  if (!rows.length) throw problem('No staff were found in this sheet.');
  if (rows.length > 6000) throw problem('This sheet has too many rows.');
  const warnings = [];
  if (wb.worksheets.length > 1) warnings.push(`Only the first tab ("${ws.name}") was read. ${wb.worksheets.length - 1} other tab(s) were left out.`);
  return { month, rows, warnings };
}

const PF_CHOICES = [
  ['BASIC', 'VDA'],
  ['BASIC', 'VDA', 'FAIR WAGES'],
  ['BASIC', 'VDA', 'LEAVE WITH WAGES'],
  ['BASIC', 'VDA', 'LEAVE WITH WAGES', 'FAIR WAGES'],
];
const near = (a, b) => Math.abs(a - b) <= 1;

// Turns Maxus's finished figures back into rates, days and typed amounts.
function toSites({ month, rows }) {
  const cap = ceilingFor(month), sites = new Map();
  for (const r of rows) {
    const code = String(r.SITECODE).trim() || 'NO-CODE';
    if (!sites.has(code)) sites.set(code, { code, name: String(r.SITENAME).trim(), client: String(r.CLIENTGROUPNAME).trim(), branch: String(r.BRANCHNAME).trim(), people: new Map(), votes: PF_CHOICES.map(() => 0), warnings: [] });
    const site = sites.get(code);

    // Which pay parts PF was charged on. The smallest matching list wins.
    const total = l => l.reduce((t, c) => t + num(r[c]), 0);
    const hits = PF_CHOICES.map(l => near(Math.min(total(l), cap.limit2), num(r['PF WAGES'])));
    const uncapped = num(r['PF WAGES']) < cap.limit2;
    if (uncapped) { const totals = PF_CHOICES.map(total); hits.forEach((h, i) => { if (h && totals.indexOf(totals[i]) === i) site.votes[i]++; }); }
    const pfParts = uncapped ? PF_CHOICES[hits.indexOf(true)] : null;

    const p = { info: {}, rates: {}, basis: {}, typed: {}, days1: num(r.NORMALDAYS), days2: 0, esi: num(r['ESI WAGES']) > 0, maxus: {}, pfParts };
    for (const c of NAMES) if (!FIXED.includes(c) && !EARNINGS.includes(c) && !DEDUCTIONS.includes(c) && !PROVISIONS.includes(c)) p.info[c] = r[c];
    for (const k of ['PF WAGES', 'ESI WAGES', 'NORMALDAYS', 'FIXEDGROSS', 'GROSS AMT', 'TOTALDEDUCTION', 'NETPAYABLE', 'PF COMPANY', 'ESIC COMPANY', 'LWF COMPANY', 'CTC']) delete p.info[k];
    const monthDays = num(r.SITEDIVISIONDAYS) || 26;
    for (const c of EARNINGS) {
      const rate = num(r['FIXED_' + c]), got = num(r[c]);
      if (rate) p.rates[c] = rate;
      if (!rate) { if (got) p.typed[c] = got; continue; }
      if (near(round(rate * p.days1), got)) continue;
      if (near(rate, got) || near(rate * p.days1 / monthDays, got)) { p.basis[c] = 'month'; continue; }
      p.typed[c] = got - round(rate * p.days1);
      site.warnings.push(`${r.FULLNAME}: ${c} does not match its rate, so the difference (${p.typed[c]}) is kept as a typed amount.`);
    }
    for (const c of [...DEDUCTIONS.filter(c => c !== 'PF' && c !== 'ESIC'), ...PROVISIONS, 'LWF COMPANY']) if (num(r[c])) p.typed[c] = num(r[c]);
    for (const c of ['GROSS AMT', 'PF', 'ESIC', 'PT', 'TOTALDEDUCTION', 'NETPAYABLE']) p.maxus[c] = num(r[c]);

    const key = String(r.EMPCODE).trim(), old = site.people.get(key);
    if (!old) { site.people.set(key, p); continue; }
    // Same person twice: Maxus ran the month in two parts. Join them.
    if (cap.split) { old.days2 += p.days1; } else { old.days1 += p.days1; }
    old.info.WEEKLYOFF = num(old.info.WEEKLYOFF) + num(p.info.WEEKLYOFF);
    for (const [c, v] of Object.entries(p.typed)) old.typed[c] = c === 'PT' ? Math.max(num(old.typed[c]), v) : num(old.typed[c]) + v;
    for (const [c, v] of Object.entries(p.basis)) old.basis[c] = v;
    for (const c of Object.keys(old.maxus)) old.maxus[c] += p.maxus[c];
    old.esi = old.esi || p.esi;
    old.joined = true;
  }
  return [...sites.values()].map(s => {
    const best = s.votes.indexOf(Math.max(...s.votes));
    const pfOn = PF_CHOICES[s.votes[best] ? best : 0];
    const people = [...s.people.values()];
    const joined = people.filter(p => p.joined).length;
    if (joined) s.warnings.push(`${joined} staff were in Maxus twice because the month was run in two parts. They are now one row each, with monthly pay and professional tax counted once.`);
    const same = l => p => Math.abs(l.reduce((t, c) => t + num(p.rates[c]), 0) - pfOn.reduce((t, c) => t + num(p.rates[c]), 0)) < 0.01;
    for (const p of people) if (p.pfParts && !same(p.pfParts)(p)) s.warnings.push(`${p.info.FULLNAME}: Maxus charged PF on different pay parts from the rest of this site.`);
    people.forEach(p => { delete p.pfParts; delete p.joined; });
    return { code: s.code, name: s.name, client: s.client, branch: s.branch, settings: { pfOn, esiOn: ['BASIC', 'VDA'] }, people, warnings: s.warnings };
  });
}

// ---------- Writing ----------
async function writeWageSheet({ site, month, people }) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Wage sheet', { views: [{ state: 'frozen', xSplit: 0, ySplit: 5 }], pageSetup: { orientation: 'landscape', paperSize: 9 } });
  const font = { name: 'Arial', size: 8 }, bold = { ...font, bold: true };
  const grey = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDCDCDC' } };
  const wrap = { wrapText: true, vertical: 'top' };
  COLUMNS.forEach((c, i) => { ws.getColumn(i + 1).width = c.width; });
  const [y, m] = month.split('-');
  [COMPANY, site.branch || 'MUMBAI', `EMPLOYEE MONTHLY SALARY DETAILS FOR ${MONTHS[m - 1]} - ${y}`, null].forEach((t, i) => {
    ws.mergeCells(i + 1, 1, i + 1, 8);
    const c = ws.getCell(i + 1, 1); c.value = t; c.font = bold; c.alignment = wrap;
  });
  const head = ws.getRow(5); head.height = 33.75;
  COLUMNS.forEach((c, i) => { const x = head.getCell(i + 1); x.value = c.heading; x.font = bold; x.fill = grey; x.alignment = wrap; });

  const results = people.map(p => calculate(p, site.settings, month));
  results.forEach((r, k) => {
    const row = ws.getRow(6 + k);
    COLUMNS.forEach((c, i) => {
      const x = row.getCell(i + 1);
      const v = r[c.name];
      x.value = c.total ? num(v) : (v === undefined || v === '' ? null : v);
      x.font = font; x.alignment = wrap;
      if (c.total) x.numFmt = NUMBER; else if (c.kind === 't') x.numFmt = '@';
    });
  });
  // Maxus leaves one empty row, then the totals.
  const last = 5 + results.length, tot = ws.getRow(last + 2);
  COLUMNS.forEach((c, i) => {
    const x = tot.getCell(i + 1); x.font = bold; x.fill = grey; x.alignment = wrap;
    if (!c.total) return;
    const L = ws.getColumn(i + 1).letter;
    x.value = { formula: `SUBTOTAL(9,${L}6:${L}${last + 1})`, result: results.reduce((t, r) => t + num(r[c.name]), 0) };
    x.numFmt = NUMBER;
  });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

module.exports = { readWageSheet, toSites, writeWageSheet, problem, MONTHS };
