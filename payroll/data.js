// Payroll tables and queries. Same Postgres database as the rest of the hub;
// every table here starts with pr_.
const { pool } = require('../db');
const store = require('../store');
const { COMPONENTS, DEFAULT_SETTINGS, computeSlip, esiPeriodStart, daysInMonth } = require('./calc');
const heads = require('./heads');
const { leaveLedger, taxYear } = require('./benefits');
const { unmarked } = require('./checks');

const FIRST_MONTH = '2026-10'; // first full month under the Rs 25,000 PF ceiling
const SITE_COLS = ['code', 'name', 'client', 'state', 'day_basis', 'bill_mode', 'service_pct', 'gst_pct', 'bonus_mode', 'active'];
const RATE_COLS = ['site_id', 'designation', 'rate_type', ...COMPONENTS, 'ot_rate', 'bill_rate', 'bill_ot_rate', 'min_wage', 'ot_day_rate', 'duties', 'extra'];
const EMP_COLS = ['code', 'name', 'father_name', 'gender', 'dob', 'doj', 'dol', 'site_id', 'designation', 'phone', 'uan', 'esic_no',
  'bank_account', 'ifsc', 'pf_applicable', 'pf_basis', 'eps_member', 'esi_mode', 'disabled',
  'pan', 'employment_type', 'skill', 'exit_reason', 'address', 'permanent_address', 'birth_place', 'education', 'nominee', 'nominee_relation', 'family', 'id_last4', 'id_mark', 'tax_regime', 'tax_deductions', 'bank_name'];
const EMP_TEXT = ['address', 'permanent_address', 'birth_place', 'education', 'nominee', 'nominee_relation', 'family', 'id_mark', 'bank_name'];
const OPEN_COLS = ['as_of', 'leave_balance', 'leave_worked', 'leave_taken', 'bonus_days', 'bonus_wages', 'bonus_paid', 'tax_income', 'tax_paid', 'pt_paid'];
const ATT_COLS = ['days', 'paid_leave', 'earned_leave', 'encash_days', 'ot_days', 'ot_hours', 'other_earning', 'advance', 'other_deduction'];

async function init() {
  const money = c => `${c} NUMERIC(12,2) NOT NULL DEFAULT 0`;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS pr_sites (
      id SERIAL PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL, client TEXT, state TEXT,
      day_basis TEXT NOT NULL DEFAULT '26', bill_mode TEXT NOT NULL DEFAULT 'rate',
      service_pct NUMERIC(6,2) NOT NULL DEFAULT 0, gst_pct NUMERIC(6,2) NOT NULL DEFAULT 18, active BOOLEAN NOT NULL DEFAULT true);
    CREATE TABLE IF NOT EXISTS pr_rates (
      id SERIAL PRIMARY KEY, site_id INTEGER NOT NULL REFERENCES pr_sites(id), designation TEXT NOT NULL,
      rate_type TEXT NOT NULL DEFAULT 'monthly', ${[...COMPONENTS, 'ot_rate', 'bill_rate', 'bill_ot_rate'].map(money).join(', ')},
      UNIQUE (site_id, designation));
    CREATE TABLE IF NOT EXISTS pr_employees (
      id SERIAL PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL, father_name TEXT, gender TEXT, dob TEXT, doj TEXT, dol TEXT,
      site_id INTEGER REFERENCES pr_sites(id), designation TEXT, phone TEXT, uan TEXT, esic_no TEXT, bank_account TEXT, ifsc TEXT,
      pf_applicable BOOLEAN NOT NULL DEFAULT true, pf_basis TEXT NOT NULL DEFAULT 'ceiling', eps_member BOOLEAN NOT NULL DEFAULT true,
      esi_mode TEXT NOT NULL DEFAULT 'auto', disabled BOOLEAN NOT NULL DEFAULT false);
    CREATE TABLE IF NOT EXISTS pr_attendance (
      month TEXT NOT NULL, employee_id INTEGER NOT NULL REFERENCES pr_employees(id), site_id INTEGER NOT NULL REFERENCES pr_sites(id),
      designation TEXT NOT NULL, ${ATT_COLS.map(money).join(', ')}, updated_by TEXT, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (month, employee_id));
    CREATE TABLE IF NOT EXISTS pr_runs (
      month TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'draft', stale BOOLEAN NOT NULL DEFAULT false, settings JSONB NOT NULL,
      calculated_at TIMESTAMPTZ NOT NULL DEFAULT now(), calculated_by TEXT, locked_at TIMESTAMPTZ, locked_by TEXT);
    CREATE TABLE IF NOT EXISTS pr_slips (
      month TEXT NOT NULL REFERENCES pr_runs(month) ON DELETE CASCADE, employee_id INTEGER NOT NULL REFERENCES pr_employees(id),
      site_id INTEGER NOT NULL, data JSONB NOT NULL, PRIMARY KEY (month, employee_id));
    CREATE INDEX IF NOT EXISTS pr_slips_emp ON pr_slips (employee_id);
    CREATE TABLE IF NOT EXISTS pr_audit (
      id SERIAL PRIMARY KEY, at TIMESTAMPTZ NOT NULL DEFAULT now(), username TEXT, action TEXT NOT NULL);
    ALTER TABLE pr_sites ADD COLUMN IF NOT EXISTS bonus_mode TEXT NOT NULL DEFAULT 'yearly';
    ALTER TABLE pr_rates ADD COLUMN IF NOT EXISTS ${money('min_wage')}, ADD COLUMN IF NOT EXISTS duties TEXT;
    ALTER TABLE pr_employees ${[...EMP_TEXT, 'pan', 'skill', 'exit_reason', 'id_last4'].map(k => `ADD COLUMN IF NOT EXISTS ${k} TEXT`).join(', ')},
      ADD COLUMN IF NOT EXISTS employment_type TEXT NOT NULL DEFAULT 'regular', ADD COLUMN IF NOT EXISTS tax_regime TEXT NOT NULL DEFAULT 'new',
      ADD COLUMN IF NOT EXISTS ${money('tax_deductions')};
    ALTER TABLE pr_attendance ADD COLUMN IF NOT EXISTS ${money('earned_leave')}, ADD COLUMN IF NOT EXISTS ${money('encash_days')}, ADD COLUMN IF NOT EXISTS marks JSONB;
    ALTER TABLE pr_runs ADD COLUMN IF NOT EXISTS paid_on TEXT;
    CREATE TABLE IF NOT EXISTS pr_opening (
      employee_id INTEGER PRIMARY KEY REFERENCES pr_employees(id), as_of TEXT NOT NULL, ${OPEN_COLS.slice(1).map(money).join(', ')});
    CREATE TABLE IF NOT EXISTS pr_payments (
      id SERIAL PRIMARY KEY, kind TEXT NOT NULL, year INTEGER NOT NULL, employee_id INTEGER NOT NULL REFERENCES pr_employees(id),
      amount NUMERIC(12,2) NOT NULL, paid_on TEXT NOT NULL, note TEXT, created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS pr_user_sites (
      user_id INTEGER NOT NULL REFERENCES hub_users(id) ON DELETE CASCADE, site_id INTEGER NOT NULL REFERENCES pr_sites(id), PRIMARY KEY (user_id, site_id));
    CREATE TABLE IF NOT EXISTS pr_joiners (
      id SERIAL PRIMARY KEY, status TEXT NOT NULL DEFAULT 'pending', site_id INTEGER NOT NULL REFERENCES pr_sites(id), data JSONB NOT NULL, note TEXT,
      created_by INTEGER, created_name TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), decided_by TEXT, decided_at TIMESTAMPTZ,
      employee_id INTEGER REFERENCES pr_employees(id));
    CREATE TABLE IF NOT EXISTS pr_files (
      id SERIAL PRIMARY KEY, joiner_id INTEGER REFERENCES pr_joiners(id) ON DELETE CASCADE, employee_id INTEGER REFERENCES pr_employees(id),
      kind TEXT NOT NULL, mime TEXT NOT NULL, data BYTEA NOT NULL, UNIQUE (joiner_id, kind));
    ALTER TABLE pr_employees ADD COLUMN IF NOT EXISTS token TEXT UNIQUE;
    ALTER TABLE pr_runs ADD COLUMN IF NOT EXISTS dues JSONB;
    ALTER TABLE pr_sites ADD COLUMN IF NOT EXISTS report_id TEXT UNIQUE;
    ALTER TABLE pr_rates ADD COLUMN IF NOT EXISTS ${money('ot_day_rate')};
    ALTER TABLE pr_attendance ADD COLUMN IF NOT EXISTS ${money('ot_days')};
    ALTER TABLE pr_rates ADD COLUMN IF NOT EXISTS extra JSONB;
    ALTER TABLE pr_attendance ADD COLUMN IF NOT EXISTS extra JSONB;
    CREATE TABLE IF NOT EXISTS pr_loans (
      id SERIAL PRIMARY KEY, employee_id INTEGER NOT NULL REFERENCES pr_employees(id), amount NUMERIC(12,2) NOT NULL, monthly NUMERIC(12,2) NOT NULL,
      start TEXT NOT NULL, note TEXT, status TEXT NOT NULL DEFAULT 'active', created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS pr_dues_done (month TEXT NOT NULL, kind TEXT NOT NULL, done_on TEXT NOT NULL, by_user TEXT, PRIMARY KEY (month, kind));
  `);
}

function fail(message) { const e = new Error(message); e.userFacing = true; return e; }
function checkMonth(m) {
  if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(String(m))) throw fail('Choose a month.');
  if (m < FIRST_MONTH) throw fail('Payroll here starts from October 2026. Earlier months used the old PF ceiling, so keep them in Maxus.');
  return m;
}
const audit = (user, action, c = pool) => c.query('INSERT INTO pr_audit (username, action) VALUES ($1,$2)', [user, action]);

async function tx(fn) {
  const c = await pool.connect();
  try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
  catch (e) { await c.query('ROLLBACK'); throw e; }
  finally { c.release(); }
}
// Attendance changes, calculating and locking a month take turns.
const monthLock = (c, month) => c.query("SELECT pg_advisory_xact_lock(hashtext('payroll-' || $1))", [month]);
async function assertOpen(c, month) {
  await monthLock(c, month);
  const { rows } = await c.query('SELECT status FROM pr_runs WHERE month = $1', [month]);
  if (rows[0] && rows[0].status === 'locked') throw fail('This month is closed. A payroll admin can reopen it.');
}
// Professional tax for two more states, added once to settings saved earlier.
// A state the office already entered, or removes later, is left alone.
async function addStates() {
  const KEY = 'payroll_pt_states_2027'; if (await store.getDoc(KEY)) return;
  const s = await store.getDoc('payroll_settings');
  if (s && Array.isArray(s.pt)) {
    const more = DEFAULT_SETTINGS.pt.filter(r => ['Andhra Pradesh', 'Telangana'].includes(r.state) && !s.pt.some(x => x.state === r.state));
    await store.setDoc('payroll_settings', { ...s, pt: [...s.pt, ...more] });
  }
  await markStale(pool); await audit('update', 'Added professional tax for Andhra Pradesh and Telangana'); await store.setDoc(KEY, { done: true });
}
// The Maxus pay heads that are not wages (bonus, transport…), added once to saved rules.
async function addHeads() {
  const KEY = 'payroll_heads_2027'; if (await store.getDoc(KEY)) return;
  const s = await store.getDoc('payroll_settings');
  if (s && s.wages && Array.isArray(s.wages.excluded)) await store.setDoc('payroll_settings', { ...s, wages: { ...s.wages, excluded: [...new Set([...s.wages.excluded, ...heads.NOT_WAGES])] } });
  await audit('update', 'Added the other Maxus pay and deduction columns'); await store.setDoc(KEY, { done: true });
}
const markStale = c => c.query("UPDATE pr_runs SET stale = true WHERE status = 'draft'");

async function getSettings() {
  const s = await store.getDoc('payroll_settings') || {}, out = {};
  for (const [k, d] of Object.entries(DEFAULT_SETTINGS)) out[k] = Array.isArray(d) ? (s[k] || d) : { ...d, ...(s[k] || {}) };
  return out;
}
function cleanSettings(b) {
  const out = {}, n = (v, l) => { const x = Number(v); if (v === '' || v === null || !Number.isFinite(x) || x < 0) throw fail(`${l} must be a number.`); return x; };
  out.company = {}; Object.keys(DEFAULT_SETTINGS.company).forEach(k => { out.company[k] = String((b.company || {})[k] || '').slice(0, 300); });
  const bk = b.bank || {}, tidy = v => String(v || '').replace(/\s/g, '');
  out.bank = { debitAccount: tidy(bk.debitAccount), debitBranch: tidy(bk.debitBranch), separator: bk.separator === '|' ? '|' : '#' };
  if (out.bank.debitAccount && !/^\d{9,17}$/.test(out.bank.debitAccount)) throw fail('The company bank account should be 9 to 17 digits.');
  if (out.bank.debitBranch && !/^\d{5}$/.test(out.bank.debitBranch)) throw fail('The SBI branch code should be 5 digits.');
  for (const g of ['ot', 'pf', 'esi', 'bonus', 'leave', 'gratuity', 'tds']) { out[g] = {}; Object.keys(DEFAULT_SETTINGS[g]).forEach(k => { out[g][k] = n((b[g] || {})[k], `${g.toUpperCase()} ${k}`); }); }
  if (!out.ot.hoursPerDay || !out.leave.daysPer || !out.gratuity.divisor) throw fail('Hours per day, days per leave and the gratuity divisor cannot be zero.');
  out.wages = { excluded: ((b.wages || {}).excluded || []).filter(k => (COMPONENTS.includes(k) && k !== 'basic' && k !== 'da') || (heads.isHead(k) && k.startsWith('p.'))), excludedCapPct: n((b.wages || {}).excludedCapPct, 'Allowance limit') };
  out.pt = (b.pt || []).map(r => ({ state: String(r.state || '').trim(), gender: ['M', 'F'].includes(r.gender) ? r.gender : 'A', above: n(r.above, 'PT limit'), amount: n(r.amount, 'PT amount'), feb: n(r.feb, 'PT February amount') }));
  out.lwf = (b.lwf || []).map(r => ({ state: String(r.state || '').trim(), months: String(r.months || '').replace(/[^\d,]/g, ''), employee: n(r.employee, 'LWF employee'), employer: n(r.employer, 'LWF employer') }));
  if ([...out.pt, ...out.lwf].some(r => !r.state)) throw fail('Every PT and LWF row needs a state.');
  return out;
}

// ---------- Checking what people type or import ----------
const text = v => String(v ?? '').trim();
const amount = (v, label) => {
  const s = text(v).replace(/,/g, ''); if (!s) return 0;
  const x = Number(s); if (!Number.isFinite(x) || x < 0 || x > 9999999) throw fail(`${label}: "${v}" is not a valid amount`);
  return x;
};
const yes = (v, dflt) => (v === undefined || v === null || v === '' ? dflt : v === true || /^(y|yes|true|1)$/i.test(text(v)));
function date(v, label) {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  // Excel stores dates as a day count; text-formatted columns hand us that number.
  if (/^\d{5}(\.0+)?$/.test(text(v)) && Number(v) > 10000 && Number(v) < 80000) return new Date(Date.UTC(1899, 11, 30 + Math.floor(Number(v)))).toISOString().slice(0, 10);
  let m, s = text(v), iso;
  if (!s) return null;
  if ((m = s.match(/^(\d{4})-(\d\d)-(\d\d)/))) iso = m.slice(1, 4).join('-');
  else if ((m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})$/))) iso = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  const d = iso && new Date(iso + 'T00:00:00Z');
  if (!d || isNaN(d) || d.toISOString().slice(0, 10) !== iso) throw fail(`${label}: "${s}" is not a date. Use DD/MM/YYYY`);
  return iso;
}
const pick = (v, map, dflt, label) => { const s = text(v).toLowerCase(); if (!s) return dflt; if (s in map) return map[s]; throw fail(`${label}: "${v}" is not one of ${[...new Set(Object.values(map))].join(', ')}`); };

// Amounts for the other Maxus heads. null = none were sent, so keep what is stored.
function extraOf(b, rateOnly) {
  const keys = Object.keys(b).filter(heads.isHead); if (!keys.length && !b.extra) return null;
  const all = { ...(b.extra || {}) }, out = {}; keys.forEach(k => { all[k] = b[k]; });
  Object.keys(all).forEach(k => { if (!heads.isHead(k) || (rateOnly && k.startsWith('d.'))) return; const v = amount(all[k], heads.nameOf(k)); if (v) out[k] = v; });
  return out;
}
function cleanSite(b) {
  const s = { code: text(b.code).toUpperCase(), name: text(b.name), client: text(b.client) || null, state: text(b.state) || null,
    day_basis: pick(b.day_basis, { 26: '26', calendar: 'calendar' }, '26', 'Day basis'),
    bill_mode: pick(b.bill_mode, { rate: 'rate', cost: 'cost' }, 'rate', 'Billing'),
    service_pct: amount(b.service_pct, 'Service charge'), gst_pct: text(b.gst_pct) === '' ? 18 : amount(b.gst_pct, 'GST'), bonus_mode: pick(b.bonus_mode, { yearly: 'yearly', monthly: 'monthly' }, 'yearly', 'Bonus'), active: yes(b.active, true) };
  if (!s.code || !s.name) throw fail('Site code and name are needed');
  return s;
}
function cleanRate(b) {
  const r = { site_id: Number(b.site_id) || null, designation: text(b.designation), rate_type: pick(b.rate_type, { monthly: 'monthly', daily: 'daily' }, 'monthly', 'Rate type') };
  r.duties = text(b.duties).slice(0, 500) || null;
  [...COMPONENTS, 'ot_rate', 'bill_rate', 'bill_ot_rate', 'min_wage', 'ot_day_rate'].forEach(k => { r[k] = amount(b[k], k.replace(/_/g, ' ')); });
  r.extra = extraOf(b, true) || {};
  if (!r.site_id) throw fail('Site is needed');
  if (!r.designation) throw fail('Designation is needed');
  return r;
}
function digits(v, len, label) {
  let s = text(v).replace(/[\s-]/g, ''); if (!s) return null;
  if (label === 'ESIC number' && /^\d{8,9}$/.test(s)) s = s.padStart(len, '0'); // Excel drops leading zeros
  if (!new RegExp(`^\\d{${len}}$`).test(s)) throw fail(`${label}: "${v}" should be ${len} digits`);
  return s;
}
const SKILLS = ['unskilled', 'semi-skilled', 'skilled', 'highly skilled'];
const EXITS = ['resigned', 'contract ended', 'retired', 'death', 'disablement', 'dismissed', 'other'];
function cleanEmployee(b) {
  if (typeof b.bank_account === 'number' && b.bank_account > 999999999999999) throw fail('Bank account: Excel has changed the last digits. Format the column as Text and type it again');
  const e = { code: text(b.code).toUpperCase(), name: text(b.name), father_name: text(b.father_name) || null,
    gender: pick(b.gender, { m: 'M', male: 'M', f: 'F', female: 'F' }, null, 'Gender'),
    dob: date(b.dob, 'Date of birth'), doj: date(b.doj, 'Date of joining'), dol: date(b.dol, 'Date of leaving'),
    site_id: Number(b.site_id) || null, designation: text(b.designation) || null, phone: text(b.phone) || null,
    uan: digits(b.uan, 12, 'UAN'), esic_no: digits(b.esic_no, 10, 'ESIC number'),
    bank_account: text(b.bank_account).replace(/\s/g, '') || null, ifsc: text(b.ifsc).toUpperCase() || null,
    pf_applicable: yes(b.pf_applicable, true), pf_basis: pick(b.pf_basis, { ceiling: 'ceiling', actual: 'actual' }, 'ceiling', 'PF basis'),
    eps_member: yes(b.eps_member, true), esi_mode: pick(b.esi_mode, { auto: 'auto', yes: 'yes', no: 'no' }, 'auto', 'ESIC'), disabled: yes(b.disabled, false),
    pan: text(b.pan).toUpperCase().replace(/\s/g, '') || null, id_last4: digits(b.id_last4, 4, 'ID last 4 digits'),
    employment_type: pick(b.employment_type, { regular: 'regular', fixed: 'fixed', 'fixed-term': 'fixed', 'fixed term': 'fixed', contract: 'contract' }, 'regular', 'Type of employment'),
    skill: pick(b.skill, Object.fromEntries(SKILLS.map(k => [k, k])), null, 'Skill'), exit_reason: pick(b.exit_reason, Object.fromEntries(EXITS.map(k => [k, k])), null, 'Reason for leaving'),
    tax_regime: pick(b.tax_regime, { new: 'new', old: 'old' }, 'new', 'Tax regime'), tax_deductions: amount(b.tax_deductions, 'Tax deductions') };
  EMP_TEXT.forEach(k => { e[k] = text(b[k]).slice(0, 400) || null; });
  if (e.pan && !/^[A-Z]{5}\d{4}[A-Z]$/.test(e.pan)) throw fail(`PAN: "${e.pan}" is not valid`);
  if (e.dob && e.doj && e.doj < e.dob) throw fail('Date of joining is before the date of birth');
  if (e.doj && e.dol && e.dol < e.doj) throw fail('Date of leaving is before the date of joining');
  if (!e.code || !e.name) throw fail('Employee code and name are needed');
  if (e.bank_account && !/^\d{6,20}$/.test(e.bank_account)) throw fail(`Bank account: "${e.bank_account}" should be digits only`);
  if (e.ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(e.ifsc)) throw fail(`IFSC: "${e.ifsc}" is not valid`);
  return e;
}
function cleanAttendance(b) {
  const a = {}; ATT_COLS.forEach(k => { a[k] = amount(b[k], k.replace(/_/g, ' ')); });
  if (a.days + a.paid_leave + a.earned_leave > 31) throw fail('Days are more than 31');
  if (a.ot_days > 31) throw fail('OT days are more than 31');
  if (a.ot_hours > 400) throw fail('OT hours look too high');
  a.extra = extraOf(b);
  return a;
}

// ---------- Saving ----------
async function save(c, table, cols, row, id, conflict) {
  const vals = cols.map(k => row[k]);
  try {
    const sql = id
      ? `UPDATE ${table} SET ${cols.map((k, i) => `${k} = $${i + 1}`).join(', ')} WHERE id = $${cols.length + 1} RETURNING *`
      : `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(', ')})` +
        (conflict ? ` ON CONFLICT (${conflict}) DO UPDATE SET ${cols.map(k => `${k} = EXCLUDED.${k}`).join(', ')}` : '') + ' RETURNING *';
    const { rows } = await c.query(sql, id ? [...vals, id] : vals);
    if (!rows[0]) throw fail('Not found.');
    return rows[0];
  } catch (e) {
    if (e.code === '23505') throw fail(table === 'pr_rates' ? 'That designation already has a rate at this site.' : 'That code is already used.');
    throw e;
  }
}
const saveSite = (b, id, c = pool, up) => save(c, 'pr_sites', SITE_COLS, cleanSite(b), id, up && 'code');
const saveRate = (b, id, c = pool, up) => save(c, 'pr_rates', RATE_COLS, cleanRate(b), id, up && 'site_id, designation');
const saveEmployee = (b, id, c = pool, up) => save(c, 'pr_employees', EMP_COLS, cleanEmployee(b), id, up && 'code');

async function saveAttendance(month, rows, user, summary, onlySites) {
  checkMonth(month);
  await tx(async c => {
    await assertOpen(c, month);
    const { rows: emps } = await c.query(
      `SELECT id, name, site_id, designation FROM pr_employees WHERE id = ANY($1)`, [rows.map(r => Number(r.employee_id))]);
    const by = new Map(emps.map(e => [e.id, e]));
    const ready = rows.map(r => {
      const e = by.get(Number(r.employee_id));
      if (!e) throw fail('Employee not found.');
      if (onlySites && !onlySites.includes(e.site_id)) throw fail(`${e.name} is not at one of your sites.`);
      if (!e.site_id || !e.designation) throw fail(`${e.name} has no site or designation.`);
      try { return { ...cleanAttendance(r), marks: r.marks || null, employee_id: e.id, site_id: e.site_id, designation: e.designation }; }
      catch (x) { throw x.userFacing ? fail(`${e.name}: ${x.message}`) : x; }
    });
    await c.query(
      `INSERT INTO pr_attendance (month, employee_id, site_id, designation, ${ATT_COLS.join(', ')}, marks, extra, updated_by)
       SELECT $1, employee_id, site_id, designation, ${ATT_COLS.join(', ')}, marks, extra, $3
       FROM jsonb_to_recordset($2::jsonb) AS x(employee_id int, site_id int, designation text, ${ATT_COLS.map(k => k + ' numeric').join(', ')}, marks jsonb, extra jsonb)
       ON CONFLICT (month, employee_id) DO UPDATE SET site_id = EXCLUDED.site_id, designation = EXCLUDED.designation, ${ATT_COLS.map(k => `${k} = EXCLUDED.${k}`).join(', ')},
         marks = COALESCE(EXCLUDED.marks, CASE WHEN (pr_attendance.days, pr_attendance.paid_leave, pr_attendance.earned_leave) = (EXCLUDED.days, EXCLUDED.paid_leave, EXCLUDED.earned_leave) THEN pr_attendance.marks END),
         extra = COALESCE(EXCLUDED.extra, pr_attendance.extra), updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [month, JSON.stringify(ready), user]);
    await c.query("UPDATE pr_runs SET stale = true WHERE month = $1", [month]);
    await audit(user, `Attendance ${month}: ${summary || rows.length + ' employee(s) saved'}`, c);
  });
}
// People who should appear on a month's attendance sheet.
async function attendanceSheet(month, siteId, onlySites) {
  checkMonth(month);
  const { rows } = await pool.query(
    `SELECT e.id AS employee_id, e.code, e.name, coalesce(a.designation, e.designation) AS designation, s.code AS site_code, s.name AS site_name,
       (a.employee_id IS NOT NULL) AS entered, (a.marks IS NOT NULL) AS daily, a.extra, ${ATT_COLS.map(k => `a.${k}::float AS ${k}`).join(', ')}
     FROM pr_employees e LEFT JOIN pr_attendance a ON a.employee_id = e.id AND a.month = $1
     JOIN pr_sites s ON s.id = coalesce(a.site_id, e.site_id)
     WHERE ($2::int IS NULL OR s.id = $2) AND ($3::int[] IS NULL OR s.id = ANY($3)) AND (a.employee_id IS NOT NULL OR
       ((e.dol IS NULL OR e.dol >= $1 || '-01') AND (e.doj IS NULL OR e.doj <= $1 || '-31')))
     ORDER BY s.name, e.name, e.code`, [month, siteId || null, onlySites || null]);
  return rows;
}

// Heads typed at a site this month or in the two before it, so its sheet has those columns.
async function headsInUse(month, siteId) {
  const from = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5) - 3, 1)).toISOString().slice(0, 7);
  const { rows } = await pool.query(`SELECT DISTINCT s.code AS site, k FROM pr_attendance a JOIN pr_sites s ON s.id = a.site_id, jsonb_object_keys(coalesce(a.extra, '{}')) k WHERE a.month >= $1 AND a.month <= $2 AND ($3::int IS NULL OR a.site_id = $3)`, [from, month, siteId || null]);
  const m = new Map(); rows.forEach(r => { if (!m.has(r.site)) m.set(r.site, new Set()); m.get(r.site).add(r.k); });
  return { of: code => heads.inOrder(m.get(code) || new Set()), all: heads.inOrder(new Set(rows.map(r => r.k))) };
}

// ---------- What earlier months add up to ----------
async function openings(c) { return new Map((await c.query('SELECT * FROM pr_opening')).rows.map(r => [r.employee_id, r])); }
// { employeeId: { 2026: { worked, taken, encashed } } } for months before "before".
async function leaveYears(c, before, employeeId) {
  const { rows } = await c.query(`SELECT employee_id, left(month, 4)::int AS y, sum((data->>'present')::numeric)::float AS worked, sum((data->>'leaveTaken')::numeric)::float AS taken,
    sum((data->>'encashDays')::numeric)::float AS encashed FROM pr_slips WHERE month < $1 AND ($2::int IS NULL OR employee_id = $2) GROUP BY 1, 2`, [before, employeeId || null]);
  const m = new Map(); rows.forEach(r => { if (!m.has(r.employee_id)) m.set(r.employee_id, {}); m.get(r.employee_id)[r.y] = r; }); return m;
}
const leaveOpening = o => o && { year: Number(o.as_of.slice(0, 4)), balance: o.leave_balance, worked: o.leave_worked, taken: o.leave_taken };
async function leaveBalances(c, month) {
  const [open, years, L] = [await openings(c), await leaveYears(c, month), (await getSettings()).leave];
  return emp => {
    const o = open.get(emp.id);
    if (!o && !(emp.doj && emp.doj >= FIRST_MONTH)) return null; // older employee with no opening balance entered
    return leaveLedger(leaveOpening(o), years.get(emp.id) || {}, Number(month.slice(0, 4)), L).balance;
  };
}
async function taxPast(c, month) {
  const ty = taxYear(month), from = `${ty}-04`, m = new Map();
  const add = (id, r) => { const x = m.get(id) || { income: 0, tax: 0, pt: 0 }; x.income += Number(r.income) || 0; x.tax += Number(r.tax) || 0; x.pt += Number(r.pt) || 0; m.set(id, x); };
  (await c.query(`SELECT employee_id, sum((data->>'gross')::numeric) AS income, sum((data->>'tds')::numeric) AS tax, sum((data->>'pt')::numeric) AS pt FROM pr_slips WHERE month >= $1 AND month < $2 GROUP BY 1`, [from, month])).rows.forEach(r => add(r.employee_id, r));
  (await c.query(`SELECT employee_id, sum(amount) AS income FROM pr_payments WHERE kind = 'bonus' AND paid_on >= $1 AND paid_on <= $2 GROUP BY 1`, [from, month + '-31'])).rows.forEach(r => add(r.employee_id, r));
  for (const [id, o] of await openings(c)) if (taxYear(o.as_of) === ty) add(id, { income: o.tax_income, tax: o.tax_paid, pt: o.pt_paid });
  return m;
}
// Loan id -> total recovered in every month except "month".
async function loansRecovered(c, month) {
  return new Map((await c.query(`SELECT (p->>'id')::int AS id, sum((p->>'amt')::numeric)::float AS amt FROM pr_slips, jsonb_array_elements(coalesce(data->'loanParts', '[]')) p WHERE $1::text IS NULL OR month <> $1 GROUP BY 1`, [month])).rows.map(r => [r.id, r.amt]));
}
// Employee id -> instalments due this month; everything left if they are leaving.
async function loansDue(c, month) {
  const rec = await loansRecovered(c, month), m = new Map();
  (await c.query("SELECT l.id, l.employee_id, l.amount::float, l.monthly::float, e.dol FROM pr_loans l JOIN pr_employees e ON e.id = l.employee_id WHERE l.status = 'active' AND l.start <= $1 ORDER BY l.id", [month])).rows.forEach(l => {
    const left = l.amount - (rec.get(l.id) || 0), due = l.dol && l.dol.slice(0, 7) <= month ? left : Math.min(left, l.monthly);
    if (due > 0) { if (!m.has(l.employee_id)) m.set(l.employee_id, []); m.get(l.employee_id).push({ id: l.id, due }); }
  });
  return m;
}
async function saveOpening(b, employeeId, c = pool) {
  let v = b.as_of; if (v instanceof Date || /^\d{5}$/.test(text(v))) v = date(v, 'First month here').slice(0, 7);
  v = text(v).replace(/^(\d{1,2})[\/-](\d{4})$/, (_, m, y) => `${y}-${m.padStart(2, '0')}`);
  if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(v)) throw fail(`First month here: "${b.as_of ?? ''}" should look like 01/2027`);
  const o = { as_of: v }; OPEN_COLS.slice(1).forEach(k => { o[k] = amount(b[k], k.replace(/_/g, ' ')); });
  await c.query(`INSERT INTO pr_opening (employee_id, ${OPEN_COLS.join(', ')}) VALUES ($1, ${OPEN_COLS.map((_, i) => '$' + (i + 2)).join(', ')})
    ON CONFLICT (employee_id) DO UPDATE SET ${OPEN_COLS.map(k => `${k} = EXCLUDED.${k}`).join(', ')}`, [employeeId, ...OPEN_COLS.map(k => o[k])]);
}

// ---------- Monthly run ----------
async function calculate(month, user) {
  checkMonth(month);
  const settings = await getSettings();
  return tx(async c => {
    await assertOpen(c, month);
    const { rows } = await c.query(
      `SELECT to_jsonb(a) AS att, to_jsonb(e) AS emp, to_jsonb(s) AS site, to_jsonb(r) AS rate FROM pr_attendance a
       JOIN pr_employees e ON e.id = a.employee_id JOIN pr_sites s ON s.id = a.site_id
       LEFT JOIN pr_rates r ON r.site_id = a.site_id AND lower(r.designation) = lower(a.designation) WHERE a.month = $1`, [month]);
    if (!rows.length) throw fail('No attendance has been entered for this month.');
    const { rows: prev } = await c.query(
      `SELECT DISTINCT employee_id FROM pr_slips WHERE month >= $1 AND month < $2 AND (data->'esi'->>'on')::boolean`, [esiPeriodStart(month), month]);
    const continuing = new Set(prev.map(r => r.employee_id));
    const [ledger, past, loans] = [await leaveBalances(c, month), await taxPast(c, month), await loansDue(c, month)];
    const slips = rows.map(({ att, emp, site, rate }) => {
      const s = computeSlip({ att, emp, site, rate: rate || {}, settings, month, esiContinuing: continuing.has(emp.id), taxPast: past.get(emp.id), leaveBalance: ledger(emp), loans: loans.get(emp.id) });
      const gaps = att.marks ? unmarked(att.marks, month, daysInMonth(month), emp.doj, emp.dol) : 0;
      if (gaps) s.warnings.push(`Some days are not marked, so they are not paid (${gaps})`);
      if (!rate) s.errors.push(`No wage rate for ${att.designation} at ${site.name}`);
      // Keep the details used, so an old payslip never changes later.
      const { code, name, father_name, uan, esic_no, bank_account, ifsc, doj, dol, gender, pan, tax_regime, dob, id_last4, bank_name } = emp;
      s.emp = { code, name, father_name, uan, esic_no, bank_account, ifsc, doj, dol, gender, pan, tax_regime, dob, id_last4, bank_name };
      s.site = { id: site.id, code: site.code, name: site.name, client: site.client, state: site.state, service_pct: site.service_pct, gst_pct: site.gst_pct, bill_mode: site.bill_mode };
      s.designation = att.designation;
      s.billRate = rate ? { type: rate.rate_type, rate: rate.bill_rate } : null;
      return { employee_id: emp.id, site_id: site.id, data: s };
    });
    // Two people sharing a bank account, UAN or ESIC number is worth a look.
    for (const [k, label] of [['bank_account', 'bank account'], ['uan', 'UAN'], ['esic_no', 'ESIC number']]) {
      const m = new Map(); slips.forEach(x => { const v = x.data.emp[k]; if (v) m.set(v, [...(m.get(v) || []), x.data]); });
      m.forEach(l => { if (l.length > 1) l.forEach(s => s.warnings.push(`Same ${label} as another person`)); });
    }
    await c.query('DELETE FROM pr_runs WHERE month = $1', [month]);
    await c.query('INSERT INTO pr_runs (month, settings, calculated_by) VALUES ($1,$2,$3)', [month, JSON.stringify(settings), user]);
    await c.query(`INSERT INTO pr_slips (month, employee_id, site_id, data)
      SELECT $1, employee_id, site_id, data FROM jsonb_to_recordset($2::jsonb) AS x(employee_id int, site_id int, data jsonb)`, [month, JSON.stringify(slips)]);
    // A later draft may depend on this month (ESIC contribution period).
    await c.query("UPDATE pr_runs SET stale = true WHERE month > $1 AND status = 'draft'", [month]);
    await audit(user, `Calculated ${month}: ${slips.length} employees`, c);
  });
}
async function getRun(month) {
  const { rows } = await pool.query('SELECT * FROM pr_runs WHERE month = $1', [checkMonth(month)]);
  return rows[0] || null;
}
async function getSlips(month, siteId, employeeId) {
  const { rows } = await pool.query(
    `SELECT employee_id, data FROM pr_slips WHERE month = $1 AND ($2::int IS NULL OR site_id = $2) AND ($3::int IS NULL OR employee_id = $3)
     ORDER BY data->'site'->>'name', data->'emp'->>'name', data->'emp'->>'code'`, [checkMonth(month), siteId || null, employeeId || null]);
  return rows.map(r => ({ employee_id: r.employee_id, ...r.data }));
}
async function setLock(month, lock, user) {
  checkMonth(month);
  await tx(async c => {
    await monthLock(c, month);
    const { rows } = await c.query('SELECT status, stale FROM pr_runs WHERE month = $1 FOR UPDATE', [month]);
    if (!rows[0]) throw fail('Calculate the month first.');
    if (lock) {
      if (rows[0].stale) throw fail('Something changed after the last calculation. Calculate again before closing.');
      const { rows: bad } = await c.query("SELECT COUNT(*)::int AS n FROM pr_slips WHERE month = $1 AND jsonb_array_length(data->'errors') > 0", [month]);
      if (bad[0].n) throw fail(`${bad[0].n} employee(s) have errors that must be fixed first.`);
    }
    await c.query('UPDATE pr_runs SET status = $2, dues = NULL, locked_at = CASE WHEN $3 THEN now() END, locked_by = $4 WHERE month = $1', [month, lock ? 'locked' : 'draft', lock, lock ? user : null]);
    await audit(user, `${lock ? 'Locked' : 'Unlocked'} ${month}`, c);
  });
}

module.exports = { addStates, addHeads, headsInUse, assertOpen, loansRecovered, openings, leaveYears, leaveOpening, saveOpening, cleanEmployee, date, SKILLS, EXITS, FIRST_MONTH, pool, init, fail, tx, audit, checkMonth, markStale, getSettings, cleanSettings, saveSite, saveRate, saveEmployee, cleanAttendance, saveAttendance, attendanceSheet, calculate, getRun, getSlips, setLock, SITE_COLS, RATE_COLS, EMP_COLS, ATT_COLS };
