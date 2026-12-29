const test = require('node:test'), a = require('node:assert/strict');
const { BENEFIT_SETTINGS: S, bonusWages, yearlyBonus, leaveLedger, service, gratuity, annualTax, monthlyTds, taxYear } = require('../payroll/benefits');
const { computeSlip, DEFAULT_SETTINGS } = require('../payroll/calc');
test('bonus base: 7,000 or minimum wage; nothing over 21,000', () => {
  a.equal(bonusWages(15000, 15000, 0, 1, S.bonus), 7000); a.equal(bonusWages(15000, 15000, 13500, 1, S.bonus), 13500);
  a.equal(bonusWages(6000, 15000, 13500, .4, S.bonus), 6000); a.equal(bonusWages(6000, 15000, 13500, .4, { ...S.bonus, prorateCap: 1 }), 5400);
  a.equal(bonusWages(21001, 21001, 0, 1, S.bonus), 0); a.equal(bonusWages(21000, 21000, 0, 1, S.bonus), 7000); });
test('yearly bonus', () => {
  a.deepEqual(yearlyBonus({ wages: 84000, days: 300 }, S.bonus), { eligible: true, bonus: 6997, due: 6997 });
  a.equal(yearlyBonus({ wages: 84000, days: 29 }, S.bonus).eligible, false); a.equal(yearlyBonus({ wages: 900, days: 30 }, S.bonus).bonus, 100);
  a.equal(yearlyBonus({ wages: 84000, days: 300, paid: 5000 }, S.bonus).due, 1997); });
test('leave: 1 in 20 after 180 days, 30 carried', () => {
  a.equal(leaveLedger(null, { 2027: { worked: 179 } }, 2027, S.leave).earned, 0); a.equal(leaveLedger(null, { 2027: { worked: 180 } }, 2027, S.leave).earned, 9);
  a.equal(leaveLedger(null, { 2027: { worked: 176, taken: 4 } }, 2027, S.leave).earned, 8, 'leave days help to qualify but do not earn');
  // 250 days before starting here (12 days already in the balance), 50 more here = 15 in the year
  const r = leaveLedger({ year: 2026, balance: 20, worked: 250 }, { 2026: { worked: 50, taken: 1 } }, 2026, S.leave); a.equal(r.earned, 3); a.equal(r.balance, 22);
  a.equal(leaveLedger({ year: 2026, balance: 4, worked: 160 }, { 2026: { worked: 40 } }, 2026, S.leave).balance, 14);
  const n = leaveLedger({ year: 2026, balance: 38, worked: 250 }, {}, 2027, S.leave); a.equal(n.opening, 30); a.equal(n.balance, 30); });
test('service length', () => { a.deepEqual(service('2020-01-01', '2024-12-31'), { years: 5, months: 0, days: 0 }); a.deepEqual(service('2020-01-15', '2024-12-31'), { years: 4, months: 11, days: 17 }); });
test('gratuity', () => {
  const g = o => gratuity({ doj: '2016-04-01', end: '2026-03-31', wages: 26000, type: 'regular', reason: 'resigned', ...o }, S.gratuity);
  a.equal(g().amount, 150000); a.equal(g({ end: '2026-09-30' }).counted, 10); a.equal(g({ end: '2026-10-01' }).counted, 11);
  a.equal(g({ doj: '2022-04-01' }).eligible, false); a.equal(g({ doj: '2025-04-01', reason: 'death' }).eligible, true);
  const f = g({ doj: '2024-10-01', type: 'fixed', reason: 'contract ended' }); a.equal(f.eligible, true); a.equal(f.amount, 22500);
  a.equal(g({ doj: '2025-10-01', type: 'fixed', reason: 'contract ended' }).eligible, false); a.equal(g({ wages: 900000 }).amount, 2000000); });
test('income tax', () => {
  a.equal(annualTax(1275000).tax, 0); a.equal(annualTax(1285000).tax, 10400, 'marginal relief'); a.equal(annualTax(1500000).tax, 97500);
  a.equal(annualTax(2475000).tax, 312000); a.equal(annualTax(550000, { regime: 'old' }).tax, 0); a.equal(annualTax(1050000, { regime: 'old' }).tax, 117000); });
test('tax spread over the months left', () => {
  const o = { past: {}, gross: 125000, pt: 200, monthlyFull: 125000, monthsAfter: 11, pan: 'X', regime: 'new' };
  a.equal(monthlyTds(o, S.tds).tds, 8125); a.equal(monthlyTds({ ...o, past: { income: 625000, tax: 0 }, monthsAfter: 6 }, S.tds).tds, 13929);
  a.equal(monthlyTds({ ...o, pan: null }, S.tds).tds, 25000); a.equal(monthlyTds({ ...o, gross: 15000, monthlyFull: 15000, pan: null }, S.tds).tds, 0); a.equal(taxYear('2027-03'), 2026); a.equal(taxYear('2027-04'), 2027); });
const run = (o = {}) => computeSlip({ settings: DEFAULT_SETTINGS, month: o.month || '2026-11', leaveBalance: o.bal, taxPast: o.past,
  emp: { gender: 'M', pf_applicable: true, pf_basis: 'ceiling', eps_member: true, esi_mode: 'auto', uan: '1', esic_no: '1', bank_account: '1', ifsc: 'X', pan: 'P', ...o.emp },
  rate: { rate_type: 'monthly', basic: 13000, da: 0, hra: 0, ...o.rate }, site: { state: 'Maharashtra', day_basis: '26', bill_mode: 'rate', ...o.site }, att: { days: 26, ...o.att } });
test('monthly bonus and leave encashment stay out of PF and ESIC wages', () => {
  const s = run({ site: { bonus_mode: 'monthly' }, att: { encash_days: 2 } }); a.equal(s.bonus, 583); a.equal(s.encash, 1000); a.equal(s.gross, 14583); a.equal(s.wages, 13000); a.equal(s.pf.ee, 1560); });
test('leave days are paid and checked against the balance', () => { const s = run({ att: { days: 24, earned_leave: 2 }, bal: 1 }); a.equal(s.gross, 13000); a.match(s.warnings.join(), /more than the leave balance/); a.doesNotMatch(run({ att: { days: 24, earned_leave: 2 }, bal: 2 }).warnings.join(), /leave balance/); });
test('minimum wage warning', () => { a.match(run({ rate: { min_wage: 14000 } }).warnings.join(), /below the minimum wage/); });
test('TDS on the slip', () => { const r = { basic: 150000 };
  a.equal(run({ month: '2027-03', rate: r, past: { income: 1650000, tax: 100000 } }).tds, 50800); });
