// Made-up staff only. Never put real wage data in this public repository.
const test = require('node:test'), assert = require('node:assert');
const ExcelJS = require('exceljs');
const { calculate, ceilingFor } = require('../payroll/calc');
const { readWageSheet, toSites, writeWageSheet } = require('../payroll/sheet');
const { COLUMNS } = require('../payroll/columns');

const ALL = ['BASIC', 'VDA', 'LEAVE WITH WAGES', 'FAIR WAGES'];
const person = (code, over = {}) => ({ info: { EMPCODE: code, FULLNAME: 'TEST ' + code, SITECODE: '0101', SITENAME: 'TEST SITE', BRANCHNAME: 'MUMBAI', SITEDIVISIONDAYS: 26, 'UAN NO': '000111222333' },
  rates: { BASIC: 600, 'LEAVE WITH WAGES': 50, BONUS: 50, 'FAIR WAGES': 200 }, basis: {}, typed: { PT: 200 }, days1: 26, days2: 0, esi: false, ...over });

test('a full month below the PF limit', () => {
  const r = calculate(person(1), { pfOn: ALL, esiOn: ['BASIC'] }, '2026-11');
  assert.equal(r['GROSS AMT'], 23400); assert.equal(r['PF WAGES'], 22100); assert.equal(r.PF, 2652);
  assert.equal(r.NETPAYABLE, 23400 - 2652 - 200); assert.equal(r.CTC, 23400 + 2873);
});
test('PF stops at the limit', () => {
  const r = calculate(person(1, { rates: { BASIC: 1200 } }), { pfOn: ALL, esiOn: ['BASIC'] }, '2026-11');
  assert.equal(r['PF WAGES'], 25000); assert.equal(r.PF, 3000);
  assert.equal(calculate(person(1, { rates: { BASIC: 1200 } }), { pfOn: ALL, esiOn: [] }, '2026-08').PF, 1800);
});
test('September 2026 is worked out in two parts, monthly pay once', () => {
  assert.deepEqual(ceilingFor('2026-09'), { split: true, day: 17, limit1: 15000, limit2: 25000 });
  const r = calculate(person(1, { rates: { BASIC: 800, 'LEAVE WITH WAGES': 1600 }, basis: { 'LEAVE WITH WAGES': 'month' }, days1: 14, days2: 12 }), { pfOn: ['BASIC', 'VDA'], esiOn: [] }, '2026-09');
  assert.equal(r['LEAVE WITH WAGES'], 1600); assert.equal(r.PF, Math.round(15000 * 14 / 26 * .12) + Math.round(20800 * 12 / 26 * .12));
});
test('ESI: staff share goes up to the next rupee', () => {
  const r = calculate(person(1, { esi: true, rates: { BASIC: 565 } }), { pfOn: ALL, esiOn: ['BASIC'] }, '2026-11');
  assert.equal(r.ESIC, 111); assert.equal(r['ESIC COMPANY'], 477);
});
test('the sheet has the Maxus layout and reads back the same', async () => {
  const people = [person(1), person(2, { days1: 24, esi: true, typed: { PT: 200, 'OTHER ALLOWANCE V': 1500, ADVANCE: 500 } })];
  const settings = { pfOn: ALL, esiOn: ['BASIC', 'VDA'] };
  const buf = await writeWageSheet({ site: { branch: 'MUMBAI', settings }, month: '2026-11', people });
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf); const ws = wb.worksheets[0];
  assert.equal(ws.getCell('A3').value, 'EMPLOYEE MONTHLY SALARY DETAILS FOR NOVEMBER - 2026');
  assert.equal(COLUMNS.length, 179);
  COLUMNS.forEach((c, i) => assert.equal(ws.getRow(5).getCell(i + 1).value, c.heading));
  const [s] = toSites(await readWageSheet(buf));
  assert.equal(s.people.length, 2); assert.deepEqual(s.settings.pfOn, ALL);
  s.people.forEach((p, i) => assert.equal(calculate(p, s.settings, '2026-11').NETPAYABLE, calculate(people[i], settings, '2026-11').NETPAYABLE));
  assert.equal(s.people[0].info['UAN NO'], '000111222333');
});
test('other Excel files are refused', async () => {
  const wb = new ExcelJS.Workbook(); wb.addWorksheet('x').getCell('A1').value = 'hello';
  await assert.rejects(readWageSheet(Buffer.from(await wb.xlsx.writeBuffer())), /not a Maxus/);
});
