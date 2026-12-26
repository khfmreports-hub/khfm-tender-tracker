// Payroll tables. Each person's rates are kept with each month, so changing a
// rate later never changes a month that has already been worked out.
const { pool } = require('../db');

async function init() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS payroll_sites (
      id SERIAL PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      client TEXT,
      branch TEXT
    );
    CREATE TABLE IF NOT EXISTS payroll_months (
      site_id INTEGER NOT NULL REFERENCES payroll_sites(id) ON DELETE CASCADE,
      month TEXT NOT NULL,
      settings JSONB NOT NULL,
      warnings JSONB NOT NULL DEFAULT '[]',
      locked BOOLEAN NOT NULL DEFAULT false,
      PRIMARY KEY (site_id, month)
    );
    CREATE TABLE IF NOT EXISTS payroll_rows (
      id SERIAL PRIMARY KEY,
      site_id INTEGER NOT NULL,
      month TEXT NOT NULL,
      emp_code TEXT NOT NULL,
      pos INTEGER NOT NULL,
      data JSONB NOT NULL,
      UNIQUE (site_id, month, emp_code),
      FOREIGN KEY (site_id, month) REFERENCES payroll_months(site_id, month) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS payroll_log (
      id SERIAL PRIMARY KEY,
      site_id INTEGER, month TEXT, who TEXT NOT NULL, what TEXT NOT NULL,
      at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
}

async function tx(fn) {
  const c = await pool.connect();
  try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
  catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}
const log = (c, siteId, month, who, what) =>
  c.query('INSERT INTO payroll_log (site_id, month, who, what) VALUES ($1,$2,$3,$4)', [siteId, month, who, what]);

async function listSites() {
  const { rows } = await pool.query(`
    SELECT s.*, COALESCE(json_agg(json_build_object('month', m.month, 'locked', m.locked) ORDER BY m.month DESC)
      FILTER (WHERE m.month IS NOT NULL), '[]') AS months
    FROM payroll_sites s LEFT JOIN payroll_months m ON m.site_id = s.id GROUP BY s.id ORDER BY s.name, s.code`);
  return rows;
}
async function getMonth(siteId, month, c = pool) {
  const { rows: [m] } = await c.query(`SELECT m.*, s.code, s.name, s.client, s.branch FROM payroll_months m
    JOIN payroll_sites s ON s.id = m.site_id WHERE m.site_id = $1 AND m.month = $2`, [siteId, month]);
  if (!m) return null;
  const { rows } = await c.query('SELECT id, data FROM payroll_rows WHERE site_id = $1 AND month = $2 ORDER BY pos, id', [siteId, month]);
  return { ...m, people: rows.map(r => ({ id: r.id, ...r.data })) };
}
async function getLog(siteId, month) {
  return (await pool.query('SELECT who, what, at FROM payroll_log WHERE site_id = $1 AND month = $2 ORDER BY id DESC LIMIT 15', [siteId, month])).rows;
}
async function insertPeople(c, siteId, month, people) {
  for (let i = 0; i < people.length; i++) {
    await c.query('INSERT INTO payroll_rows (site_id, month, emp_code, pos, data) VALUES ($1,$2,$3,$4,$5)',
      [siteId, month, String(people[i].info.EMPCODE).trim(), i, JSON.stringify(people[i])]);
  }
}
module.exports = { pool, init, tx, log, listSites, getMonth, getLog, insertPeople };
