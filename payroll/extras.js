// Daily attendance, loans, month check, due dates and the workers' own page.
const crypto = require('crypto');
const QRCode = require('qrcode');
const data = require('./data');
const heads = require('./heads');
const excel = require('./excel');
const { MARKS, DUES, countMarks, compareSlips, dueList } = require('./checks');
const { leaveLedger } = require('./benefits');
const { COMPONENTS, LABELS } = require('./calc');
const { esc } = require('./payslip');
const { pool, fail } = data;
const today = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10); // India
const back = (d, n) => new Date(new Date(d + 'T00:00:00Z').getTime() - n * 864e5).toISOString().slice(0, 10);
const EMPLOYED = '(e.dol IS NULL OR e.dol >= $1) AND (e.doj IS NULL OR e.doj <= $1)';
function checkDay(d) { if (!/^\d{4}-\d\d-\d\d$/.test(String(d)) || isNaN(new Date(d)) || new Date(d).toISOString().slice(0, 10) !== d) throw fail('Choose a date.'); data.checkMonth(d.slice(0, 7)); return d; }

// ---------- Daily attendance ----------
const EDIT_DAYS = 7; // how far back a site login may correct
async function dailySheet(day, siteId, only) {
  checkDay(day); const month = day.slice(0, 7), run = await data.getRun(month);
  const { rows } = await pool.query(`SELECT e.id AS employee_id, e.code, e.name, e.designation, a.marks->>$2 AS mark, (a.marks IS NULL AND a.days + a.paid_leave + a.earned_leave > 0) AS typed
    FROM pr_employees e LEFT JOIN pr_attendance a ON a.employee_id = e.id AND a.month = $3 WHERE e.site_id = $4 AND ($5::int[] IS NULL OR e.site_id = ANY($5)) AND ${EMPLOYED} ORDER BY e.name, e.code`, [day, String(Number(day.slice(8))), month, siteId, only]);
  return { rows, today: today(), locked: !!run && run.status === 'locked', editable: day <= today() && (!only || day >= back(today(), EDIT_DAYS)) };
}
async function saveDaily(day, marks, user, only) {
  checkDay(day);
  if (day > today()) throw fail('Attendance cannot be marked for a coming day.');
  if (only && day < back(today(), EDIT_DAYS)) throw fail(`Only the last ${EDIT_DAYS} days can be changed here. Ask the office.`);
  const ids = Object.keys(marks || {}).map(Number).filter(Boolean), month = day.slice(0, 7), d = String(Number(day.slice(8)));
  if (!ids.length) throw fail('Nothing to save.');
  await data.tx(async c => {
    await data.assertOpen(c, month);
    const { rows } = await c.query(`SELECT e.id, e.name, e.site_id, e.designation, s.name AS site, s.day_basis, a.marks, coalesce(a.days + a.paid_leave + a.earned_leave, 0)::float AS typed FROM pr_employees e JOIN pr_sites s ON s.id = e.site_id
      LEFT JOIN pr_attendance a ON a.employee_id = e.id AND a.month = $2 WHERE e.id = ANY($3) AND ${EMPLOYED}`, [day, month, ids]);
    if (rows.length !== ids.length) throw fail('Someone on this list was not working here on that day. Open the list again.');
    const ready = rows.map(e => {
      if (only && !only.includes(e.site_id)) throw fail(`${e.name} is not at one of your sites.`);
      if (!e.designation) throw fail(`${e.name} has no designation.`);
      if (!e.marks && e.typed) throw fail(`${e.name}: the month's total days are already typed. Ask the office to set them to 0 first.`);
      const m = marks[e.id], all = { ...(e.marks || {}) };
      if (m === '' || m === null) delete all[d]; else if (Object.hasOwn(MARKS, m)) all[d] = m; else throw fail('Unknown mark.');
      return { employee_id: e.id, site_id: e.site_id, designation: e.designation, marks: all, ...countMarks(all, e.day_basis) };
    });
    await c.query(`INSERT INTO pr_attendance (month, employee_id, site_id, designation, marks, days, paid_leave, earned_leave, updated_by)
      SELECT $1, employee_id, site_id, designation, marks, days, paid_leave, earned_leave, $3 FROM jsonb_to_recordset($2::jsonb) AS x(employee_id int, site_id int, designation text, marks jsonb, days numeric, paid_leave numeric, earned_leave numeric)
      ON CONFLICT (month, employee_id) DO UPDATE SET site_id = EXCLUDED.site_id, designation = EXCLUDED.designation, marks = EXCLUDED.marks, days = EXCLUDED.days, paid_leave = EXCLUDED.paid_leave, earned_leave = EXCLUDED.earned_leave, updated_by = EXCLUDED.updated_by, updated_at = now()`, [month, JSON.stringify(ready), user]);
    await c.query('UPDATE pr_runs SET stale = true WHERE month = $1', [month]);
    await data.audit(user, `Daily attendance ${day}, ${[...new Set(rows.map(r => r.site))].join(', ')}: ${ids.length} marked`, c);
  });
}
// Who is at work today, site by site. Empty until daily marking is in use.
async function todayBoard() {
  const day = today(), month = day.slice(0, 7);
  if (month < data.FIRST_MONTH) return { day, sites: [] };
  const { rows } = await pool.query(`SELECT s.name, count(*)::int AS staff, count(*) FILTER (WHERE a.marks->>$2 IN ('P','HD'))::int AS present, count(*) FILTER (WHERE a.marks->>$2 = 'A')::int AS absent, count(*) FILTER (WHERE a.marks->>$2 IS NOT NULL)::int AS marked, bool_or(a.marks IS NOT NULL) AS uses
    FROM pr_employees e JOIN pr_sites s ON s.id = e.site_id LEFT JOIN pr_attendance a ON a.employee_id = e.id AND a.month = $3 WHERE s.active AND ${EMPLOYED} GROUP BY s.id ORDER BY s.name`, [day, String(Number(day.slice(8))), month]);
  return { day, sites: rows.some(r => r.uses) ? rows : [] };
}

// ---------- Loans ----------
async function loanList(employeeId) {
  const rec = await data.loansRecovered(pool, null);
  const { rows } = await pool.query(`SELECT l.*, l.amount::float, l.monthly::float, e.name, e.code, e.dol FROM pr_loans l JOIN pr_employees e ON e.id = l.employee_id WHERE ($1::int IS NULL OR l.employee_id = $1) ORDER BY l.status, l.id DESC LIMIT 500`, [employeeId || null]);
  return rows.map(l => ({ ...l, recovered: rec.get(l.id) || 0, balance: l.amount - (rec.get(l.id) || 0) }));
}
async function addLoan(b, user) {
  const n = (v, l) => { const x = Number(String(v ?? '').replace(/,/g, '')); if (!Number.isInteger(x) || x <= 0 || x > 1e6) throw fail(`${l} should be a whole amount in rupees.`); return x; };
  const amount = n(b.amount, 'Loan amount'), monthly = n(b.monthly, 'Monthly instalment'), start = data.checkMonth(b.start);
  if (monthly > amount) throw fail('The instalment is more than the loan.');
  const { rows: [e] } = await pool.query('SELECT id, name FROM pr_employees WHERE code = $1', [String(b.code || '').trim().toUpperCase()]);
  if (!e) throw fail('No one has that employee code.');
  await pool.query('INSERT INTO pr_loans (employee_id, amount, monthly, start, note, created_by) VALUES ($1,$2,$3,$4,$5,$6)', [e.id, amount, monthly, start, String(b.note || '').slice(0, 200) || null, user]);
  await data.markStale(pool); await data.audit(user, `Loan of ${amount} for ${e.name}, ${monthly} a month from ${start}`);
}
async function setLoan(id, status, user) {
  if (!['active', 'stopped'].includes(status)) throw fail('Not found.');
  const { rows: [l] } = await pool.query('UPDATE pr_loans SET status = $2 WHERE id = $1 RETURNING id', [id, status]);
  if (!l) throw fail('Not found.');
  await data.markStale(pool); await data.audit(user, `Loan ${id} ${status === 'active' ? 'started again' : 'stopped'}`);
}

// ---------- Check against last month ----------
async function compare(month) {
  data.checkMonth(month); const [y, m] = month.split('-').map(Number), prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
  if (prev < data.FIRST_MONTH) return null;
  const [a, b] = await Promise.all([data.getSlips(month), data.getSlips(prev)]);
  return a.length && b.length ? { prev, ...compareSlips(a, b) } : null;
}

// ---------- Due dates ----------
async function dues() {
  const { rows } = await pool.query("SELECT month, settings, dues, paid_on FROM pr_runs WHERE status = 'locked' ORDER BY month DESC LIMIT 12"), done = await pool.query('SELECT month, kind, done_on FROM pr_dues_done'), out = [];
  for (const r of rows) {
    if (!r.dues) { const s = await data.getSlips(r.month); r.dues = dueList(r.month, s, excel.totals(s, r.settings)); await pool.query("UPDATE pr_runs SET dues = $2 WHERE month = $1 AND status = 'locked'", [r.month, JSON.stringify(r.dues)]); }
    r.dues.forEach(d => { const x = done.rows.find(z => z.month === r.month && z.kind === d.kind); if (!x && !(d.kind === 'salary' && r.paid_on)) out.push({ month: r.month, label: DUES[d.kind], ...d }); });
  }
  return { today: today(), rows: out.sort((a, b) => a.date.localeCompare(b.date)) };
}
async function markDue(month, kind, user) {
  data.checkMonth(month); if (!Object.hasOwn(DUES, kind)) throw fail('Not found.');
  if (kind === 'salary') await pool.query("UPDATE pr_runs SET paid_on = $2 WHERE month = $1 AND status = 'locked'", [month, today()]);
  else await pool.query('INSERT INTO pr_dues_done (month, kind, done_on, by_user) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [month, kind, today(), user]);
  await data.audit(user, `${DUES[kind]} for ${month}: marked as paid`);
}

// ---------- Workers' own page ----------
const TOKEN = /^[\w-]{22}$/, newToken = () => crypto.randomBytes(16).toString('base64url');
async function workerLink(id, base, reset, user) {
  const { rows: [e] } = await pool.query(`UPDATE pr_employees SET token = CASE WHEN token IS NULL OR $3 THEN $2 ELSE token END WHERE id = $1 RETURNING name, phone, dob, token`, [id, newToken(), !!reset]);
  if (!e) throw fail('Employee not found.');
  if (reset) await data.audit(user, `New payslip link for ${e.name}`);
  return { name: e.name, phone: /^[6-9]\d{9}$/.test(e.phone || '') ? '91' + e.phone : '', dob: !!e.dob, url: `${base}/payroll/my/${e.token}` };
}
const tries = new Map(); // wrong birth dates per link and per network address
const blocked = k => { const t = tries.get(k); return t && t.until > Date.now() && t.n >= t.max; };
function wrong(k, max) { if (tries.size > 20000) tries.clear(); const t = tries.get(k); if (!t || t.until < Date.now()) tries.set(k, { n: 1, max, until: Date.now() + 9e5 }); else t.n++; }
async function workerView(token, dob, ip) {
  if (blocked(token) || blocked(ip)) throw fail('wait');
  const { rows: [e] } = TOKEN.test(token) ? await pool.query('SELECT e.*, s.name AS site_name FROM pr_employees e LEFT JOIN pr_sites s ON s.id = e.site_id WHERE token = $1', [token]) : { rows: [] };
  if (e && !e.dob) throw fail('nodob');
  if (!e || String(dob || '') !== e.dob) { wrong(token, 6); wrong(ip, 60); throw fail('wrong'); }
  tries.delete(token);
  const { rows } = await pool.query("SELECT s.month, s.data, r.paid_on, r.settings->'company'->>'name' AS company FROM pr_slips s JOIN pr_runs r ON r.month = s.month WHERE s.employee_id = $1 AND r.status = 'locked' ORDER BY s.month DESC LIMIT 12", [e.id]);
  const open = (await data.openings(pool)).get(e.id), years = (await data.leaveYears(pool, '9999-12', e.id)).get(e.id) || {}, tracked = open || (e.doj && e.doj >= data.FIRST_MONTH);
  const leave = tracked ? leaveLedger(data.leaveOpening(open), years, Number(today().slice(0, 4)), (await data.getSettings()).leave).balance : null;
  const loan = (await loanList(e.id)).filter(l => l.status === 'active').reduce((a, l) => a + l.balance, 0);
  const pairs = l => l.filter(x => x[1]);
  return { name: e.name, code: e.code, site: e.site_name, designation: e.designation, uan: e.uan, esic: e.esic_no, leave, loan, company: rows[0] && rows[0].company,
    slips: rows.map(({ month, data: s, paid_on }) => ({ month, paid_on, days: s.paidDays, ot_hours: s.otHours, ot_days: s.otDays || 0, gross: s.gross, deductions: s.deductions, net: s.net,
      earn: pairs([...COMPONENTS.map(k => [k, s.earn[k]]), ['ot', s.ot], ...heads.used([s.more]).map(k => [heads.nameOf(k), s.more[k]]), ['bonus', s.bonus], ['encash', s.encash], ['other', s.otherEarn]]),
      less: pairs([['pf', s.pf.ee], ['esic', s.esi.ee], ['pt', s.pt], ['lwf', s.lwf.ee], ['tds', s.tds], ['loan', s.loan], ['advance', s.advance], ['otherDed', s.otherDed], ...heads.used([s.cuts]).map(k => [heads.nameOf(k), s.cuts[k]])]) })) };
}
// A sheet of cards to cut out: each opens that worker's own payslips.
async function cards(siteId, base) {
  if (!siteId) throw fail('Choose a site.');
  const { rows } = await pool.query('SELECT id, token FROM pr_employees WHERE site_id = $1 AND dol IS NULL', [siteId]), need = rows.filter(r => !r.token).map(r => ({ id: r.id, token: newToken() }));
  if (need.length) await pool.query('UPDATE pr_employees e SET token = x.token FROM jsonb_to_recordset($1::jsonb) AS x(id int, token text) WHERE e.id = x.id AND e.token IS NULL', [JSON.stringify(need)]);
  const list = (await pool.query('SELECT name, code, token FROM pr_employees WHERE site_id = $1 AND dol IS NULL ORDER BY name, code LIMIT 1000', [siteId])).rows;
  const co = (await data.getSettings()).company.name, body = [];
  for (const e of list) body.push(`<div class="card">${await QRCode.toString(`${base}/payroll/my/${e.token}`, { type: 'svg', margin: 0 })}<div><b>${esc(e.name)}</b><span>${esc(e.code)}</span><p>Scan to see your payslip<br>पेस्लिप देखने के लिए स्कैन करें<br>पेस्लिप पाहण्यासाठी स्कॅन करा</p></div></div>`);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Payslip cards</title><style>*{box-sizing:border-box}body{margin:0;font:13px/1.4 Arial,sans-serif;color:#14213A}.bar{padding:12px 16px;background:#12294A;color:#fff}.bar button{height:44px;padding:0 18px;border:0;border-radius:8px;background:#C0272D;color:#fff;font:600 15px Arial}.all{display:grid;grid-template-columns:repeat(auto-fill,minmax(85mm,1fr));gap:4mm;padding:6mm}.card{display:flex;gap:4mm;align-items:center;border:1px dashed #888;border-radius:3mm;padding:4mm;break-inside:avoid}.card svg{width:28mm;flex:none}.card b{display:block;font-size:15px}.card p{margin:2mm 0 0}@media print{@page{size:A4;margin:8mm}.bar{display:none}.all{padding:0}}</style></head><body><div class="bar"><button onclick="print()">Print</button> ${esc(co)}: give each card only to the person named on it.</div><div class="all">${body.join('')}</div></body></html>`;
}
module.exports = { dailySheet, saveDaily, todayBoard, loanList, addLoan, setLoan, compare, dues, markDue, workerLink, workerView, cards };
