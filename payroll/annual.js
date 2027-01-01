// Yearly work: bonus, leave, gratuity and income tax, plus the statutory
// registers (Forms I, IV and IX) and appointment / settlement papers.
const data = require('./data');
const { SETUP, ExcelJS, addSheet, buffer } = require('./excel');
const { COMPONENTS, daysInMonth, monthEnd } = require('./calc');
const { yearlyBonus, leaveLedger, gratuity, taxYear, annualTax } = require('./benefits');
const { esc, inr, words } = require('./payslip');
const heads = require('./heads');
const { papersPage, gaps, age, PAPERS } = require('./papers');
const { pool, fail } = data;
const n = v => Number(v) || 0;
const today = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10); // India
const dmy = s => (s ? s.split('-').reverse().join('/') : '');
const checkYear = y => { y = Number(y); if (!(y >= 2026 && y < 2100)) throw fail('Choose a year.'); return y; };

async function people(site) {
  return (await pool.query(`SELECT e.*, s.name AS site_name, s.code AS site_code, s.state, s.active AS site_active, r.rate_type, ${COMPONENTS.map(k => 'r.' + k).join(', ')}, r.extra AS rate_extra, r.duties, r.min_wage,
      (SELECT data FROM pr_slips p WHERE p.employee_id = e.id AND (data->>'fullWages')::numeric > 0 ORDER BY month DESC LIMIT 1)->>'fullWages' AS last_wages
    FROM pr_employees e LEFT JOIN pr_sites s ON s.id = e.site_id LEFT JOIN pr_rates r ON r.site_id = e.site_id AND lower(r.designation) = lower(e.designation)
    WHERE ($1::int IS NULL OR e.site_id = $1) ORDER BY s.name, e.name, e.code`, [site || null])).rows;
}
const base = e => ({ id: e.id, code: e.code, name: e.name, site: e.site_name, designation: e.designation, father: e.father_name, bank_account: e.bank_account, ifsc: e.ifsc, hold: e.hold });
const paidMap = async (kind, year) => {
  const { rows } = await pool.query('SELECT employee_id, sum(amount)::float AS amount, max(paid_on) AS paid_on FROM pr_payments WHERE kind = $1 AND ($2::int IS NULL OR year = $2) GROUP BY 1', [kind, year]);
  return new Map(rows.map(r => [r.employee_id, r]));
};

// Accounting year April (year) to March.
async function bonus(year, site) {
  checkYear(year);
  const B = (await data.getSettings()).bonus, open = await data.openings(pool), paid = await paidMap('bonus', year);
  const { rows } = await pool.query(`SELECT employee_id, sum((data->>'bonusBase')::numeric)::float AS wages, sum((data->>'paidDays')::numeric)::float AS days, sum((data->>'bonus')::numeric)::float AS monthly, count(*)::int AS months,
    bool_or((data->>'minWage')::numeric = 0) AS nomin FROM pr_slips WHERE month >= $1 AND month <= $2 GROUP BY 1`, [`${year}-04`, `${year + 1}-03`]);
  const by = new Map(rows.map(r => [r.employee_id, r]));
  return (await people(site)).map(e => {
    const s = by.get(e.id) || {}, o = open.get(e.id), use = o && taxYear(o.as_of) === year ? o : {};
    const wages = n(s.wages) + n(use.bonus_wages), days = n(s.days) + n(use.bonus_days), monthly = n(s.monthly) + n(use.bonus_paid), p = paid.get(e.id);
    const r = yearlyBonus({ wages, days, paid: monthly + n(p && p.amount) }, B);
    if (e.exit_reason === 'dismissed') { r.eligible = false; r.due = 0; r.note = 'Dismissed: decide by hand'; }
    else if (!o && !(e.doj && e.doj >= data.FIRST_MONTH) && year === 2026) r.note = 'No opening figures: months before this app are not counted';
    else if (s.nomin) r.note = `No minimum wage set: ${inr(B.base)} used`;
    if (e.hold) r.note = 'On hold: ' + e.hold;
    return { ...base(e), wages, days, monthly, paid: n(p && p.amount), paid_on: p && p.paid_on, ...r };
  }).filter(r => r.wages || r.days || r.paid);
}
async function leave(year, site) {
  checkYear(year);
  const L = (await data.getSettings()).leave, open = await data.openings(pool), years = await data.leaveYears(pool, `${year + 1}-01`);
  return (await people(site)).filter(e => !e.dol || e.dol >= `${year}-01-01`).map(e => {
    const o = open.get(e.id), r = leaveLedger(data.leaveOpening(o), years.get(e.id) || {}, year, L);
    const note = !o && !(e.doj && e.doj >= data.FIRST_MONTH) ? 'No opening balance entered' : !r.qualifies ? `Under ${L.minDays} days so far` : '';
    return { ...base(e), ...r, note, value: Math.round(Math.max(0, r.balance) * fullWages(e) / 26) };
  });
}
function fullWages(e) { return n(e.last_wages) || (n(e.basic) + n(e.da) + n(e.special) + n(e.washing) + Object.entries(e.rate_extra || {}).reduce((a, [k, v]) => a + (heads.NOT_WAGES.includes(k) ? 0 : n(v)), 0)) * (e.rate_type === 'daily' ? 26 : 1); }
async function gratuities(site) {
  const G = (await data.getSettings()).gratuity, paid = await paidMap('gratuity', null), now = today();
  return (await people(site)).map(e => {
    const left = !!e.dol, p = paid.get(e.id);
    const r = gratuity({ doj: e.doj, end: e.dol || now, wages: fullWages(e), type: e.employment_type, reason: e.dol ? e.exit_reason || 'resigned' : null }, G);
    if (e.dol && !e.exit_reason) r.note = 'Enter the reason for leaving';
    return { ...base(e), doj: e.doj, dol: e.dol, reason: e.exit_reason, left: !!left, wages: fullWages(e), service: r.service ? `${r.service.years}y ${r.service.months}m` : '', eligible: r.eligible, amount: r.amount, note: r.note,
      paid: n(p && p.amount), paid_on: p && p.paid_on, due: left && r.eligible ? Math.max(0, r.amount - n(p && p.amount)) : 0 };
  });
}
// Records bonus or gratuity as paid. The amount is always worked out here.
async function pay({ kind, year, ids, paid_on, site, note }, user) {
  if (!['bonus', 'gratuity'].includes(kind)) throw fail('Choose bonus or gratuity.');
  const on = data.date(paid_on, 'Payment date'); if (!on) throw fail('Enter the payment date.');
  return data.tx(async c => {
    await c.query("SELECT pg_advisory_xact_lock(hashtext('payroll-payments'))");
    const all = kind === 'bonus' ? await bonus(checkYear(year), site) : await gratuities(site);
    const chosen = all.filter(r => r.due > 0 && (!ids || ids.map(Number).includes(r.id))), pick = chosen.filter(r => !r.hold);
    if (!pick.length) throw fail(chosen.length ? 'This person is on hold. Release them first.' : 'Nothing is due for this selection.');
    await c.query(`INSERT INTO pr_payments (kind, year, employee_id, amount, paid_on, note, created_by) SELECT $1, $2, id, due, $3, $4, $5 FROM jsonb_to_recordset($6::jsonb) AS x(id int, due numeric)`,
      [kind, kind === 'bonus' ? year : Number(on.slice(0, 4)), on, String(note || '').slice(0, 100) || null, user, JSON.stringify(pick)]);
    await data.markStale(c);
    await data.audit(user, `Recorded ${kind} paid to ${pick.length} employee(s)`, c);
    return { count: pick.length, total: pick.reduce((a, r) => a + r.due, 0) };
  });
}
async function undoPay({ kind, year, employee_id }, user) {
  const { rowCount } = await pool.query("DELETE FROM pr_payments WHERE kind = $1 AND employee_id = $2 AND ($1 = 'gratuity' OR year = $3)", [kind, Number(employee_id), Number(year) || 0]);
  if (!rowCount) throw fail('No payment found.');
  await data.markStale(pool); await data.audit(user, `Removed a ${kind} payment for employee ${employee_id}`);
}

// Tax year April (year) to March; quarter 1-4 or null for the year.
async function tds(year, quarter, site) {
  checkYear(year);
  const from = quarter ? [`${year}-04`, `${year}-07`, `${year}-10`, `${year + 1}-01`][quarter - 1] : `${year}-04`, to = quarter ? [`${year}-06`, `${year}-09`, `${year}-12`, `${year + 1}-03`][quarter - 1] : `${year + 1}-03`;
  const open = await data.openings(pool), m = new Map();
  (await pool.query(`SELECT employee_id, sum((data->>'gross')::numeric)::float AS gross, sum((data->>'tds')::numeric)::float AS tax, sum((data->>'pt')::numeric)::float AS pt FROM pr_slips WHERE month >= $1 AND month <= $2 GROUP BY 1`, [from, to])).rows.forEach(r => m.set(r.employee_id, r));
  const bon = new Map((await pool.query("SELECT employee_id, sum(amount)::float AS a FROM pr_payments WHERE kind = 'bonus' AND paid_on >= $1 AND paid_on <= $2 GROUP BY 1", [from, to + '-31'])).rows.map(r => [r.employee_id, r.a]));
  return (await people(site)).map(e => {
    const s = m.get(e.id) || {}, o = open.get(e.id), use = !quarter && o && taxYear(o.as_of) === year ? o : {};
    const gross = n(s.gross) + n(use.tax_income) + n(bon.get(e.id)), pt = n(s.pt) + n(use.pt_paid), t = annualTax(gross, { regime: e.tax_regime, deductions: e.tax_deductions, pt });
    return { ...base(e), pan: e.pan || 'MISSING', regime: e.tax_regime, gross, pt, deductions: e.tax_regime === 'old' ? n(e.tax_deductions) : 0, taxable: t.taxable, annual: t.tax, deducted: n(s.tax) + n(use.tax_paid), earlier: n(use.tax_income) };
  }).filter(r => r.gross || r.deducted);
}

// ---------- Excel ----------
const WHO = [['code', 'Code'], ['name', 'Name'], ['site', 'Site'], ['designation', 'Designation']];
async function yearFile(kind, year, { site, quarter } = {}) {
  const wb = new ExcelJS.Workbook();
  if (kind === 'bonus') {
    const rows = await bonus(year, site);
    addSheet(wb, `Bonus ${year}-${String(year + 1).slice(2)}`, [['code', 'Code'], ['name', 'Name'], ['father', 'Father / spouse'], ['site', 'Site'], ['designation', 'Designation'], ['days', 'Days worked', 1], ['wages', 'Bonus wages', 1], ['bonus', 'Bonus for the year', 1], ['monthly', 'Paid with salary', 1], ['paid', 'Paid separately', 1], ['due', 'Still to pay', 1], ['paid_on', 'Date paid'], ['note', 'Note'], ['sign', 'Signature']], rows, { totals: true });
    const due = rows.filter(r => r.due > 0), ok = r => r.bank_account && r.ifsc && !r.hold;
    addSheet(wb, 'Bank payment', [['name', 'Beneficiary name'], ['bank_account', 'Account number'], ['ifsc', 'IFSC'], ['due', 'Amount'], ['nar', 'Narration']], due.filter(ok).map(r => ({ ...r, nar: `BONUS ${year} ${r.code}` })), { textKeys: ['bank_account'] });
    addSheet(wb, 'Pay separately', [...WHO, ['due', 'Amount', 1], ['why', 'Why']], due.filter(r => !ok(r)).map(r => ({ ...r, why: r.hold ? 'On hold: ' + r.hold : 'No bank details' })), { totals: true });
  } else if (kind === 'leave') addSheet(wb, `Leave ${year}`, [...WHO, ['opening', 'Opening balance', 1], ['worked', 'Days worked', 1], ['earned', 'Leave earned', 1], ['taken', 'Leave taken', 1], ['encashed', 'Encashed', 1], ['balance', 'Balance', 1], ['excess', 'Above carry-forward limit', 1], ['value', 'Value of balance', 1], ['note', 'Note']], await leave(year, site), { totals: true });
  else if (kind === 'gratuity') addSheet(wb, 'Gratuity', [...WHO, ['doj', 'Joined'], ['dol', 'Left'], ['reason', 'Reason'], ['service', 'Service'], ['wages', 'Last wages', 1], ['amount', 'Gratuity to date', 1], ['ok', 'Eligible now'], ['due', 'Due now', 1], ['paid', 'Paid', 1], ['paid_on', 'Date paid'], ['note', 'Note']], (await gratuities(site)).map(r => ({ ...r, doj: dmy(r.doj), dol: dmy(r.dol), ok: r.eligible ? 'Yes' : 'No' })), { totals: true });
  else if (kind === 'tds') {
    const rows = await tds(year, quarter, site);
    addSheet(wb, quarter ? `Form 138 working Q${quarter}` : 'Form 130 working', [...WHO, ['pan', 'PAN'], ['regime', 'Regime'], ['earlier', 'Of which before this app', 1], ['gross', 'Gross salary', 1], ...(quarter ? [] : [['pt', 'Professional tax', 1], ['deductions', 'Declared deductions', 1], ['taxable', 'Taxable income', 1], ['annual', 'Tax on pay to date', 1]]), ['deducted', 'Tax deducted', 1]], rows, { totals: true });
  } else throw fail('Not found.');
  return buffer(wb);
}

// Rows of a register, under the heading block the wage rules ask for.
function formSheet(wb, name, title, co, heads, cols, rows) {
  const ws = wb.addWorksheet(name.replace(/[\\/*?:[\]]/g, ' ').slice(0, 31), { pageSetup: { orientation: 'landscape', paperSize: 8, fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  ws.addRow([title]).font = { bold: true, size: 13 };
  [['Name of the Establishment', co.name], ['Name of the Employer', co.employer], ['Name of the Owner', co.owner], ...heads].forEach(r => ws.addRow([`${r[0]}: ${r[1] || ''}`]));
  const h = ws.addRow(cols.map(c => c[0])), no = ws.addRow(cols.map((_, i) => i + 1));
  h.font = { bold: true }; h.alignment = { wrapText: true, vertical: 'top' }; no.font = { italic: true };
  rows.forEach((r, i) => ws.addRow(cols.map(c => c[1](r, i) ?? '')));
  cols.forEach((c, i) => { ws.getColumn(i + 1).width = c[2] || 12; });
  ws.pageSetup.printTitlesRow = `${h.number}:${no.number}`;
  ws.views = [{ state: 'frozen', ySplit: no.number, xSplit: 3 }];
}
const rulesFor = state => (state === 'Maharashtra' ? 'Maharashtra Wage Rules, 2026' : 'Code on Wages (Central) Rules, 2026');
const regNo = co => ['Registration Number (LIN)', co.lin], panTan = co => ['PAN/TAN of the Employer', [co.pan, co.tan].filter(Boolean).join(' / ')];
const SK = { 'highly skilled': 'HS', skilled: 'S', 'semi-skilled': 'SS', unskilled: 'US' }, TY = { regular: 'P', fixed: 'FT', contract: 'T' };
async function formI(site) {
  const wb = new ExcelJS.Workbook(), co = (await data.getSettings()).company, emps = await people(site);
  const files = new Map((await pool.query("SELECT employee_id, array_agg(kind) AS k FROM pr_files WHERE employee_id IS NOT NULL GROUP BY 1")).rows.map(r => [r.employee_id, r.k]));
  const has = (e, k) => ((files.get(e.id) || []).includes(k) ? 'On file' : '');
  const name = e => e.name.trim().split(/\s+/), pay = e => (e.rate_type ? `${COMPONENTS.reduce((a, k) => a + n(e[k]), 0)} per ${e.rate_type === 'daily' ? 'day' : 'month'}` : '');
  const cols = [['Employee Code', e => e.code], ['Name', e => (name(e).length > 1 ? name(e).slice(0, -1).join(' ') : e.name), 20], ['Surname', e => (name(e).length > 1 ? name(e).pop() : ''), 16], ['Gender', e => e.gender], ["Father's/Mother's/Spouse Name", e => e.father_name, 22], ['Date of Birth', e => dmy(e.dob)],
    ['Place of Birth', e => e.birth_place], ['Nationality', () => 'Indian'], ['Education Level', e => e.education], ['Date of Joining', e => dmy(e.doj)], ['Designation', e => e.designation, 16], ['Category (HS/S/SS/US)', e => SK[e.skill]], ['Type of Employment (P/T/FT/T/B)', e => TY[e.employment_type]],
    ['Details of Posting', e => e.site_name, 22], ['Pay', pay, 16], ['Promotion', () => ''], ['Mobile Number', e => e.phone, 14], ['UAN', e => e.uan, 15], ['PAN', e => e.pan, 13], ['Nominee', e => [e.nominee, e.nominee_relation].filter(Boolean).join(', '), 20], ['Details of Family', e => e.family, 22], ['EPS/NPS', e => (e.pf_applicable && e.eps_member ? 'EPS' : '')],
    ['ESIC IP No.', e => e.esic_no, 14], ['Aadhaar', e => (e.id_last4 ? 'XXXX XXXX ' + e.id_last4 : ''), 17], ['Bank A/c Number', e => e.bank_account, 20], ['Bank', e => (e.ifsc || '').slice(0, 4)], ['Branch (IFSC)', e => e.ifsc, 14], ['Present Address', e => e.address, 30], ['Permanent Address', e => e.permanent_address, 30],
    ['Service Book No.', () => ''], ['Date of Exit', e => dmy(e.dol)], ['Reason for Exit', e => e.exit_reason], ['Mark of Identification', e => e.id_mark, 18], ['Photo', e => has(e, 'photo')], ['Specimen Signature/Thumb Impression', e => has(e, 'signature'), 14], ['Remarks', () => '']];
  const groups = new Map(); emps.forEach(e => { const k = e.site_code || 'No site'; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(e); });
  if (!groups.size) throw fail('No employees here.');
  for (const [k, rows] of groups) formSheet(wb, k, `FORM I – EMPLOYEE REGISTER (${rulesFor(rows[0].state)})`, co, [panTan(co), regNo(co)], cols, rows);
  return buffer(wb);
}
async function monthForm(kind, month, site) {
  const run = await data.getRun(month); if (!run) throw fail('Calculate the month first.');
  const slips = await data.getSlips(month, site), wb = new ExcelJS.Workbook(), co = { ...(await data.getSettings()).company, ...Object.fromEntries(Object.entries(run.settings.company).filter(x => x[1])) };
  const draft = run.status === 'locked' ? '' : ' – DRAFT', nd = daysInMonth(month), allow = o => n(o.hra) + n(o.conveyance) + n(o.washing) + n(o.special), period = `01/${month.slice(5)}/${month.slice(0, 4)} to ${dmy(monthEnd(month))}`;
  const IV = [['Sr. No. in Employee Register', s => s.emp.code], ['Name', s => s.emp.name, 22], ['Designation', s => s.designation, 16], ['Department', s => s.site.name, 18], ['Duration of payment', () => 'Monthly'], ['Wage period', () => period, 22], ['Total days worked', s => s.paidDays], ['Overtime hours', s => s.otHours + (s.otDays || 0) * run.settings.ot.hoursPerDay],
    ['Rate: Basic', s => s.rate.basic], ['Rate: DA', s => s.rate.da], ['Rate: Allowances', s => allow(s.rate) + heads.sum(s.rate.extra)], ['Rate: Overtime per hour', s => (s.otHours ? s.otRate : s.otDays ? Number((s.otDayRate / run.settings.ot.hoursPerDay).toFixed(2)) : '')], ['Earned: Basic', s => s.earn.basic], ['Earned: DA', s => s.earn.da], ['Earned: Allowances and other', s => allow(s.earn) + heads.sum(s.more) + s.otherEarn + s.bonus + s.encash], ['Earned: Overtime', s => s.ot],
    ['Total wages earned', s => s.gross], ['EPF', s => s.pf.ee], ['ESIC', s => s.esi.ee], ['Society', () => 0], ['Income tax', s => s.tds], ['Insurance', () => 0], ['Advances', s => s.advance + n(s.loan)], ['Recovery of fine', s => n((s.cuts || {})['d.fine']) + n((s.cuts || {})['d.penalty'])], ['Recovery for damage/loss', () => 0], ['Total deductions', s => s.deductions], ['Others (PT, LWF, other)', s => s.pt + s.lwf.ee + s.otherDed + heads.sum(s.cuts) - n((s.cuts || {})['d.fine']) - n((s.cuts || {})['d.penalty'])],
    ['Net payment', s => s.net], ['Date of payment', () => dmy(run.paid_on)], ['Receipt by employee / bank transaction ID', s => (s.emp.bank_account ? 'Bank a/c ending ' + s.emp.bank_account.slice(-4) : ''), 22], ['Nature of acts/omissions for fine', () => ''], ['Amount of fine', () => ''], ['Damage/loss caused by neglect', () => ''], ["Employer's signature", () => '', 16]];
  const IX = [['Sr. No.', (s, i) => i + 1, 6], ['Employee Code', s => s.emp.code], ['Name', s => s.emp.name, 22], ['Designation', s => s.designation, 16], ['Shift', () => ''], ['Place of work / Section / Department', s => s.site.name, 18],
    ...Array.from({ length: nd }, (_, i) => [String(i + 1), s => (s.marks || {})[i + 1], 5]), ['Total number of days worked', s => s.present], ['Total overtime hours worked', s => s.otHours + (s.otDays || 0) * run.settings.ot.hoursPerDay], ['Tour or assignment outside the work place', () => ''], ['Signature of register keeper', () => '', 16]];
  const groups = new Map(); slips.forEach(s => { if (!groups.has(s.site.code)) groups.set(s.site.code, []); groups.get(s.site.code).push(s); });
  if (!groups.size) throw fail('No one was paid at this site this month.');
  for (const [k, rows] of groups) kind === 'iv' ? formSheet(wb, k, `FORM IV – REGISTER OF WAGES, OVERTIME, ADVANCES, FINES AND DEDUCTIONS FOR DAMAGE AND LOSS (${rulesFor(rows[0].site.state)})${draft}`, co, [panTan(co), regNo(co)], IV, rows)
    : formSheet(wb, k, `FORM IX – ATTENDANCE REGISTER CUM MUSTER ROLL (${rulesFor(rows[0].site.state)})${draft}`, co, [regNo(co), ['For the Month of', `${month.slice(5)}/${month.slice(0, 4)}`]], IX, rows);
  return buffer(wb);
}

// ---------- Papers ----------
const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><style>*{box-sizing:border-box}body{margin:0;font:14px/1.5 Arial,sans-serif;color:#14213A;background:#EFEBE4}.bar{padding:12px 16px;background:#12294A}.bar button{height:44px;padding:0 18px;border:0;border-radius:8px;background:#C0272D;color:#fff;font:600 15px Arial}
main{background:#fff;max-width:190mm;margin:16px auto;padding:12mm}h1{font-size:18px;margin:0}h2{font-size:16px;margin:16px 0 8px;color:#1B3E6F}table{width:100%;border-collapse:collapse}td,th{padding:5px 6px;border:1px solid #bbb;text-align:left;vertical-align:top}.n{text-align:right;white-space:nowrap}.sig{display:flex;justify-content:space-between;gap:24px;margin-top:56px}.sig img{display:block;height:44px;margin-top:-44px}.warn{color:#9E1E23}
@media(max-width:600px){main{padding:16px;margin:0}}@media print{@page{size:A4;margin:12mm}body{background:#fff}.bar{display:none}main{margin:0;padding:0;max-width:none}}</style></head><body><div class="bar"><button onclick="print()">Print or save as PDF</button></div><main>${body}</main></body></html>`;
async function one(id) { const e = (await pool.query('SELECT site_id FROM pr_employees WHERE id = $1', [id])).rows[0]; const p = e && (await people(e.site_id)).find(x => x.id === id); if (!p) throw fail('Employee not found.'); return p; }
async function letter(id) {
  const e = await one(id), s = await data.getSettings(), co = s.company, full = n(e.basic) + n(e.da), other = [['HRA', e.hra], ['Conveyance', e.conveyance], ['Washing', e.washing], ['Special', e.special], ...heads.used([e.rate_extra]).map(k => [heads.nameOf(k), e.rate_extra[k]])].filter(x => n(x[1])).map(x => `${x[0]} ₹${inr(x[1])}`).join(', '), per = e.rate_type === 'daily' ? 'per day' : 'per month';
  if (!e.rate_type) throw fail(`Set a wage rate for ${e.designation || 'this designation'} at ${e.site_name || 'the site'} first.`);
  const esi = e.esi_mode === 'yes' || (e.esi_mode === 'auto' && fullWages({ ...e, last_wages: 0 }) <= (e.disabled ? s.esi.ceilingDisabled : s.esi.ceiling));
  const rows = [['Name of employee', e.name], ['Date of birth', dmy(e.dob)], ["Father's / Mother's name", e.father_name], ['Aadhaar number (with consent)', e.id_last4 ? 'XXXX XXXX ' + e.id_last4 : ''], ['Labour Identification Number of the establishment', co.lin], ['UAN / ESIC insurance number', [e.uan, e.esic_no].filter(Boolean).join(' / ')], ['Designation', e.designation],
    ['Type of employment', { regular: 'Regular', fixed: 'Fixed-term employment', contract: 'Contractual' }[e.employment_type]], ['Category of skill', e.skill], ['Date of joining', dmy(e.doj)], ['Wages: Basic and Dearness Allowance', `Basic ₹${inr(e.basic)}, DA ₹${inr(e.da)} (total ₹${inr(full)} ${per})`], ['Other allowances', other ? `${other} ${per}` : 'None'],
    ['Social security benefits', [e.pf_applicable && 'EPF', esi && 'ESIC'].filter(Boolean).join(' and ') || 'Not applicable'], ['Broad nature of duties', e.duties || `Work of ${e.designation} as assigned at ${e.site_name}`], ['Maternity benefits (women employees)', e.gender === 'F' ? 'As per Chapter VI of the Code on Social Security, 2020' : 'Not applicable'], ['Any other information', `Place of work: ${e.site_name}`]];
  const missing = rows.filter(r => !r[1]).map(r => r[0]);
  return page('Appointment letter ' + e.name, `<h1>${esc(co.name)}</h1><div>${esc(co.address)}</div><h2>Letter of Appointment</h2><p>Employee code ${esc(e.code)}</p><p>Dear ${esc(e.name)},</p><p>You are appointed on the terms below.</p><table>${rows.map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r[0])}</td><td><b>${esc(r[1] || '–')}</b></td></tr>`).join('')}</table>${missing.length ? `<p class="warn">Still blank: ${esc(missing.join(', '))}</p>` : ''}<div class="sig"><div>For ${esc(co.name)}<br>Authorised signatory</div><div>Received by<br>${esc(e.name)}</div></div>`);
}
async function settlement(id) {
  const e = await one(id); if (!e.dol) throw fail('Enter the date of leaving first.');
  const co = (await data.getSettings()).company, find = async p => (await p).find(r => r.id === id) || {}, y = taxYear(e.dol.slice(0, 7));
  const [g, l, b, b0] = [await find(gratuities(e.site_id)), await find(leave(Number(e.dol.slice(0, 4)), e.site_id)), await find(bonus(y, e.site_id)), y > 2026 ? await find(bonus(y - 1, e.site_id)) : {}];
  const slip = (await data.getSlips(e.dol.slice(0, 7), null, id))[0], rows = [[`Salary for ${e.dol.slice(5, 7)}/${e.dol.slice(0, 4)} (net)`, slip ? slip.net : 0, slip ? '' : 'Month not calculated yet'], [`Leave balance, ${Math.max(0, n(l.balance))} days`, n(l.value), l.note], ['Gratuity' + (g.service ? `, service ${g.service}` : ''), n(g.due), g.eligible ? (g.paid ? 'Already paid ' + inr(g.paid) : g.note) : g.note || 'Not eligible'], [`Bonus ${y}-${String(y + 1).slice(2)}`, n(b.due), b.note || (b.eligible ? '' : 'Not eligible')], ...(b0.due ? [[`Bonus ${y - 1}-${String(y).slice(2)}`, b0.due, b0.note]] : [])];
  const rec = await data.loansRecovered(pool, null), owed = (await pool.query("SELECT id, amount::float FROM pr_loans WHERE employee_id = $1 AND status = 'active'", [id])).rows.reduce((a, l) => a + l.amount - (rec.get(l.id) || 0), 0);
  if (owed > 0) rows.push(['Loan still to be recovered', -owed, slip ? 'Not covered by the last salary' : '']);
  const total = rows.reduce((a, r) => a + r[1], 0);
  return page('Settlement ' + e.name, `<h1>${esc(co.name)}</h1><div>${esc(co.address)}</div><h2>Full and final settlement</h2><p><b>${esc(e.name)}</b> (${esc(e.code)}), ${esc(e.designation)}, ${esc(e.site_name)}<br>Joined ${dmy(e.doj) || '–'} · Left ${dmy(e.dol)} · Reason: ${esc(e.exit_reason || 'not entered')}</p><table><tr><th>Item</th><th class="n">Amount ₹</th><th>Note</th></tr>${rows.map(r => `<tr><td>${esc(r[0])}</td><td class="n">${inr(r[1])}</td><td>${esc(r[2] || '')}</td></tr>`).join('')}<tr><th>Total</th><th class="n">${inr(total)}</th><td></td></tr></table><p>Rupees ${words(total)} only.</p><p>Recover any advance, uniform or equipment by entering it in the last month's attendance before calculating.</p><div class="sig"><div>For ${esc(co.name)}</div><div>Received in full<br>${esc(e.name)}</div></div>`);
}
async function papers(kind, site, employee) {
  if (!PAPERS.includes(kind)) throw fail('Not found.');
  if (!site && !employee) throw fail('Choose a site.');
  const list = employee ? [await one(employee)] : (await people(site)).filter(e => !e.dol).slice(0, 1000); if (!list.length) throw fail('No one is working at this site.');
  const { rows } = await pool.query('SELECT id, kind, employee_id FROM pr_files WHERE employee_id = ANY($1)', [list.map(e => e.id)]), files = new Map();
  rows.forEach(f => files.set(f.employee_id, [...(files.get(f.employee_id) || []), f]));
  return papersPage(kind, list.map(e => ({ ...e, files: files.get(e.id) })), (await data.getSettings()).company, today());
}
// Everyone working now with a missing detail (fill the yellow cells and upload
// the same file again), plus ages and details shared by two people.
async function staffCheck(site) {
  const s = await data.getSettings(), all = (await people(site)).filter(e => !e.dol), wb = new ExcelJS.Workbook(), now = today();
  const covered = e => e.esi_mode === 'yes' || (e.esi_mode === 'auto' && fullWages(e) > 0 && fullWages(e) <= (e.disabled ? s.esi.ceilingDisabled : s.esi.ceiling));
  const keys = ['code', 'name', 'site', 'designation', 'father_name', 'gender', 'dob', 'doj', 'phone', 'uan', 'esic_no', 'bank_account', 'ifsc'], cols = keys.map(k => SETUP.Employees.find(c => c[0] === k));
  const list = all.map(e => ({ e, miss: gaps(e, covered(e)) })).filter(x => x.miss.length);
  const ws = addSheet(wb, 'Employees', cols, list.map(({ e }) => ({ ...e, site: e.site_code, dob: dmy(e.dob), doj: dmy(e.doj) })), { textKeys: keys });
  list.forEach(({ miss }, i) => miss.forEach(k => { ws.getRow(i + 2).getCell(keys.indexOf(k) + 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF200' } }; }));
  const soon = new Date(now + 'T00:00:00Z'); soon.setUTCMonth(soon.getUTCMonth() + 6); const then = soon.toISOString().slice(0, 10), W = [['code', 'Code'], ['name', 'Name'], ['site_name', 'Site'], ['dob', 'Date of birth'], ['age', 'Age'], ['note', 'What to check']];
  addSheet(wb, 'Age', W, all.filter(e => e.dob).map(e => ({ ...e, dob: dmy(e.dob), age: age(e.dob, now), note: age(e.dob, now) < 18 ? 'Under 18' : e.doj && age(e.dob, e.doj) < 18 ? 'Was under 18 on joining' : age(e.dob, now) >= 58 ? '58 or older: PF pension stops at 58' : age(e.dob, then) >= 58 ? 'Turns 58 within 6 months' : '' })).filter(e => e.note));
  const same = []; for (const [k, l] of [['uan', 'UAN'], ['esic_no', 'ESIC number'], ['bank_account', 'Bank account'], ['pan', 'PAN'], ['phone', 'Phone']]) { const m = new Map(); all.forEach(e => { if (e[k]) m.set(e[k], [...(m.get(e[k]) || []), e]); }); m.forEach((g, v) => { if (g.length > 1) g.forEach(e => same.push({ what: l, value: v, code: e.code, name: e.name, site: e.site_name })); }); }
  addSheet(wb, 'Same details', [['what', 'Same'], ['value', 'Number'], ['code', 'Code'], ['name', 'Name'], ['site', 'Site']], same, { textKeys: ['value'] });
  addSheet(wb, 'How to use', [['t', 'How to use this file']], ['Fill only the yellow cells on the Employees sheet.', 'Upload it at Staff > Load everyone from Excel > Upload workbook.', 'Blank cells keep what is already saved. No one is deleted.', 'The Age and Same details sheets are only for checking.'].map(t => ({ t }))).getColumn(1).width = 80;
  return buffer(wb);
}
module.exports = { papers, staffCheck, bonus, leave, gratuities, tds, pay, undoPay, yearFile, formI, monthForm, letter, settlement };
