// Excel templates, imports and the monthly files (registers, PF, ESIC, bank…).
const ExcelJS = require('exceljs');
const JSZip = require('jszip');
const data = require('./data');
const sbi = require('./sbi');
const heads = require('./heads');
const { COMPONENTS, LABELS, daysInMonth, rupee } = require('./calc');

const SETUP = {
  Sites: [['code', 'Site code'], ['name', 'Site name'], ['client', 'Client'], ['state', 'State'], ['day_basis', 'Day basis (26 or calendar)'],
    ['bill_mode', 'Billing (rate or cost)'], ['service_pct', 'Service charge %'], ['gst_pct', 'GST %'], ['bonus_mode', 'Bonus paid (yearly or monthly)']],
  'Wage rates': [['site', 'Site code'], ['designation', 'Designation'], ['rate_type', 'Rate type (monthly or daily)'],
    ...COMPONENTS.map(k => [k, LABELS[k]]), ['ot_rate', 'OT rate per hour'], ['bill_rate', 'Bill rate'], ['bill_ot_rate', 'Bill OT rate per hour'], ['min_wage', 'Minimum wage per month'], ['ot_day_rate', 'OT rate per day'], ['duties', 'Nature of duties']],
  Employees: [['code', 'Employee code'], ['name', 'Name'], ['father_name', 'Father / husband name'], ['gender', 'Gender (M or F)'], ['dob', 'Date of birth'],
    ['doj', 'Date of joining'], ['dol', 'Date of leaving'], ['site', 'Site code'], ['designation', 'Designation'], ['phone', 'Phone'], ['uan', 'UAN'],
    ['esic_no', 'ESIC number'], ['bank_account', 'Bank account'], ['ifsc', 'IFSC'], ['bank_name', 'Bank name'], ['pf_applicable', 'PF (yes or no)'], ['pf_basis', 'PF on (ceiling or actual)'],
    ['eps_member', 'Pension EPS (yes or no)'], ['esi_mode', 'ESIC (auto, yes or no)'], ['disabled', 'Disability (yes or no)'],
    ['pan', 'PAN'], ['employment_type', 'Employment (regular, fixed or contract)'], ['skill', 'Skill (unskilled, semi-skilled, skilled, highly skilled)'], ['exit_reason', 'Reason for leaving'],
    ['address', 'Present address'], ['permanent_address', 'Permanent address'], ['birth_place', 'Place of birth'], ['education', 'Education'], ['nominee', 'Nominee'], ['nominee_relation', 'Nominee relation'],
    ['family', 'Family members'], ['id_last4', 'Aadhaar last 4 digits'], ['id_mark', 'Identification mark'], ['tax_regime', 'Tax regime (new or old)'], ['tax_deductions', 'Yearly tax deductions (old regime)']],
  'Opening balances': [['code', 'Employee code'], ['as_of', 'First month here (MM/YYYY)'], ['leave_balance', 'Leave balance on that date'], ['leave_worked', 'Days worked this calendar year'], ['leave_taken', 'Leave taken this calendar year'],
    ['bonus_days', 'Days worked since April'], ['bonus_wages', 'Bonus wages since April'], ['bonus_paid', 'Bonus already paid since April'], ['tax_income', 'Gross salary since April'], ['tax_paid', 'Income tax cut since April'], ['pt_paid', 'Professional tax since April']],
};
const ATT = [['code', 'Employee code'], ['name', 'Name'], ['site_name', 'Site'], ['designation', 'Designation'], ['days', 'Days present'], ['paid_leave', 'Paid holidays / other paid leave'], ['earned_leave', 'Earned leave taken'], ['encash_days', 'Leave days encashed'],
  ['ot_days', 'OT days'], ['ot_hours', 'OT hours'], ['other_earning', 'Other earning'], ['advance', 'Advance'], ['other_deduction', 'Other deduction']];
const TEXT_COLS = ['code', 'site', 'phone', 'uan', 'esic_no', 'bank_account', 'dob', 'doj', 'dol', 'pan', 'id_last4', 'as_of'];

function addSheet(wb, name, cols, rows, { totals = false, textKeys = [] } = {}) {
  const ws = wb.addWorksheet(name.replace(/[\\/*?:[\]]/g, ' ').slice(0, 31));
  ws.columns = cols.map(([key, header]) => ({ key, header, width: Math.min(34, Math.max(11, header.length + 2, ...rows.slice(0, 200).map(r => String(r[key] ?? '').length + 2))) }));
  ws.addRows(rows);
  if (totals && rows.length) {
    const t = {}; cols.forEach(([k, , sum]) => { if (sum) t[k] = Number(rows.reduce((a, r) => a + (Number(r[k]) || 0), 0).toFixed(2)); });
    t[cols[0][0]] = 'Total'; ws.addRow(t).font = { bold: true };
  }
  const h = ws.getRow(1); h.font = { bold: true, color: { argb: 'FFFFFFFF' } }; h.alignment = { wrapText: true, vertical: 'middle' };
  cols.forEach((_, i) => { h.getCell(i + 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1B3E6F' } }; });
  textKeys.forEach(k => { ws.getColumn(k).numFmt = '@'; });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  return ws;
}
const buffer = wb => wb.xlsx.writeBuffer().then(Buffer.from);

// A list of the other headings the app understands, as the last sheet of a template.
const MORE = 'More columns';
function moreColumns(wb, rates) {
  addSheet(wb, MORE, [['name', rates ? 'Headings you can add to Wage rates' : 'Headings you can add to the first sheet'], ['kind', 'Kind'], ['pf', 'Counts for PF and ESIC']],
    heads.ALL.filter(h => !rates || !h.cut).map(h => ({ name: h.name, kind: h.cut ? 'Deduction' : 'Pay', pf: h.cut ? '' : h.counts ? 'Yes' : 'No' })));
}
function attSheet(wb, month, rows, ids) {
  addSheet(wb, 'Attendance ' + month, [...ATT, ...ids.map(id => [id, heads.nameOf(id)])], rows.map(r => ({ ...r, ...(r.extra || {}) })), { textKeys: ['code'] });
  moreColumns(wb);
}
function setupTemplate() {
  const wb = new ExcelJS.Workbook();
  for (const [name, cols] of Object.entries(SETUP)) addSheet(wb, name, cols, [], { textKeys: TEXT_COLS.filter(k => cols.some(c => c[0] === k)) });
  moreColumns(wb, true);
  return buffer(wb);
}
const siteFile = (month, name) => `Attendance_${month}_${String(name).replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 100)}`;
// A ZIP with one attendance sheet for each site.
async function attendanceZip(month) {
  const zip = new JSZip(), by = new Map(), used = new Set(), inUse = await data.headsInUse(data.checkMonth(month));
  for (const r of await data.attendanceSheet(month)) { if (!by.has(r.site_code)) by.set(r.site_code, []); by.get(r.site_code).push(r); }
  if (!by.size) throw data.fail('No one works at any site in this month. Add sites and staff first.');
  for (const [code, rows] of by) {
    let name = siteFile(month, rows[0].site_name); if (used.has(name.toLowerCase())) name += '_' + code.replace(/[^A-Za-z0-9]+/g, '_');
    used.add(name.toLowerCase());
    const wb = new ExcelJS.Workbook(); attSheet(wb, month, rows, inUse.of(code));
    zip.file(name + '.xlsx', await buffer(wb));
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}
async function attendanceTemplate(month, siteId) {
  const wb = new ExcelJS.Workbook(), rows = await data.attendanceSheet(month, siteId);
  attSheet(wb, month, rows, (await data.headsInUse(month, siteId)).all);
  return buffer(wb);
}

// ---------- Reading uploads ----------
const norm = s => String(s ?? '').toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9]/g, '');
function cellValue(v) {
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    if ('result' in v) return cellValue(v.result);
    if (v.richText) return v.richText.map(t => t.text).join('');
    if ('text' in v) return cellValue(v.text);
    if (v.error) return '';
  }
  return v;
}
// A formula that gives 0 has no result in cell.value, only in cell.result.
const read = cell => { const v = cell.value; return v && typeof v === 'object' && ('formula' in v || 'sharedFormula' in v) ? cellValue(cell.result) : cellValue(v); };
const excelError = cell => { const v = cell.value, r = v && typeof v === 'object' ? (v.error ? v : cell.result) : null; return r && r.error ? r.error : null; };
async function load(buf) {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buf); } catch (e) { throw data.fail('This file could not be read. Save it as .xlsx in Excel and try again.'); }
  return wb;
}
const ALSO = { empname: 'name', nameofemployee: 'name', staffname: 'name', workername: 'name', nameofworkman: 'name', empcode: 'code', empno: 'code', empid: 'code', employeeno: 'code', employeeid: 'code', code: 'code', ecode: 'code', employeename: 'name', days: 'days', presentdays: 'days', present: 'days', payabledays: 'days', workingdays: 'days', daysworked: 'days', totaldays: 'days', noofdays: 'days', noofdaysworked: 'days', attendance: 'days',
  otday: 'ot_days', extraduty: 'ot_days', extraduties: 'ot_days', extradays: 'ot_days', doubleduty: 'ot_days', othrs: 'ot_hours', othour: 'ot_hours', overtimehours: 'ot_hours', adv: 'advance', salaryadvance: 'advance', leave: 'earned_leave', paidleave: 'earned_leave', paidholidays: 'paid_leave', holidays: 'paid_leave' };
// byName: a sheet with names but no employee codes is also fine.
function readRows(ws, cols, extra, byName) {
  // The heading row can be anywhere in the first 15 rows.
  const want = new Map(cols.map(([k, h]) => [norm(h), k]));
  let head = null, headRow = 0, skipped = [];
  for (let r = 1; r <= Math.min(15, ws.rowCount) && !head; r++) {
    const m = {}, left = [];
    ws.getRow(r).eachCell((c, i) => { const v = cellValue(c.value), k = want.get(norm(v)) || (cols === ATT && ALSO[norm(v)]) || (extra && extra(v)); if (k && !(k in m)) m[k] = i; else if (!k && String(v ?? '').trim() && !/^(sr|sl|si|s)?(no|number)?$|^total|^(signature|remarks?|site|sitename|sitecode|designation|month|client|clientname|sno)/.test(norm(v))) left.push(String(v).trim().slice(0, 60)); });
    if ('code' in m || ('site' in m && 'designation' in m) || (byName && 'name' in m && Object.keys(m).some(k => k === 'days' || /^d\d/.test(k)))) { head = m; headRow = r; skipped = left; }
  }
  if (!head) throw data.fail(`Sheet "${ws.name}": the heading row was not found. Use the template's headings.`);
  const out = [];
  for (let r = headRow + 1; r <= ws.rowCount; r++) {
    const row = { _row: r }; let any = false;
    for (const [k, i] of Object.entries(head)) { const cell = ws.getRow(r).getCell(i), v = read(cell), bad = excelError(cell); if (bad) (row._bad ||= []).push(`"${heads.isHead(k) ? heads.nameOf(k) : (cols.find(c => c[0] === k) || [0, 'day ' + k.slice(1)])[1]}" shows ${bad}`); if (v !== null && v !== undefined && v !== '') { row[k] = v; any = true; } }
    const key = String(row.code ?? row.site ?? (byName ? row.name : '') ?? '').trim();
    if (any && key && !/^(grand )?total$/i.test(key)) out.push(row);
  }
  return { rows: out, head, skipped };
}
function reportErrors(errors) {
  if (!errors.length) return;
  const e = data.fail(`Nothing was saved. Fix ${errors.length} problem${errors.length === 1 ? '' : 's'} and upload again.`);
  e.details = errors.slice(0, 100); throw e;
}

const payHead = v => { const id = heads.idOf(v); return id && id.startsWith('p.') ? id : null; };
async function importSetup(buf, user) {
  const wb = await load(buf), counts = {}, errors = [];
  await data.tx(async c => {
    const seen = {};
    const each = async (name, fn) => {
      const ws = wb.worksheets.find(w => norm(w.name) === norm(name)); if (!ws) return;
      const { rows } = readRows(ws, SETUP[name], name === 'Wage rates' && payHead); if (!rows.length) return; counts[name] = rows.length; seen[name] = new Set();
      for (const r of rows) {
        await c.query('SAVEPOINT r');
        try {
          const key = name === 'Wage rates' ? norm(r.site) + '|' + String(r.designation ?? '').trim().toLowerCase() : String(r.code).trim().toUpperCase();
          if (seen[name].has(key)) throw data.fail('This row repeats an earlier one');
          seen[name].add(key); await fn(r);
        } catch (e) { await c.query('ROLLBACK TO r'); if (!e.userFacing) throw e; errors.push(`${name}, row ${r._row}: ${e.message}`); }
      }
    };
    let sites = new Map();
    const siteId = code => { const id = sites.get(String(code ?? '').trim().toUpperCase()); if (!id) throw data.fail(`Site code "${code ?? ''}" not found`); return id; };
    // Blank cells keep what is already stored, so a part-filled sheet is safe.
    const old = async (sql, args) => { const { rows } = await c.query(sql, args); return rows[0] || {}; };
    const code = r => String(r.code).trim().toUpperCase();
    await each('Sites', async r => data.saveSite({ ...await old('SELECT * FROM pr_sites WHERE code = $1', [code(r)]), ...r }, null, c, true));
    sites = new Map((await c.query('SELECT code, id FROM pr_sites')).rows.map(r => [r.code, r.id]));
    await each('Wage rates', async r => { const s = siteId(r.site), o = await old('SELECT * FROM pr_rates WHERE site_id = $1 AND lower(designation) = lower($2)', [s, String(r.designation ?? '').trim()]);
      return data.saveRate({ ...o, ...r, designation: o.designation || r.designation, site_id: s }, null, c, true); });
    await each('Employees', async r => { const o = await old('SELECT * FROM pr_employees WHERE code = $1', [code(r)]); return data.saveEmployee({ ...o, ...r, site_id: r.site === undefined ? o.site_id : siteId(r.site) }, null, c, true); });
    await each('Opening balances', async r => { const o = await old('SELECT id FROM pr_employees WHERE code = $1', [code(r)]); if (!o.id) throw data.fail(`Employee code "${r.code}" not found`); return data.saveOpening(r, o.id, c); });
    if (!Object.keys(counts).length) throw data.fail('Nothing to load. Fill the Sites, Wage rates, Employees or Opening balances sheet.');
    reportErrors(errors);
    await data.markStale(c);
    await data.audit(user, 'Imported ' + Object.entries(counts).map(([k, n]) => `${n} ${k.toLowerCase()}`).join(', '), c);
  });
  return counts;
}

const CODES = { P: 1, HD: 0.5, A: 0, L: 0, AB: 0, LWP: 0 }, PAID = { PH: 1, H: 1, CL: 1, SL: 1 }, EARNED = ['PL', 'EL'];
// siteId: read the sheet for one site only. People of other sites and unknown
// rows are left out and reported. preview: say what would be saved, save nothing.
const nameKey = s => String(s ?? '').toUpperCase().replace(/[^A-Z]/g, '');
async function importAttendance(month, buf, user, { siteId = null, preview = false } = {}) {
  data.checkMonth(month);
  const here = new Map(), names = new Map(), unknown = [], others = new Map(), found = [];
  if (siteId) for (const p of await data.attendanceSheet(month, siteId)) { here.set(p.code, p); const k = nameKey(p.name); names.set(k, names.has(k) ? null : p); }
  if (siteId && !here.size) throw data.fail('No one works at this site in this month. Add the staff first.');
  const wb = await load(buf), n = daysInMonth(month), errors = [], seen = new Set(), ready = [];
  const { rows: emps } = await data.pool.query('SELECT e.id, e.code, e.name, s.day_basis, s.name AS site FROM pr_employees e LEFT JOIN pr_sites s ON s.id = e.site_id');
  const by = new Map(emps.map(e => [e.code, e])), skipped = new Set(), money = {};
  for (const ws of wb.worksheets.filter(w => w.rowCount > 1 && w.name !== MORE)) {
    let sheet;
    try { sheet = readRows(ws, ATT, v => (/^\d{1,2}$/.test(String(v).trim()) && +v >= 1 && +v <= 31 ? 'd' + Number(v) : heads.idOf(v)), !!siteId); }
    catch (e) { if (siteId && e.userFacing && wb.worksheets.length > 1) continue; throw e; } // notes or a cover page
    const { rows, head } = sheet; sheet.skipped.forEach(x => skipped.add(x));
    const dayCols = Object.keys(head).filter(k => /^d\d/.test(k));
    if (!('days' in head) && !dayCols.length) throw data.fail(`Sheet "${ws.name}" needs a "Days present" column or day columns 1 to ${n}.`);
    for (const r of rows) {
      const where = `${ws.name}, row ${r._row}`; let code = String(r.code ?? '').trim().toUpperCase();
      if (siteId) {
        if (!code) { const p = names.get(nameKey(r.name)); if (p) code = p.code; else if (p === null) { errors.push(`${where}: two people here are called ${r.name}. Add their employee codes`); continue; } }
        if (!by.has(code)) { unknown.push([r.name, code].filter(Boolean).join(' · ') || where); continue; }
        if (!here.has(code)) { const s = by.get(code).site || 'no site'; others.set(s, [...(others.get(s) || []), `${by.get(code).name} · ${code}`]); continue; }
      }
      const e = by.get(code);
      if (!e) { errors.push(`${where}: employee code ${code} not found`); continue; }
      if (r._bad) { errors.push(`${where}: ${e.name}: ${r._bad.join(', ')}. Type the number in that cell`); continue; }
      if (seen.has(code)) { errors.push(`${where}: ${code} appears twice`); continue; }
      seen.add(code);
      if (!('days' in head)) {
        let days = 0, leave = Number(r.paid_leave) || 0, earned = Number(r.earned_leave) || 0; const marks = {};
        for (const k of dayCols) {
          const v = String(r[k] ?? '').trim().toUpperCase(); if (!v) continue;
          if (Number(k.slice(1)) > n) { errors.push(`${where}: day ${k.slice(1)} is not in this month`); continue; }
          marks[k.slice(1)] = v.slice(0, 4);
          if (v in CODES) days += CODES[v]; else if (v in PAID) leave += PAID[v]; else if (EARNED.includes(v)) earned++;
          else if (['WO', 'W', 'OFF'].includes(v)) leave += e.day_basis === 'calendar' ? 1 : 0; // on a 26-day basis weekly offs are already in the rate
          else if (v === '1' || v === '0.5' || v === '0') days += Number(v);
          else errors.push(`${where}: "${v}" on day ${k.slice(1)} is not a known mark`);
        }
        r.days = days; r.paid_leave = leave; r.earned_leave = earned; r.marks = marks;
      } else if (['days', 'paid_leave', 'earned_leave', 'encash_days', 'ot_days', 'ot_hours', 'other_earning', 'advance', 'other_deduction'].every(k => r[k] === undefined) && !Object.keys(r).some(heads.isHead)) continue; // left blank
      r.extra = {}; // the sheet replaces every amount
      if (siteId) {
        try {
          const c = data.cleanAttendance(r);
          if (c.days + c.paid_leave + c.earned_leave > n) throw data.fail(`more than the ${n} days in this month`);
          [['Other earning', c.other_earning], ['Advance', c.advance], ['Other deduction', c.other_deduction], ...Object.entries(c.extra).map(([k, v]) => [heads.nameOf(k), v])].forEach(([k, v]) => { if (v) money[k] = (money[k] || 0) + v; });
          found.push({ code, name: here.get(code).name, days: c.days, leave: c.paid_leave + c.earned_leave, otDays: c.ot_days, otHours: c.ot_hours, before: here.get(code).entered ? here.get(code).days : null });
        } catch (x) { if (!x.userFacing) throw x; errors.push(`${where}: ${e.name}: ${x.message}`); continue; }
      }
      ready.push({ ...r, employee_id: e.id });
    }
  }
  reportErrors(errors);
  if (!ready.length && others.size) throw data.fail(`No one in this sheet works at this site. It looks like the sheet for ${[...others].sort((a, b) => b[1].length - a[1].length)[0][0]}.`);
  if (!ready.length) throw data.fail('No attendance was found in this file.');
  if (preview) {
    const got = new Set(found.map(f => f.code));
    return { money: Object.entries(money), skipped: [...skipped], people: found, days: found.reduce((a, f) => a + f.days, 0), unknown, others: [...others].map(([site, who]) => ({ site, who })), missing: [...here.values()].filter(p => !got.has(p.code)).map(p => ({ code: p.code, name: p.name, entered: p.entered })) };
  }
  await data.saveAttendance(month, ready, user, siteId ? `${ready.length} at ${by.get(found[0].code).site}, from Excel` : `${ready.length} employees imported from Excel`);
  return { employees: ready.length };
}

// ---------- Monthly files ----------
const ecrName = s => String(s).toUpperCase().replace(/[^A-Z .]/g, ' ').replace(/\s+/g, ' ').trim();
function ecr(slips) {
  return slips.filter(s => s.pf.on && s.emp.uan).map(s => [s.emp.uan, ecrName(s.emp.name), s.gross, s.pf.wages, s.pf.epsWages, s.pf.edliWages, s.pf.ee, s.pf.eps, s.pf.erEpf, s.ncp, 0].join('#~#')).join('\r\n') + '\r\n';
}
const who = [['code', 'Code'], ['name', 'Name'], ['site', 'Site'], ['designation', 'Designation']];
const flat = s => ({ code: s.emp.code, name: s.emp.name, site: s.site.name, designation: s.designation });

function billing(slips) {
  const sites = new Map();
  for (const s of slips) {
    const b = sites.get(s.site.id) || { site: s.site.name, client: s.site.client, basis: s.site.bill_mode === 'cost' ? 'Wages + statutory cost' : 'Bill rate', employees: 0, days: 0, amount: 0, cost: 0, sp: Number(s.site.service_pct), gp: Number(s.site.gst_pct) };
    b.employees++; b.days += s.paidDays; b.amount += s.bill; b.cost += s.employerCost; sites.set(s.site.id, b);
  }
  return [...sites.values()].map(b => {
    const r = x => Number(x.toFixed(2)); b.amount = r(b.amount); b.cost = r(b.cost);
    b.service = r(b.amount * b.sp / 100); b.taxable = r(b.amount + b.service); b.gst = r(b.taxable * b.gp / 100); b.total = r(b.taxable + b.gst); b.margin = r(b.taxable - b.cost); return b;
  });
}

const EXPORTS = {
  register(wb, slips) {
    const pay = heads.used(slips.map(s => s.more)), cut = heads.used(slips.map(s => s.cuts));
    const cols = [...who, ['days', 'Paid days', 1], ...COMPONENTS.map(k => [k, LABELS[k], 1]), ...pay.map(k => [k, heads.nameOf(k), 1]), ['otDays', 'OT days', 1], ['otHours', 'OT hours', 1], ['ot', 'OT amount', 1], ['otherEarn', 'Other earning', 1], ['bonus', 'Bonus', 1], ['encash', 'Leave encashment', 1], ['gross', 'Gross', 1],
      ['wages', 'Wages for PF / ESIC', 1], ['pf', 'PF', 1], ['esi', 'ESIC', 1], ['pt', 'PT', 1], ['lwf', 'LWF', 1], ['tds', 'Income tax', 1], ['loan', 'Loan', 1], ['advance', 'Advance', 1], ['otherDed', 'Other deduction', 1], ...cut.map(k => [k, heads.nameOf(k), 1]), ['deductions', 'Total deductions', 1], ['net', 'Net pay', 1], ['sign', 'Signature']];
    addSheet(wb, 'Wage register', cols, slips.map(s => ({ ...flat(s), ...s.earn, ...s.more, ...s.cuts, days: s.paidDays, otDays: s.otDays, otHours: s.otHours, ot: s.ot, otherEarn: s.otherEarn, bonus: s.bonus, encash: s.encash, tds: s.tds, loan: s.loan, gross: s.gross, wages: s.wages, pf: s.pf.ee, esi: s.esi.ee, pt: s.pt, lwf: s.lwf.ee, advance: s.advance, otherDed: s.otherDed, deductions: s.deductions, net: s.net })), { totals: true, textKeys: ['code'] });
  },
  esic(wb, slips) {
    addSheet(wb, 'ESIC', [['ip', 'IP Number'], ['name', 'IP Name'], ['days', 'No of Days for which wages paid/payable during the month'], ['wages', 'Total Monthly Wages'], ['reason', 'Reason Code for Zero workings days'], ['last', 'Last Working Day']],
      slips.filter(s => s.esi.on && s.emp.esic_no).map(s => ({ ip: s.emp.esic_no, name: s.emp.name, days: Math.ceil(s.paidDays), wages: s.esi.wages, reason: s.paidDays ? 0 : '', last: '' })), { textKeys: ['ip'] });
    addSheet(wb, 'Working', [...who, ['wages', 'ESIC wages', 1], ['ee', 'Employee share', 1], ['er', 'Employer share', 1]], slips.filter(s => s.esi.on).map(s => ({ ...flat(s), wages: s.esi.wages, ee: s.esi.ee, er: s.esi.er })), { totals: true });
  },
  pf(wb, slips) {
    addSheet(wb, 'PF working', [['uan', 'UAN'], ...who, ['gross', 'Gross', 1], ['w', 'EPF wages', 1], ['ew', 'EPS wages', 1], ['dw', 'EDLI wages', 1], ['ee', 'Employee 12%', 1], ['eps', 'Employer pension', 1], ['er', 'Employer PF', 1], ['ncp', 'NCP days', 1]],
      slips.filter(s => s.pf.on).map(s => ({ uan: s.emp.uan || 'MISSING', ...flat(s), gross: s.gross, w: s.pf.wages, ew: s.pf.epsWages, dw: s.pf.edliWages, ee: s.pf.ee, eps: s.pf.eps, er: s.pf.erEpf, ncp: s.ncp })), { totals: true, textKeys: ['uan'] });
  },
  ptlwf(wb, slips) {
    const byRate = new Map();
    slips.forEach(s => { const k = `${s.site.state}|${s.pt}`; const r = byRate.get(k) || { state: s.site.state, rate: s.pt, n: 0, amt: 0 }; r.n++; r.amt += s.pt; byRate.set(k, r); });
    addSheet(wb, 'PT summary', [['state', 'State'], ['rate', 'PT per person'], ['n', 'Employees', 1], ['amt', 'Amount', 1]], [...byRate.values()], { totals: true });
    addSheet(wb, 'LWF', [...who, ['state', 'State'], ['ee', 'Employee', 1], ['er', 'Employer', 1]], slips.filter(s => s.lwf.ee || s.lwf.er).map(s => ({ ...flat(s), state: s.site.state, ee: s.lwf.ee, er: s.lwf.er })), { totals: true });
  },
  // Rows here come from pay.payables: only what is still due, and who is on hold.
  bank(wb, rows, month) {
    const p = sbi.split(rows), ok = [...p.sbi, ...p.other];
    addSheet(wb, 'Bank payment', [['name', 'Beneficiary name'], ['ac', 'Account number'], ['ifsc', 'IFSC'], ['amt', 'Amount'], ['note', 'Narration']], ok.map(s => ({ name: s.emp.name, ac: s.emp.bank_account, ifsc: s.emp.ifsc, amt: s.due, note: `SALARY ${month} ${s.emp.code}` })), { textKeys: ['ac'] });
    addSheet(wb, 'Not in the list', [['code', 'Code'], ['name', 'Name'], ['site', 'Site'], ['due', 'Net pay', 1], ['why', 'Why']], [...p.held.map(r => ({ ...r, why: 'On hold: ' + r.why })), ...p.left], { totals: true });
  },
  // One workbook in place of the many summary reports.
  summary(wb, rows) {
    const r = Number, cols = [['people', 'People', 1], ['days', 'Paid days', 1], ['ot', 'Overtime', 1], ['gross', 'Gross salary', 1], ['pf', 'PF cut', 1], ['esi', 'ESIC cut', 1], ['pt', 'PT', 1], ['lwf', 'LWF cut', 1], ['tds', 'Income tax', 1], ['other', 'Loan, advance, other', 1], ['net', 'Net salary', 1], ['paid', 'Paid', 1], ['held', 'On hold', 1], ['due', 'Still to pay', 1], ['cost', 'Total cost with PF and ESIC', 1], ['bill', 'Bill before service charge and GST', 1]];
    const one = s => ({ people: 1, days: s.paidDays, ot: s.ot, gross: s.gross, pf: s.pf.ee, esi: s.esi.ee, pt: s.pt, lwf: s.lwf.ee, tds: s.tds || 0, other: (s.loan || 0) + s.advance + s.otherDed + heads.sum(s.cuts), net: s.net, paid: s.paid, held: s.hold ? s.due : 0, due: s.hold ? 0 : s.due, cost: s.employerCost, bill: s.bill });
    const by = (title, heads, key) => { const m = new Map(); rows.forEach(s => { const k = key(s), id = k.join('|'), t = m.get(id) || Object.fromEntries(heads.map((h, i) => [h[0], k[i]])), v = one(s); Object.keys(v).forEach(x => { t[x] = r(((t[x] || 0) + v[x]).toFixed(2)); }); m.set(id, t); });
      addSheet(wb, title, [...heads, ...cols], [...m.values()].sort((a, b) => String(a[heads[0][0]]).localeCompare(String(b[heads[0][0]]))), { totals: true }); };
    const client = s => s.site.client || s.site.name;
    by('By client', [['client', 'Client']], s => [client(s)]);
    by('By site', [['client', 'Client'], ['site', 'Site']], s => [client(s), s.site.name]);
    by('By state', [['state', 'State']], s => [s.site.state || 'No state']);
    by('By designation', [['designation', 'Designation']], s => [s.designation]);
    addSheet(wb, 'Everyone', [...who, ['net', 'Net salary', 1], ['paid', 'Paid', 1], ['due', 'Not paid', 1], ['status', 'Status'], ['why', 'Reason for hold'], ['via', 'File number'], ['on', 'Date paid']], rows.map(s => ({ ...flat(s), net: s.net, paid: s.paid, due: s.due, status: sbi.status(s), why: s.hold && s.due ? s.hold : '', via: s.via, on: s.paid_on ? s.paid_on.split('-').reverse().join('/') : '' })), { totals: true });
  },
  billing(wb, slips) {
    addSheet(wb, 'Client billing', [['client', 'Client'], ['site', 'Site'], ['basis', 'Billed on'], ['employees', 'Employees', 1], ['days', 'Paid days', 1], ['amount', 'Amount', 1], ['sp', 'Service %'], ['service', 'Service charge', 1], ['taxable', 'Taxable value', 1], ['gp', 'GST %'], ['gst', 'GST', 1], ['total', 'Bill total', 1], ['cost', 'Our salary cost', 1], ['margin', 'Margin before other costs', 1]], billing(slips), { totals: true });
    addSheet(wb, 'Detail', [...who, ['days', 'Paid days', 1], ['ot', 'OT hours', 1], ['rate', 'Bill rate'], ['type', 'Rate type'], ['bill', 'Amount', 1]], slips.map(s => ({ ...flat(s), days: s.paidDays, ot: s.otHours, rate: s.billRate && s.billRate.rate, type: s.billRate && s.billRate.type, bill: s.bill })), { totals: true });
  },
};
function exportFile(kind, slips, month) { const wb = new ExcelJS.Workbook(); EXPORTS[kind](wb, slips, month); return buffer(wb); }

function totals(slips, settings) {
  const t = { employees: slips.length, gross: 0, net: 0, pfEe: 0, eps: 0, erEpf: 0, edli: 0, pfAdmin: 0, esiEe: 0, esiEr: 0, pt: 0, lwfEe: 0, lwfEr: 0, tds: 0, bank: 0 };
  slips.forEach(s => { t.gross += s.gross; t.tds += s.tds || 0; t.net += s.net; t.pfEe += s.pf.ee; t.eps += s.pf.eps; t.erEpf += s.pf.erEpf; t.edli += s.pf.edli; t.pfAdmin += s.pf.admin; t.esiEe += s.esi.ee; t.esiEr += s.esi.er; t.pt += s.pt; t.lwfEe += s.lwf.ee; t.lwfEr += s.lwf.er; if (s.net > 0 && s.emp.bank_account && s.emp.ifsc) t.bank += s.net; });
  t.edli = rupee(t.edli); t.pfAdmin = t.pfEe ? Math.max(rupee(t.pfAdmin), settings.pf.adminMin) : 0;
  t.pfTotal = t.pfEe + t.eps + t.erEpf + t.edli + t.pfAdmin; t.esiTotal = t.esiEe + t.esiEr; t.lwfTotal = t.lwfEe + t.lwfEr;
  return t;
}
module.exports = { SETUP, ExcelJS, addSheet, buffer, setupTemplate, attendanceTemplate, attendanceZip, siteFile, importSetup, importAttendance, ecr, exportFile, EXPORTS, billing, totals };
