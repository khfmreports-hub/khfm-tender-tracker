// KHFM Payroll, served at /payroll.
// Roles: admin (everything, incl. rules, lock/unlock), payroll (run payroll),
// attendance (a site login: enters days and new joiners for its own sites only;
// never sees salaries or anyone's bank details).
const express = require('express');
const multer = require('multer');
const path = require('path');
const { appGuard } = require('../auth');
const data = require('../payroll/data');
const heads = require('../payroll/heads');
const excel = require('../payroll/excel');
const { payslipPage } = require('../payroll/payslip');
const annual = require('../payroll/annual');
const onboard = require('../payroll/onboard');
const extras = require('../payroll/extras');
const register = require('../payroll/register');
const pay = require('../payroll/pay');
const reportSites = require('../payroll/report-sites');
const { pool } = data;

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } }).single('file');
const photos = multer({ storage: multer.memoryStorage(), limits: { fileSize: 3 * 1024 * 1024, files: 4, fieldSize: 100000 } }).fields(onboard.KINDS.map(name => ({ name, maxCount: 1 })));
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function createPayrollApp() {
  const router = express.Router();
  const need = (...roles) => (req, res, next) => (roles.includes(req.appRole) ? next() : res.status(403).json({ error: 'Your login does not allow this.' }));
  const office = need('admin', 'payroll'), admin = need('admin');
  const h = fn => async (req, res) => {
    try { const r = await fn(req, res); if (!res.headersSent) res.json(r === undefined ? { ok: true } : r); }
    catch (e) {
      if (res.headersSent) return;
      if (e.userFacing) return res.status(400).json({ error: e.message, details: e.details });
      if (e.code === '23503') return res.status(400).json({ error: 'This is in use, so it cannot be removed.' });
      console.error('Payroll:', e); res.status(500).json({ error: 'Something went wrong. Try again.' });
    }
  };
  const user = req => req.user.username;
  const id = req => Number(req.params.id) || 0;
  const siteId = req => Number(req.query.site) || null;
  const file = (req, res, next) => upload(req, res, e => (e ? res.status(400).json({ error: e.code === 'LIMIT_FILE_SIZE' ? 'The file is larger than 10 MB.' : 'Upload failed.' }) : req.file ? next() : res.status(400).json({ error: 'Choose a file.' })));
  const send = (res, name, type, buf) => { res.setHeader('Content-Type', type); res.setHeader('Content-Disposition', `attachment; filename="${name}"`); res.send(buf); };

  const base = req => `${req.protocol}://${req.get('host')}`;

  // ---------- Workers' own page: a private link plus date of birth, no login ----------
  router.use('/my', (req, res, next) => { res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff' }); next(); });
  router.get('/my/:token', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'payroll', 'my.html'), { cacheControl: false }));
  router.post('/my/:token', express.json({ limit: '2kb' }), h(req => extras.workerView(req.params.token, (req.body || {}).dob, req.ip)));

  router.use(appGuard('payroll'));
  router.use((req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  router.use(express.json({ limit: '5mb' }));

  router.get('/api/me', h(req => ({ role: req.appRole, name: req.user.name || req.user.username })));
  // null = every site; site logins get only the sites given to them.
  const mySites = async req => (req.appRole === 'attendance' ? (await pool.query('SELECT site_id FROM pr_user_sites WHERE user_id = $1', [req.user.id])).rows.map(r => r.site_id) : null);
  router.get('/api/site-names', h(async req => (await pool.query(`SELECT id, code, name, ARRAY(SELECT designation FROM pr_rates r WHERE r.site_id = s.id ORDER BY 1) AS designations
    FROM pr_sites s WHERE active AND ($1::int[] IS NULL OR id = ANY($1)) ORDER BY name`, [await mySites(req)])).rows));

  // ---------- Attendance (all roles) ----------
  router.get('/api/attendance/:month', h(async req => {
    const rows = await data.attendanceSheet(req.params.month, siteId(req), await mySites(req)), run = await data.getRun(req.params.month);
    if (req.appRole === 'attendance') rows.forEach(r => { delete r.encash_days; delete r.other_earning; delete r.advance; delete r.other_deduction; delete r.extra; });
    return { locked: !!run && run.status === 'locked', rows };
  }));
  router.get('/api/heads', office, h(async () => heads.ALL.map(x => ({ id: x.id, name: x.name, cut: !!x.cut, counts: x.counts }))));
  // How far each site has come this month.
  router.get('/api/attendance/:month/sites', h(async req => {
    const by = new Map(), run = await data.getRun(data.checkMonth(req.params.month));
    for (const r of await data.attendanceSheet(req.params.month, null, await mySites(req))) {
      const s = by.get(r.site_code) || { code: r.site_code, name: r.site_name, people: 0, entered: 0, days: 0 }; by.set(r.site_code, s);
      s.people++; if (r.entered) { s.entered++; s.days += r.days || 0; }
    }
    const { rows } = await pool.query('SELECT id, code, client FROM pr_sites'), info = new Map(rows.map(r => [r.code, r]));
    return { locked: !!run && run.status === 'locked', sites: [...by.values()].map(s => ({ ...s, id: info.get(s.code).id, client: info.get(s.code).client })) };
  }));
  router.put('/api/attendance/:month', h(async req => {
    const rows = (req.body || {}).rows;
    if (!Array.isArray(rows) || !rows.length) throw data.fail('Nothing to save.');
    if (req.appRole === 'attendance') { // keep money columns as the office left them
      const { rows: old } = await pool.query('SELECT * FROM pr_attendance WHERE month = $1 AND employee_id = ANY($2)', [data.checkMonth(req.params.month), rows.map(r => Number(r.employee_id) || 0)]);
      const by = new Map(old.map(o => [o.employee_id, o]));
      rows.forEach(r => ['encash_days', 'other_earning', 'advance', 'other_deduction'].forEach(k => { r[k] = (by.get(Number(r.employee_id)) || {})[k] || 0; }));
      rows.forEach(r => { delete r.extra; Object.keys(r).filter(heads.isHead).forEach(k => { delete r[k]; }); });
    }
    rows.forEach(r => { delete r.marks; });
    await data.saveAttendance(req.params.month, rows, user(req), null, await mySites(req));
  }));
  router.get('/api/attendance/:month/template', office, h(async (req, res) => {
    const s = siteId(req) && (await pool.query('SELECT name FROM pr_sites WHERE id = $1', [siteId(req)])).rows[0];
    const m = data.checkMonth(req.params.month);
    send(res, (s ? excel.siteFile(m, s.name) : 'Attendance_' + m) + '.xlsx', XLSX, await excel.attendanceTemplate(req.params.month, siteId(req)));
  }));
  router.get('/api/attendance/:month/all-sheets', office, h(async (req, res) => send(res, `Attendance_${data.checkMonth(req.params.month)}_all_sites.zip`, 'application/zip', await excel.attendanceZip(req.params.month))));
  router.post('/api/attendance/:month/import', office, file, h(req => excel.importAttendance(req.params.month, req.file.buffer, user(req), { siteId: siteId(req), preview: req.query.preview === '1' })));

  router.get('/api/daily/:date', h(async req => extras.dailySheet(req.params.date, siteId(req), await mySites(req))));
  router.put('/api/daily/:date', h(async req => extras.saveDaily(req.params.date, (req.body || {}).marks, user(req), await mySites(req))));

  // ---------- New joiners ----------
  const pics = (req, res, next) => photos(req, res, e => (e ? res.status(400).json({ error: e.code === 'LIMIT_FILE_SIZE' ? 'A photo is larger than 3 MB.' : 'Upload failed.' }) : next()));
  const sendJoiner = h(async req => {
    let raw; try { raw = JSON.parse((req.body || {}).data); } catch (e) { throw data.fail('The form could not be read.'); }
    const files = {}; Object.entries(req.files || {}).forEach(([k, v]) => { files[k] = v[0].buffer; });
    return onboard.submit({ id: id(req), siteId: raw.site_id, raw, files, user: req.user, sites: await mySites(req) });
  });
  router.get('/api/joiners', h(req => onboard.list(req.user, req.appRole !== 'attendance')));
  router.post('/api/joiners', pics, sendJoiner);
  router.put('/api/joiners/:id', pics, sendJoiner);

  // ---------- Masters ----------
  router.use('/api', office);
  router.get('/api/sites', h(async () => (await pool.query(`SELECT s.*, (SELECT COUNT(*)::int FROM pr_employees e WHERE e.site_id = s.id AND e.dol IS NULL) AS staff FROM pr_sites s ORDER BY active DESC, name`)).rows));
  router.get('/api/joiners/:id', h(req => onboard.get(id(req))));
  router.post('/api/joiners/:id/approve', h(req => onboard.approve(id(req), req.body || {}, user(req))));
  router.post('/api/joiners/:id/return', h(req => onboard.sendBack(id(req), (req.body || {}).note, !!(req.body || {}).reject, user(req))));
  router.get('/api/files/:id', h(async (req, res) => {
    const { rows: [f] } = await pool.query('SELECT mime, data FROM pr_files WHERE id = $1', [id(req)]);
    if (!f) return res.status(404).json({ error: 'Not found.' });
    res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Content-Type', f.mime); res.send(f.data);
  }));

  router.get('/api/today', h(() => extras.todayBoard()));
  router.get('/api/loans', h(req => extras.loanList(Number(req.query.employee) || null)));
  router.post('/api/loans', h(req => extras.addLoan(req.body || {}, user(req))));
  router.put('/api/loans/:id', h(req => extras.setLoan(id(req), (req.body || {}).status, user(req))));
  router.get('/api/dues', h(() => extras.dues()));
  router.post('/api/dues/:month/:kind', h(req => extras.markDue(req.params.month, req.params.kind, user(req))));
  router.post('/api/employees/:id/link', h(req => extras.workerLink(id(req), base(req), !!(req.body || {}).reset, user(req))));

  // ---------- Yearly work and registers ----------
  const yr = req => Number(req.params.year), qtr = req => ([1, 2, 3, 4].includes(Number(req.query.quarter)) ? Number(req.query.quarter) : null);
  const list = { bonus: req => annual.bonus(yr(req), siteId(req)), leave: req => annual.leave(yr(req), siteId(req)), gratuity: req => annual.gratuities(siteId(req)), tds: req => annual.tds(yr(req), qtr(req), siteId(req)) };
  router.get('/api/year/:kind(bonus|leave|gratuity|tds)/:year', h(async req => {
    const rows = await list[req.params.kind](req), sum = {};
    rows.forEach(r => { Object.entries(r).forEach(([k, v]) => { if (typeof v === 'number') sum[k] = (sum[k] || 0) + v; }); delete r.bank_account; delete r.ifsc; });
    return { total: rows.length, sum, dueCount: rows.filter(r => r.due > 0 && !r.hold).length, dueSum: rows.reduce((a, r) => a + (r.due > 0 && !r.hold ? r.due : 0), 0), rows: rows.sort((a, b) => (b.due > 0) - (a.due > 0)).slice(0, 300) };
  }));
  router.get('/api/year/:kind(bonus|leave|gratuity|tds)/:year/file', h(async (req, res) => {
    await data.audit(user(req), `Downloaded ${req.params.kind} ${yr(req)}`);
    const q = qtr(req), nm = { bonus: 'Bonus_register', leave: 'Leave_register', gratuity: 'Gratuity', tds: q ? `Form_138_working_Q${q}` : 'Form_130_working' }[req.params.kind];
    send(res, `${nm}_${yr(req)}.xlsx`, XLSX, await annual.yearFile(req.params.kind, yr(req), { site: siteId(req), quarter: q }));
  }));
  router.post('/api/payments', admin, h(req => annual.pay(req.body || {}, user(req))));
  router.post('/api/payments/undo', admin, h(req => annual.undoPay(req.body || {}, user(req))));
  router.get('/api/forms/i', h(async (req, res) => { await data.audit(user(req), 'Downloaded Form I'); send(res, 'Form_I_Employee_register.xlsx', XLSX, await annual.formI(siteId(req))); }));
  router.get('/api/forms/:kind(iv|ix)/:month', h(async (req, res) => {
    const m = data.checkMonth(req.params.month), k = req.params.kind; await data.audit(user(req), `Downloaded Form ${k.toUpperCase()} for ${m}`);
    send(res, `Form_${k.toUpperCase()}_${m}.xlsx`, XLSX, await annual.monthForm(k, m, siteId(req)));
  }));
  router.put('/api/run/:month/paid-on', h(async req => {
    const d = data.date((req.body || {}).date, 'Payment date'), { rowCount } = await pool.query("UPDATE pr_runs SET paid_on = $2 WHERE month = $1 AND status = 'locked'", [data.checkMonth(req.params.month), d]);
    if (!rowCount) throw data.fail('Close the month first.');
    await data.audit(user(req), `Salary payment date for ${req.params.month}: ${d || 'removed'}`);
  }));

  // ---------- Site logins ----------
  router.get('/api/site-logins', admin, h(async () => (await pool.query(`SELECT u.id, u.username, u.name, ARRAY(SELECT site_id FROM pr_user_sites x WHERE x.user_id = u.id) AS sites FROM hub_users u WHERE payroll_role = 'attendance' ORDER BY 2`)).rows));
  router.put('/api/site-logins/:id', admin, h(req => data.tx(async c => {
    const ids = [...new Set(((req.body || {}).sites || []).map(Number).filter(Boolean))];
    await c.query('DELETE FROM pr_user_sites WHERE user_id = $1', [id(req)]);
    await c.query('INSERT INTO pr_user_sites (user_id, site_id) SELECT $1, unnest($2::int[])', [id(req), ids]);
    await data.audit(user(req), `Site login ${id(req)}: ${ids.length} site(s)`, c);
  })));

  router.get('/api/rates', h(async () => (await pool.query('SELECT r.*, s.name AS site_name FROM pr_rates r JOIN pr_sites s ON s.id = r.site_id ORDER BY s.name, r.designation')).rows));
  router.get('/api/employees', h(async req => {
    const q = `%${String(req.query.q || '').trim().replace(/[\\%_]/g, '\\$&')}%`, off = Math.max(0, Number(req.query.offset) || 0);
    const where = `($1 = '%%' OR e.name ILIKE $1 OR e.code ILIKE $1 OR e.uan ILIKE $1) AND ($2::int IS NULL OR e.site_id = $2) AND ($3 OR e.dol IS NULL)`, args = [q, siteId(req), req.query.left === '1'];
    const { rows } = await pool.query(`SELECT e.*, NULL AS token, s.name AS site_name, (SELECT jsonb_agg(jsonb_build_object('id', f.id, 'kind', f.kind)) FROM pr_files f WHERE f.employee_id = e.id) AS files, COUNT(*) OVER()::int AS total FROM pr_employees e LEFT JOIN pr_sites s ON s.id = e.site_id WHERE ${where} ORDER BY e.name, e.code LIMIT 50 OFFSET $4`, [...args, off]);
    return { total: rows[0] ? rows[0].total : 0, rows };
  }));
  const master = (name, label, save) => {
    router.post('/api/' + name, h(async req => { const r = await save(req.body || {}); await data.markStale(pool); await data.audit(user(req), `Added ${label} ${r.name || r.designation}`); return r; }));
    router.put(`/api/${name}/:id`, h(async req => { const r = await save(req.body || {}, id(req)); await data.markStale(pool); await data.audit(user(req), `Changed ${label} ${r.name || r.designation}`); return r; }));
  };
  master('sites', 'site', data.saveSite); master('rates', 'wage rate', data.saveRate); master('employees', 'employee', data.saveEmployee);
  router.get('/api/staff-check', h(async (req, res) => { await data.audit(user(req), 'Downloaded the staff check'); send(res, 'Staff_check.xlsx', XLSX, await annual.staffCheck(siteId(req))); }));
  router.get('/api/report-sites', h(() => reportSites.list()));
  router.post('/api/report-sites', h(async req => { const r = await reportSites.bring((req.body || {}).sites, user(req)); await data.markStale(pool); return r; }));
  router.get('/api/setup-template', h(async (req, res) => send(res, 'Payroll_setup.xlsx', XLSX, await excel.setupTemplate())));
  router.post('/api/setup-import', file, h(req => excel.importSetup(req.file.buffer, user(req))));

  // ---------- Monthly run ----------
  router.get('/api/run/:month', h(async req => {
    const m = data.checkMonth(req.params.month), run = await data.getRun(m);
    const { rows: [n] } = await pool.query(`SELECT (SELECT COUNT(*)::int FROM pr_attendance WHERE month = $1) AS entered,
      (SELECT COUNT(*)::int FROM pr_employees e WHERE e.site_id IS NOT NULL AND (dol IS NULL OR dol >= $1 || '-01') AND (doj IS NULL OR doj <= $1 || '-31')
        AND NOT EXISTS (SELECT 1 FROM pr_attendance a WHERE a.month = $1 AND a.employee_id = e.id)) AS missing`, [m]);
    if (!run) return { ...n, run: null };
    const slips = await data.getSlips(m), issues = new Map();
    slips.forEach(s => [['errors', true], ['warnings', false]].forEach(([k, bad]) => s[k].forEach(t => {
      const key = t.replace(/ \(\d[\d.]*\)/, '').replace(/ {2,}/g, ' '), i = issues.get(key) || { text: key, bad, count: 0, who: [] };
      i.count++; if (i.who.length < 8) i.who.push(`${s.emp.name} (${s.emp.code})`); issues.set(key, i);
    })));
    return { ...n, run: { status: run.status, stale: run.stale, calculatedAt: run.calculated_at, calculatedBy: run.calculated_by, paidOn: run.paid_on, lockedAt: run.locked_at, lockedBy: run.locked_by },
      totals: excel.totals(slips, run.settings), issues: [...issues.values()].sort((a, b) => b.bad - a.bad || b.count - a.count), billing: excel.billing(slips) };
  }));
  router.get('/api/run/:month/compare', h(req => extras.compare(req.params.month)));
  router.post('/api/run/:month/calculate', h(req => data.calculate(req.params.month, user(req))));
  router.post('/api/run/:month/lock', admin, h(req => data.setLock(req.params.month, true, user(req))));
  router.post('/api/run/:month/unlock', admin, h(req => data.setLock(req.params.month, false, user(req))));
  router.get('/api/run/:month/slips', h(async req => (await data.getSlips(req.params.month, siteId(req))).map(s => ({ employee_id: s.employee_id, code: s.emp.code, name: s.emp.name, site: s.site.name, designation: s.designation, days: s.paidDays, gross: s.gross, pf: s.pf.ee, esi: s.esi.ee, pt: s.pt, deductions: s.deductions, net: s.net }))));

  router.get('/api/export/:month/:kind', h(async (req, res) => {
    const { kind } = req.params, m = data.checkMonth(req.params.month), run = await data.getRun(m);
    if (kind === 'formxvii') { if (!run) throw data.fail('Calculate the month first.'); await data.audit(user(req), `Downloaded wage register for ${m}`); return send(res, `Wage_register_Form_XVII_${m}${run.status === 'locked' ? '' : '_DRAFT'}.xlsx`, XLSX, await register.registerExcel(await data.getSlips(m, siteId(req)), run, m)); }
    if (kind !== 'ecr' && !Object.prototype.hasOwnProperty.call(excel.EXPORTS, kind)) return res.status(404).json({ error: 'Not found.' });
    if (!run) throw data.fail('Calculate the month first.');
    if (run.status !== 'locked' && ['ecr', 'esic', 'bank'].includes(kind)) throw data.fail('Close the month before downloading files for EPFO, ESIC or the bank.');
    // Statutory and bank files always cover everyone; only the others can be per site.
    const site = ['ecr', 'esic', 'bank'].includes(kind) ? null : siteId(req), slips = ['bank', 'summary'].includes(kind) ? await pay.payables(m, site) : await data.getSlips(m, site);
    await data.audit(user(req), `Downloaded ${kind} for ${m}`);
    const draft = run.status === 'locked' ? '' : '_DRAFT';
    if (kind === 'ecr') return send(res, `PF_ECR_${m}.txt`, 'text/plain; charset=us-ascii', excel.ecr(slips));
    const names = { register: 'Wage_register', esic: 'ESIC', pf: 'PF_working', ptlwf: 'PT_LWF', bank: 'Bank_payment', billing: 'Client_billing', summary: 'Summary' };
    send(res, `${names[kind]}_${m}${draft}.xlsx`, XLSX, await excel.exportFile(kind, slips, m));
  }));
  // ---------- SBI payment file ----------
  router.get('/api/bank/:month', h(req => pay.view(data.checkMonth(req.params.month), siteId(req))));
  router.put('/api/bank', admin, h(async req => {
    const s = data.cleanSettings({ ...await data.getSettings(), bank: req.body || {} });
    if (!s.bank.debitAccount || !s.bank.debitBranch) throw data.fail('Enter the account number and branch code.');
    await require('../store').setDoc('payroll_settings', s); await data.audit(user(req), `Changed the account salaries are paid from (ending ${s.bank.debitAccount.slice(-4)})`);
  }));
  const notepad = (res, f) => send(res, f.name, 'text/plain; charset=us-ascii', f.text), body = req => req.body || {};
  router.get('/api/bank/:month/:kind(sbi|other)', h(async (req, res) => notepad(res, await pay.makeFile(data.checkMonth(req.params.month), req.params.kind, { date: req.query.date, no: req.query.no, site: siteId(req) }, user(req)))));
  router.get('/api/bank-file/:id', h(async (req, res) => notepad(res, await pay.again(id(req), user(req)))));
  router.post('/api/bank-file/:id/cancel', admin, h(req => pay.cancel(id(req), user(req))));
  router.get('/api/pay/:month', h(req => pay.people(req.params.month, req.query.q)));
  router.post('/api/pay/:month/:id/hand', h(req => pay.byHand(data.checkMonth(req.params.month), id(req), body(req).date, user(req))));
  router.post('/api/pay/:month/:id/not-paid', h(req => pay.notPaid(data.checkMonth(req.params.month), id(req), user(req))));
  router.post('/api/employees/:id/hold', h(req => pay.hold(id(req), String(body(req).reason || ''), user(req))));
  router.post('/api/employees/:id/release', h(req => pay.hold(id(req), null, user(req))));
  router.get('/payslips/:month', office, h(async (req, res) => {
    const m = data.checkMonth(req.params.month), run = await data.getRun(m), emp = Number(req.query.employee) || null, site = siteId(req);
    if (!run) throw data.fail('Calculate the month first.');
    res.type('html').send(payslipPage(await data.getSlips(m, site, emp), run, m));
  }));

  router.get('/register/:month', office, h(async (req, res) => {
    const m = data.checkMonth(req.params.month), run = await data.getRun(m); if (!run) throw data.fail('Calculate the month first.');
    res.type('html').send(register.registerPage(await data.getSlips(m, siteId(req)), run, m));
  }));
  router.get('/cards', office, h(async (req, res) => { res.type('html').send(await extras.cards(siteId(req), base(req))); }));
  router.get('/papers', office, h(async (req, res) => { res.type('html').send(await annual.papers(String(req.query.kind), siteId(req), Number(req.query.employee) || null)); }));
  router.get('/letter/:id', office, h(async (req, res) => { res.type('html').send(await annual.letter(id(req))); }));
  router.get('/settlement/:id', office, h(async (req, res) => { res.type('html').send(await annual.settlement(id(req))); }));

  // ---------- Rules and history ----------
  router.get('/api/settings', h(() => data.getSettings()));
  router.put('/api/settings', admin, h(async req => { await require('../store').setDoc('payroll_settings', data.cleanSettings(req.body || {})); await data.markStale(pool); await data.audit(user(req), 'Changed payroll rules'); }));
  router.get('/api/history', admin, h(async () => (await pool.query('SELECT at, username, action FROM pr_audit ORDER BY id DESC LIMIT 200')).rows));

  router.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
  router.get('/', (req, res) => {
    if (!req.originalUrl.split('?')[0].endsWith('/')) return res.redirect('/payroll/');
    res.sendFile(path.join(__dirname, '..', 'public', 'payroll', 'index.html'));
  });
  router.get('*', (req, res) => res.redirect('/payroll/'));
  return { router, init: async () => { await data.init(); await data.addStates(); await data.addHeads(); await pay.init(); }, audit: data.audit };
}
module.exports = { createPayrollApp };
