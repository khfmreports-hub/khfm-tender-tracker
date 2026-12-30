const test = require('node:test'), a = require('node:assert/strict'), sbi = require('../payroll/sbi');
const s = (code, net, bank_account, ifsc) => ({ net, due: net, paid: 0, hold: null, site: { name: 'S' }, emp: { code, name: 'N' + code, bank_account, ifsc } });
const slips = [s('1', 15000, '01004567891', 'SBIN0008586'), s('2', 12000, '20100000000001', 'BKID0000860'), s('3', 9000, '30000000001', 'SBIN0001234'), s('4', 8000, '123456789', null), s('5', 0, '123456789', 'SBIN0001234'), s('6', 7000, null, 'SBIN0001234')];
const bank = { debitAccount: '01600123456', debitBranch: '08586', separator: '#' };
const co = 'KHFM Hospitality & Facility Management Services Limited', CO = co.toUpperCase();
test('SBI accounts: layout and balance', () => a.deepEqual(sbi.file(slips, 'sbi', '2027-01-07', bank, 18570, co).split('\r\n'), [
  `01600123456#08586#07/01/2027#24000##18570#${CO}#`, '01004567891#SBIN0008586#07/01/2027##15000#18570#N1#', '30000000001#SBIN0001234#07/01/2027##9000#18570#N3#', '']));
test('other banks: NEFT layout', () => a.equal(sbi.file(slips, 'other', '2027-01-07', bank, 18571, co), `01600123456#08586#07/01/2027#12000##18571#${CO}#NEFT#\r\n20100000000001#BKID0000860#07/01/2027##12000#18571#N2#NEFT#\r\n`));
test('everyone is in exactly one group, nobody is lost', () => {
  const rows = [...slips, { ...s('7', 6000, '30000000007', 'SBIN0001234'), hold: 'Left without notice' }, { ...s('8', 5000, '30000000008', 'SBIN0001234'), due: 0, paid: 5000 }, { ...s('9', 4000, '30000000009', 'SBIN0001234'), due: 1000, paid: 3000 }], x = sbi.summary(rows);
  a.equal(x.left.people, 2); a.equal(x.held.total, 6000); a.equal(x.paid.total, 8000);
  a.equal(x.sbi.total + x.other.total + x.held.total + x.left.total + x.paid.total, rows.reduce((t, r) => t + r.net, 0));
  const f = sbi.file(rows, 'sbi', '2027-01-07', bank, 1, co); a.ok(!f.includes('30000000007') && !f.includes('30000000008')); a.match(f, /30000000009#SBIN0001234#07\/01\/2027##1000#/);
  a.deepEqual(rows.map(sbi.status).slice(-3), ['On hold', 'Paid', 'Part paid']);
  a.equal(sbi.file([], 'sbi', '2027-01-07', bank, 1, co), '');
});
