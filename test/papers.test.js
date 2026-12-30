const test = require('node:test'), a = require('node:assert/strict'), { papersPage, gaps, age } = require('../payroll/papers');
const e = { name: 'A <b>', code: 'E1', state: 'Maharashtra', dob: '2000-06-15', pf_applicable: true, files: [] }, co = { name: 'KHFM', address: 'Mumbai' };
test('nomination form follows the state', () => { a.match(papersPage('nomination', [e], co, '2026-12-30'), /FORM XI<.*Rule 71/s); a.match(papersPage('nomination', [{ ...e, state: 'Goa' }], co, '2026-12-30'), /FORM III<.*Rule 32/s); });
test('names are escaped', () => ['id', 'bio', 'nomination'].forEach(k => a.ok(!papersPage(k, [e], co, '2026-12-30').includes('A <b>'))));
test('missing details', () => { a.ok(gaps(e, true).includes('esic_no')); a.ok(!gaps(e, false).includes('esic_no')); a.ok(gaps(e, false).includes('uan')); a.ok(!gaps({ ...e, pf_applicable: false }, false).includes('uan')); });
test('age', () => { a.equal(age('2008-12-31', '2026-12-30'), 17); a.equal(age('2008-12-30', '2026-12-30'), 18); });
