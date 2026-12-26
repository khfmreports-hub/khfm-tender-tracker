// KHFM Payroll, served at /payroll. Wage sheets come in and go out in the
// Maxus layout; the pay rules are in payroll/calc.js.
// Roles: admin (everything) and entry (cannot lock, unlock or remove).
const express = require('express');
const path = require('path');
const multer = require('multer');
const pdb = require('../payroll/db');
const { calculate, ceilingFor, num } = require('../payroll/calc');
const { readWageSheet, toSites, writeWageSheet, problem } = require('../payroll/sheet');
const { NAMES, EARNINGS, DEDUCTIONS, PROVISIONS } = require('../payroll/columns');
const { appGuard } = require('../auth');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024, files: 1 } });
const PRIVATE = ['BANK ACCOUNT NO AS PER EMPLOYEE', 'BANK ACCOUNT NO AS PER PAYMENT', 'AADHAR CARD', 'UAN NO', 'PF NO', 'ESIC NO', 'DOB'];
const TYPED = [...EARNINGS, ...DEDUCTIONS.filter(c => c !== 'PF' && c !== 'ESIC'), 'LWF COMPANY', ...PROVISIONS];
const PF_PARTS = ['BASIC', 'VDA', 'LEAVE WITH WAGES', 'FAIR WAGES'];
const okMonth = m => /^20\d\d-(0[1-9]|1[0-2])$/.test(String(m));
const who = req => req.user.name || req.user.username;

// What the screen gets: worked-out figures, with private numbers cut short.
function forScreen(p, settings, month) {
  const r = calculate(p, settings, month);
  for (const k of PRIVATE) if (r[k]) r[k] = '••••' + String(r[k]).slice(-4);
  return { id: p.id, name: p.info.FULLNAME, code: p.info.EMPCODE, job: p.info.DESIGNATIONNAME, days1: p.days1, days2: p.days2,
    rates: p.rates, basis: p.basis, typed: p.typed, esi: p.esi, maxus: p.maxus || null, sheet: r };
}
function cleanNumbers(obj, allowed, max) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (!allowed.includes(k)) continue;
    const n = Number(v);
    if (!Number.isFinite(n) || Math.abs(n) > max) throw problem(`Check the amount for ${k}.`);
    if (n) out[k] = n;
  }
  return out;
}

function createPayrollApp() {
  const router = express.Router();
  router.use(appGuard('payroll'));
  router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.use(express.json({ limit: '200kb' }));

  const run = fn => async (req, res) => {
    try { await fn(req, res); } catch (e) {
      if (e.userFacing) return res.status(400).json({ error: e.message });
      console.error('Payroll:', e.message); // never log staff data
      res.status(500).json({ error: 'Something went wrong. Try again.' });
    }
  };
  const adminOnly = (req, res, next) => (req.appRole === 'admin' ? next() : res.status(403).json({ error: 'Only someone with full payroll access can do this.' }));
  router.param('month', (req, res, next, m) => (okMonth(m) ? next() : res.status(400).json({ error: 'Choose a month.' })));
  router.param('site', (req, res, next, s) => (/^\d{1,9}$/.test(s) ? next() : res.status(400).json({ error: 'Choose a site.' })));

  async function open(c, site, month) { // locks the month's row while a change is saved
    const { rows: [m] } = await c.query('SELECT locked, settings FROM payroll_months WHERE site_id = $1 AND month = $2 FOR UPDATE', [site, month]);
    if (!m) throw problem('That month has not been started for this site.');
    if (m.locked) throw problem('This month is locked. Unlock it to make changes.');
    return m;
  }

  router.get('/api/sites', run(async (req, res) => res.json({ role: req.appRole, name: who(req), sites: await pdb.listSites() })));

  router.get('/api/sites/:site/:month', run(async (req, res) => {
    const m = await pdb.getMonth(req.params.site, req.params.month);
    if (!m) return res.status(404).json({ error: 'That month has not been started for this site.' });
    res.json({ site: { id: m.site_id, code: m.code, name: m.name }, month: m.month, locked: m.locked, settings: m.settings, warnings: m.warnings,
      ceiling: ceilingFor(m.month), columns: NAMES, people: m.people.map(p => forScreen(p, m.settings, m.month)), log: await pdb.getLog(m.site_id, m.month) });
  }));

  // Bring in a Maxus wage sheet. Refuses to overwrite a month unless told to.
  router.post('/api/import', upload.single('file'), run(async (req, res) => {
    if (!req.file) throw problem('Choose a wage sheet (.xlsx, up to 15 MB).');
    const read = await readWageSheet(req.file.buffer), sites = toSites(read);
    const done = await pdb.tx(async c => {
      const out = [];
      for (const s of sites) {
        const { rows: [site] } = await c.query(`INSERT INTO payroll_sites (code, name, client, branch) VALUES ($1,$2,$3,$4)
          ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, client = EXCLUDED.client, branch = EXCLUDED.branch RETURNING id`, [s.code, s.name, s.client, s.branch]);
        const { rows: [old] } = await c.query('SELECT locked FROM payroll_months WHERE site_id = $1 AND month = $2 FOR UPDATE', [site.id, read.month]);
        if (old && old.locked) throw problem(`${s.name} is locked for this month.`);
        if (old && req.body.replace !== 'yes') throw Object.assign(problem(`${s.name} already has this month.`), { exists: true });
        await c.query('DELETE FROM payroll_months WHERE site_id = $1 AND month = $2', [site.id, read.month]);
        await c.query('INSERT INTO payroll_months (site_id, month, settings, warnings) VALUES ($1,$2,$3,$4)',
          [site.id, read.month, JSON.stringify(s.settings), JSON.stringify([...read.warnings, ...s.warnings])]);
        await pdb.insertPeople(c, site.id, read.month, s.people);
        await pdb.log(c, site.id, read.month, who(req), `Brought in a Maxus sheet with ${s.people.length} staff${old ? ', replacing what was here' : ''}`);
        out.push({ id: site.id, name: s.name, staff: s.people.length });
      }
      return out;
    }).catch(e => { if (e.exists) { res.status(409).json({ error: e.message, exists: true }); return null; } throw e; });
    if (done) res.json({ month: read.month, sites: done });
  }));
  router.use((err, req, res, next) => (err instanceof multer.MulterError ? res.status(400).json({ error: 'The file is too big. The limit is 15 MB.' }) : next(err)));

  // Start a month from the latest earlier one: same staff and rates, no days yet.
  router.post('/api/sites/:site/:month/start', run(async (req, res) => {
    const { site, month } = req.params;
    await pdb.tx(async c => {
      const { rows: [prev] } = await c.query('SELECT month FROM payroll_months WHERE site_id = $1 AND month < $2 ORDER BY month DESC LIMIT 1', [site, month]);
      if (!prev) throw problem('There is no earlier month to copy staff from. Bring in a Maxus sheet first.');
      const old = await pdb.getMonth(site, prev.month, c);
      const ins = await c.query('INSERT INTO payroll_months (site_id, month, settings) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [site, month, JSON.stringify(old.settings)]);
      if (!ins.rowCount) throw problem('That month has already been started.');
      const people = old.people.map(({ id, maxus, ...p }) => ({ ...p, days1: 0, days2: 0, typed: p.typed.PT ? { PT: p.typed.PT } : {},
        info: { ...p.info, MONTHATTENDANCEID: null, WEEKLYOFF: 0, PAIDHOLIDAY: 0, OTDAYS: 0, OTHOURS: 0, SPLOTDAYS: 0, SPLOTHOURS: 0, PL_AVAILED: 0, CL_AVAILED: 0, SL_AVAILED: 0, REMARK: '' } }));
      await pdb.insertPeople(c, site, month, people);
      await pdb.log(c, site, month, who(req), `Started the month from ${prev.month}`);
    });
    res.status(201).json({ ok: true });
  }));

  router.put('/api/sites/:site/:month/people/:id(\\d+)', run(async (req, res) => {
    const { site, month, id } = req.params, b = req.body || {}, cap = ceilingFor(month);
    const lastDay = new Date(Number(month.slice(0, 4)), Number(month.slice(5)), 0).getDate();
    const days = (v, max) => { const n = num(v); if (n < 0 || n > max || (n * 2) % 1) throw problem(`Days must be between 0 and ${max}, in whole or half days.`); return n; };
    const out = await pdb.tx(async c => {
      const m = await open(c, site, month);
      const { rows: [r] } = await c.query('SELECT data FROM payroll_rows WHERE id = $1 AND site_id = $2 AND month = $3', [id, site, month]);
      if (!r) throw problem('That person is not in this month.');
      const p = r.data, was = `${p.days1 + (p.days2 || 0)} days`;
      p.days1 = days(b.days1, cap.split ? cap.day - 1 : lastDay);
      p.days2 = cap.split ? days(b.days2, lastDay - cap.day + 1) : 0;
      if (b.weeklyoff !== undefined) p.info.WEEKLYOFF = days(b.weeklyoff, 10);
      if (b.typed) p.typed = cleanNumbers(b.typed, TYPED, 1000000);
      if (b.rates) {
        const next = cleanNumbers(b.rates, EARNINGS, 1000000);
        if (Object.values(next).some(v => v < 0)) throw problem('Rates cannot be below zero.');
        if (JSON.stringify(next) !== JSON.stringify(p.rates)) await pdb.log(c, site, month, who(req), `Changed rates for ${p.info.FULLNAME}`);
        p.rates = next;
      }
      if (b.esi !== undefined) p.esi = !!b.esi;
      await c.query('UPDATE payroll_rows SET data = $1 WHERE id = $2', [JSON.stringify(p), id]);
      await pdb.log(c, site, month, who(req), `Saved ${p.info.FULLNAME}: ${was} to ${p.days1 + p.days2} days`);
      return forScreen({ id: Number(id), ...p }, m.settings, month);
    });
    res.json(out);
  }));

  router.put('/api/sites/:site/:month/settings', adminOnly, run(async (req, res) => {
    const pfOn = PF_PARTS.filter(x => (req.body.pfOn || []).includes(x)), esiOn = PF_PARTS.filter(x => (req.body.esiOn || []).includes(x));
    if (!pfOn.includes('BASIC') || !esiOn.includes('BASIC')) throw problem('Basic must always count.');
    await pdb.tx(async c => {
      await open(c, req.params.site, req.params.month);
      await c.query('UPDATE payroll_months SET settings = $1 WHERE site_id = $2 AND month = $3', [JSON.stringify({ pfOn, esiOn }), req.params.site, req.params.month]);
      await pdb.log(c, req.params.site, req.params.month, who(req), `Set PF on ${pfOn.join(' + ')}; ESI on ${esiOn.join(' + ')}`);
    });
    res.json({ ok: true });
  }));

  router.post('/api/sites/:site/:month/lock', adminOnly, run(async (req, res) => {
    const locked = !!req.body.locked;
    await pdb.tx(async c => {
      const { rowCount } = await c.query('UPDATE payroll_months SET locked = $1 WHERE site_id = $2 AND month = $3', [locked, req.params.site, req.params.month]);
      if (!rowCount) throw problem('That month has not been started for this site.');
      await pdb.log(c, req.params.site, req.params.month, who(req), locked ? 'Locked the month' : 'Unlocked the month');
    });
    res.json({ ok: true });
  }));

  router.get('/api/sites/:site/:month/wage-sheet.xlsx', run(async (req, res) => {
    const m = await pdb.getMonth(req.params.site, req.params.month);
    if (!m) return res.status(404).json({ error: 'That month has not been started for this site.' });
    const file = await writeWageSheet({ site: m, month: m.month, people: m.people });
    await pdb.log(pdb.pool, m.site_id, m.month, who(req), 'Downloaded the wage sheet');
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.set('Content-Disposition', `attachment; filename="Wage sheet ${m.code.replace(/[^\w-]/g, '')} ${m.month}.xlsx"`);
    res.send(file);
  }));

  router.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
  router.use(express.static(path.join(__dirname, '..', 'public', 'payroll'), { extensions: ['html'] }));
  return { router, init: pdb.init };
}
module.exports = { createPayrollApp };
