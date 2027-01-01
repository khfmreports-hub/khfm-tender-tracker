const test = require('node:test');
const a = require('node:assert/strict');
const { computeSlip, DEFAULT_SETTINGS, esiPeriodStart } = require('../payroll/calc');
const run = (o = {}) => computeSlip({
  settings: DEFAULT_SETTINGS, month: o.month || '2026-11', esiContinuing: o.cont,
  emp: { gender: 'M', dob: '1990-05-01', pf_applicable: true, pf_basis: 'ceiling', eps_member: true, esi_mode: 'auto', uan: '1', esic_no: '1', bank_account: '1', ifsc: 'X', ...o.emp },
  rate: { rate_type: 'monthly', basic: 12000, da: 3000, hra: 750, ...o.rate },
  site: { state: 'Maharashtra', day_basis: '26', bill_mode: 'rate', ...o.site },
  att: { days: 26, ...o.att },
});
test('full month, hand-worked', () => {
  const s = run();
  a.equal(s.gross, 15750); a.equal(s.wages, 15000);
  a.equal(s.pf.ee, 1800); a.equal(s.pf.eps, 1250); a.equal(s.pf.erEpf, 550); // 8.33% = 1249.5
  a.equal(s.esi.ee, 113); a.equal(s.esi.er, 488);   // 112.5 and 487.5 go up
  a.equal(s.pt, 200); a.equal(s.lwf.ee, 0);
  a.equal(s.net, 15750 - 1800 - 113 - 200); a.equal(s.ncp, 0);
});
test('ESIC does not round up an exact amount', () => { const s = run({ rate: { basic: 18000, da: 0, hra: 0 } }); a.equal(s.esi.ee, 135); a.equal(s.esi.er, 585); });
test('half month', () => { const s = run({ att: { days: 13 } }); a.equal(s.earn.basic, 6000); a.equal(s.gross, 7875); a.equal(s.pt, 175); a.equal(s.ncp, 13); });
test('allowances above half are added back to wages', () => {
  const s = run({ rate: { basic: 8000, da: 0, hra: 12000 } }); a.equal(s.gross, 20000); a.equal(s.wages, 10000); });
test('PF stops at 25,000 unless on actual wages', () => {
  const r = { basic: 40000, da: 0, hra: 0 };
  const c = run({ rate: r }); a.equal(c.pf.ee, 3000); a.equal(c.pf.eps, 2083); a.equal(c.pf.erEpf, 917); a.equal(c.esi.on, false);
  const f = run({ rate: r, emp: { pf_basis: 'actual' } }); a.equal(f.pf.ee, 4800); a.equal(f.pf.eps, 2083); a.equal(f.pf.erEpf, 2717);
});
test('no pension from age 58', () => { const s = run({ emp: { dob: '1968-11-30' } }); a.equal(s.pf.eps, 0); a.equal(s.pf.erEpf, 1800);
  a.equal(run({ emp: { dob: '1968-12-01' } }).pf.eps, 1250); });
test('women exempt from PT up to 25,000; February amount', () => {
  a.equal(run({ emp: { gender: 'F' } }).pt, 0); a.equal(run({ month: '2027-02' }).pt, 300);
  a.equal(run({ emp: { gender: 'F' }, rate: { basic: 26000 } }).pt, 200); });
test('LWF in December only for those on the register at month end', () => {
  const s = run({ month: '2026-12' }); a.equal(s.lwf.ee, 25); a.equal(s.lwf.er, 75);
  a.equal(run({ month: '2026-12', emp: { dol: '2026-12-20' } }).lwf.ee, 0);
  a.equal(run({ month: '2026-12', emp: { dol: '2026-12-31' } }).lwf.ee, 25); });
test('ESIC continues to the end of the contribution period', () => {
  const r = { basic: 23000, da: 0, hra: 0 }; a.equal(run({ rate: r }).esi.on, false); a.equal(run({ rate: r, cont: true }).esi.ee, 173);
  a.equal(run({ rate: r, emp: { disabled: true } }).esi.on, true);
  a.equal(esiPeriodStart('2027-02'), '2026-10'); a.equal(esiPeriodStart('2026-10'), '2026-10'); a.equal(esiPeriodStart('2027-04'), '2027-04'); });
test('overtime at double rate, left out of wages', () => { const s = run({ att: { days: 26, ot_hours: 10 } }); a.equal(s.ot, 1442); a.equal(s.wages, 15000); a.equal(s.gross, 17192); });
test('daily rate', () => { const s = run({ rate: { rate_type: 'daily', basic: 500, da: 100, hra: 30 }, att: { days: 20 } }); a.equal(s.gross, 12600); a.equal(s.pf.ee, 1440); });
test('calendar basis', () => { const s = run({ site: { day_basis: 'calendar' }, att: { days: 30 } }); a.equal(s.gross, 15750); a.equal(s.ncp, 0); });
test('problems are reported', () => {
  a.ok(run({ att: { days: 26, advance: 50000 } }).errors.length); a.ok(run({ att: { days: 31 } }).errors.length);
  a.match(run({ site: { state: 'Goa' } }).warnings.join(), /No PT or LWF rule set up for Goa/); });
test('billing', () => { a.equal(run({ rate: { bill_rate: 26000 }, att: { days: 13 } }).bill, 13000);
  const s = run({ site: { bill_mode: 'cost' } }); a.equal(s.bill, 15750 + 1800 + 75 + 75 + 488); });
test('professional tax in Andhra Pradesh and Telangana', () => ['Andhra Pradesh', 'Telangana'].forEach(state => {
  const pt = (basic, gender = 'M', month = '2026-12') => run({ month, site: { state }, emp: { gender }, rate: { basic, da: 0, hra: 0, conveyance: 0, washing: 0, special: 0 } }).pt;
  a.deepEqual([15000, 15001, 20000, 20001].map(v => pt(v)), [0, 150, 150, 200]); a.equal(pt(18000, 'F'), 150); a.equal(pt(25000, 'M', '2027-02'), 200); }));
