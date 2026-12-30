// Who has been paid and who has not: holds, SBI files, transfers the bank sent
// back, and money given by hand. A person goes into a file only for what is
// still due, so nobody can be paid twice by making a second file.
const data = require('./data');
const store = require('../store');
const sbi = require('./sbi');
const { pool, fail } = data;
const DOC = 'payroll_sbi_files';
const today = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10); // India
const made = async () => ({ last: 0, made: [], ...await store.getDoc(DOC) });
const turn = c => c.query("SELECT pg_advisory_xact_lock(hashtext('payroll-pay'))"); // one payment change at a time

async function init() {
  await pool.query(`
    ALTER TABLE pr_employees ADD COLUMN IF NOT EXISTS hold TEXT;
    CREATE TABLE IF NOT EXISTS pr_paid (
      id SERIAL PRIMARY KEY, month TEXT NOT NULL, employee_id INTEGER NOT NULL REFERENCES pr_employees(id), amount NUMERIC(12,2) NOT NULL,
      how TEXT NOT NULL, file_no INTEGER, paid_on TEXT NOT NULL, bank_account TEXT, ifsc TEXT, status TEXT NOT NULL DEFAULT 'paid',
      by_user TEXT, at TIMESTAMPTZ NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS pr_paid_month ON pr_paid (month, employee_id);`);
  // Files made before this table existed: mark the people in them as paid.
  const { made: files } = await made();
  for (const f of files.filter(x => !x.tracked)) {
    await data.tx(async c => {
      await turn(c);
      if ((await c.query('SELECT 1 FROM pr_paid WHERE file_no = $1 LIMIT 1', [f.no])).rows[0]) return;
      const rows = (await payables(f.month)).filter(s => f.site === 'All sites' || s.site.name === f.site);
      await record(c, f.month, sbi.split(rows.map(s => ({ ...s, hold: null })))[f.kind].map(sbi.line), 'sbi', f.no, f.date, 'update');
    });
  }
}
async function record(c, month, lines, how, no, on, user) {
  await c.query(`INSERT INTO pr_paid (month, employee_id, amount, how, file_no, paid_on, bank_account, ifsc, by_user)
    SELECT $1, employee_id, amount, $2, $3, $4, account, ifsc, $5 FROM jsonb_to_recordset($6::jsonb) AS x(employee_id int, amount numeric, account text, ifsc text)`, [month, how, no, on, user, JSON.stringify(lines)]);
}
// Payslips with what is still due. Bank details are today's, not the payslip's,
// so a corrected account is used when a returned salary is sent again.
async function payables(month, site) {
  const [slips, { rows: emps }, { rows: paid }] = await Promise.all([data.getSlips(month, site),
    pool.query('SELECT e.id, e.bank_account, e.ifsc, e.hold FROM pr_employees e JOIN pr_slips s ON s.employee_id = e.id AND s.month = $1', [month]),
    pool.query("SELECT employee_id, sum(amount)::float AS amount, max(paid_on) AS paid_on, string_agg(DISTINCT CASE WHEN how = 'hand' THEN 'By hand' ELSE file_no::text END, ', ') AS via FROM pr_paid WHERE month = $1 AND status = 'paid' GROUP BY 1", [month])]);
  const E = new Map(emps.map(r => [r.id, r])), P = new Map(paid.map(r => [r.employee_id, r]));
  return slips.map(s => { const e = E.get(s.employee_id), p = P.get(s.employee_id) || {}, got = p.amount || 0;
    return { ...s, emp: { ...s.emp, bank_account: e.bank_account, ifsc: e.ifsc }, hold: e.hold, paid: got, due: Math.max(0, s.net - got), paid_on: p.paid_on || null, via: p.via || '' }; });
}
async function closed(month) {
  const run = await data.getRun(month); if (!run || run.status !== 'locked') throw fail('Close the month first.'); return run;
}
async function view(month, site) {
  const b = (await data.getSettings()).bank, f = await made();
  return { ...sbi.summary(await payables(month, site)), ready: !!(b.debitAccount && b.debitBranch), ending: b.debitAccount.slice(-4), next: f.last ? f.last + 1 : '', made: f.made.filter(x => x.month === month) };
}
const fileName = f => `SBI_${f.no}_${f.site.replace(/[^A-Za-z0-9]+/g, '_')}_${f.month}_${f.kind === 'sbi' ? 'SBI' : 'NEFT'}.txt`;
async function makeFile(month, kind, { date, no, site }, user) {
  await closed(month);
  const { bank, company } = await data.getSettings(), on = data.date(date, 'Payment date'); no = Number(no);
  if (!bank.debitAccount || !bank.debitBranch) throw fail('Enter the account salaries are paid from first.');
  if (!on || on < today()) throw fail('Choose today or a later payment date.');
  if (!Number.isInteger(no) || no < 1 || no > 99999999) throw fail('Enter the file number.');
  return data.tx(async c => {
    await turn(c);
    const f = await made(); if (f.made.some(x => x.no === no)) throw fail(`File number ${no} is already used. Use ${f.last + 1}.`);
    const rows = await payables(month, site), lines = sbi.split(rows)[kind].map(sbi.line); if (!lines.length) throw fail('No one is left to pay in this file.');
    const one = { no, month, kind, site: site ? rows[0].site.name : 'All sites', people: lines.length, total: lines.reduce((a, l) => a + l.amount, 0), date: on, tracked: true };
    await record(c, month, lines, 'sbi', no, on, user);
    await data.audit(user, `SBI file ${no} for ${month}, ${one.site}, ${kind === 'sbi' ? 'SBI accounts' : 'other banks'}: ${one.people} people, ${one.total}`, c);
    await store.setDoc(DOC, { last: Math.max(f.last, no), made: [...f.made, one].slice(-2000) });
    return { name: fileName(one), text: sbi.write(lines, kind, on, bank, no, company.name) };
  });
}
async function find(no) { const f = (await made()).made.find(x => x.no === Number(no)); if (!f) throw fail('This file is not on the list.'); return f; }
// The same file again, for example if the download was lost.
async function again(no, user) {
  const f = await find(no), { bank, company } = await data.getSettings();
  const { rows } = await pool.query("SELECT p.bank_account AS account, p.ifsc, p.amount::float AS amount, e.name FROM pr_paid p JOIN pr_employees e ON e.id = p.employee_id WHERE p.file_no = $1 AND p.how = 'sbi' ORDER BY p.id", [f.no]);
  await data.audit(user, `Downloaded SBI file ${f.no} again`);
  return { name: fileName(f), text: sbi.write(rows, f.kind, f.date, bank, f.no, company.name) };
}
// A file that was never uploaded: everyone in it is unpaid again.
async function cancel(no, user) {
  return data.tx(async c => {
    await turn(c); const f = await find(no), all = await made();
    await c.query("DELETE FROM pr_paid WHERE file_no = $1 AND how = 'sbi'", [f.no]);
    await data.audit(user, `Cancelled SBI file ${f.no}: ${f.people} people are unpaid again`, c);
    await store.setDoc(DOC, { ...all, made: all.made.filter(x => x.no !== f.no) });
  });
}
async function hold(id, reason, user) {
  const why = reason === null ? null : String(reason || '').trim().slice(0, 200); if (why === '') throw fail('Write why the salary is on hold.');
  return data.tx(async c => {
    await turn(c); const { rows: [e] } = await c.query('UPDATE pr_employees SET hold = $2 WHERE id = $1 RETURNING name, code', [id, why]);
    if (!e) throw fail('Employee not found.');
    await data.audit(user, why ? `Salary on hold for ${e.name} (${e.code}): ${why}` : `Salary released for ${e.name} (${e.code})`, c);
  });
}
async function people(month, q) {
  q = String(q || '').trim().toLowerCase(); if (q.length < 2) return [];
  return (await payables(data.checkMonth(month))).filter(s => `${s.emp.name} ${s.emp.code}`.toLowerCase().includes(q)).slice(0, 20)
    .map(s => ({ employee_id: s.employee_id, name: s.emp.name, code: s.emp.code, site: s.site.name, net: s.net, due: s.due, paid: s.paid, hold: s.hold, via: s.via, status: sbi.status(s) }));
}
async function byHand(month, id, date, user) {
  await closed(month); const on = data.date(date, 'Payment date') || today(); if (on > today()) throw fail('The payment date cannot be in the future.');
  return data.tx(async c => {
    await turn(c); const s = (await payables(month)).find(x => x.employee_id === id); if (!s) throw fail('This person has no salary in this month.');
    if (s.hold) throw fail('This salary is on hold. Release it first.'); if (!s.due) throw fail('This person is already paid.');
    await record(c, month, [{ employee_id: id, amount: s.due }], 'hand', null, on, user);
    await data.audit(user, `Paid by hand for ${month}: ${s.emp.name} (${s.emp.code}), ${s.due}`, c);
  });
}
// The bank returned the money, or a payment by hand was entered by mistake.
async function notPaid(month, id, user) {
  await closed(month);
  return data.tx(async c => {
    await turn(c); const { rows: [p] } = await c.query("UPDATE pr_paid SET status = 'returned' WHERE id = (SELECT id FROM pr_paid WHERE month = $1 AND employee_id = $2 AND status = 'paid' ORDER BY id DESC LIMIT 1) RETURNING amount::float, how, file_no", [month, id]);
    if (!p) throw fail('No payment is recorded for this person.');
    const { rows: [e] } = await c.query('SELECT name, code FROM pr_employees WHERE id = $1', [id]);
    await data.audit(user, `${p.how === 'sbi' ? `Bank returned the salary (file ${p.file_no})` : 'Payment by hand removed'} for ${month}: ${e.name} (${e.code}), ${p.amount}`, c);
  });
}
module.exports = { init, payables, view, makeFile, again, cancel, hold, people, byHand, notPaid };
