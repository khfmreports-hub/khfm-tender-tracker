const test = require('node:test'), assert = require('node:assert');
const heads = require('../payroll/heads');
const { computeSlip, DEFAULT_SETTINGS } = require('../payroll/calc');
const run = (rate, att = {}, site = {}) => computeSlip({ month: '2026-11', settings: DEFAULT_SETTINGS, emp: { pf_applicable: true, pf_basis: 'ceiling', eps_member: true, esi_mode: 'no', gender: 'M', uan: '1' },
  site: { day_basis: '26', bonus_mode: 'yearly', ...site }, rate: { rate_type: 'daily', basic: 500, da: 100, hra: 0, conveyance: 0, washing: 0, special: 0, ...rate }, att: { days: 26, ...att } });

test('Maxus headings are understood however they are typed', () => {
  assert.equal(heads.idOf('OTHER ALLOWANCE V'), 'p.other_allowance_v'); assert.equal(heads.idOf('PER DAY RS 50 ALLOW'), 'p.per_day_50');
  assert.equal(heads.idOf('Food Deduction'), 'd.food'); assert.equal(heads.idOf('BONUS'), 'p.bonus'); assert.equal(heads.idOf('Days present'), null);
  const names = heads.ALL.flatMap(h => [h.name, ...h.also]).map(x => x.toLowerCase().replace(/[^a-z0-9]/g, '')); assert.equal(new Set(names).size, names.length);
});
test('bonus and transport are paid but leave PF alone; fair wages count', () => {
  const plain = run({}), s = run({ extra: { 'p.bonus': 50, 'p.transport': 94 } });
  assert.equal(s.gross, plain.gross + 50 * 26 + 94 * 26); assert.equal(s.pf.ee, plain.pf.ee); assert.equal(s.bonus, 1300); assert.equal(s.more['p.bonus'], undefined);
  assert.equal(run({ extra: { 'p.fair_wages': 100 } }).pf.ee, Math.round(700 * 26 * 0.12));
});
test('amounts typed for the month add to the rate, and deductions come off net pay', () => {
  const s = run({ extra: { 'p.other_allowance_v': 10 } }, { extra: { 'p.other_allowance_v': 1000, 'd.food': 4900, 'd.fine': 100 } });
  assert.equal(s.more['p.other_allowance_v'], 1260); assert.deepEqual(s.cuts, { 'd.food': 4900, 'd.fine': 100 }); assert.equal(s.net, s.gross - s.pf.ee - s.pt - s.lwf.ee - 5000);
});
test('a typed bonus is not paid a second time by the monthly rule', () => {
  assert.ok(run({}, {}, { bonus_mode: 'monthly' }).bonus > 0); assert.equal(run({ extra: { 'p.bonus': 50 } }, {}, { bonus_mode: 'monthly' }).bonus, 1300);
});
