const test = require('node:test'), a = require('node:assert/strict');
const C = require('../payroll/checks'), { computeSlip, DEFAULT_SETTINGS } = require('../payroll/calc');
test('daily marks add up', () => {
  const m = { 1: 'P', 2: 'HD', 3: 'A', 4: 'PL', 5: 'PH', 6: 'WO' };
  a.deepEqual(C.countMarks(m, '26'), { days: 1.5, paid_leave: 1, earned_leave: 1 }); a.deepEqual(C.countMarks(m, 'calendar'), { days: 1.5, paid_leave: 2, earned_leave: 1 });
  a.equal(C.unmarked(m, '2026-11', 30), 24); a.equal(C.unmarked(m, '2026-11', 30, '2026-11-05', '2026-11-08'), 2); });
test('loan recovery keeps within the room left', () => {
  a.deepEqual(C.recoverLoans([{ id: 1, due: 500 }, { id: 2, due: 800 }], 1000), { parts: [{ id: 1, amt: 500 }, { id: 2, amt: 500 }], total: 1000, short: true });
  a.equal(C.recoverLoans([{ id: 1, due: 500 }], -20).total, 0); });
test('loan on a slip never takes deductions past half', () => {
  const s = due => computeSlip({ settings: DEFAULT_SETTINGS, month: '2026-11', loans: [{ id: 7, due }], emp: { gender: 'M', pf_applicable: true, pf_basis: 'ceiling', eps_member: true, esi_mode: 'auto', uan: '1', esic_no: '1', bank_account: '1', ifsc: 'X' },
    rate: { rate_type: 'monthly', basic: 13000 }, site: { state: 'Maharashtra', day_basis: '26' }, att: { days: 26 } });
  const x = s(1000); a.equal(x.loan, 1000); a.equal(x.net, 13000 - 1560 - 98 - 200 - 1000); const y = s(9000); a.equal(y.deductions, 6500); a.match(y.warnings.join(), /instalment reduced/); a.doesNotMatch(y.warnings.join(), /more than half/); });
test('due dates', () => {
  const slips = [{ site: { state: 'Maharashtra' }, pt: 200, lwf: { ee: 25, er: 75 } }, { site: { state: 'Goa' }, pt: 0, lwf: { ee: 0, er: 0 } }], t = { net: 1, tds: 5, pfTotal: 2, esiTotal: 0 };
  a.deepEqual(C.dueList('2026-12', slips, t).map(d => d.kind + d.date + d.amount), ['salary2027-01-071', 'tds2027-01-075', 'pf2027-01-152', 'pt2027-01-15200', 'lwf2027-01-15100']);
  a.equal(C.dueList('2027-03', slips, t)[1].date, '2027-04-30'); });
test('month check', () => {
  const s = (id, net, o) => ({ employee_id: id, emp: { name: 'N' + id, code: 'C' + id }, site: { name: 'S' }, net, gross: net, paidDays: 26, fullWages: 14000, ot: 0, ...o });
  const r = C.compareSlips([s(1, 12000), s(2, 6000, { paidDays: 13 }), s(4, 9000), s(5, 13000, { fullWages: 15000 })], [s(1, 12000), s(2, 12000), s(3, 12000), s(5, 12000)]);
  a.equal(r.added.count, 1); a.equal(r.gone.rows[0].name, 'N3'); a.equal(r.big.count, 1); a.match(r.big.rows[0].why, /26 days, now 13/); a.equal(r.rate.count, 1); a.equal(r.net, -8000); });
