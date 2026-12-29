const test = require('node:test'), a = require('node:assert/strict'), sbi = require('../payroll/sbi');
const s = (code, net, bank_account, ifsc) => ({ net, site: { name: 'S' }, emp: { code, name: 'N' + code, bank_account, ifsc } });
const slips = [s('1', 15000, '01004567891', 'SBIN0008586'), s('2', 12000, '20100000000001', 'BKID0000860'), s('3', 9000, '30000000001', 'SBIN0001234'), s('4', 8000, '123456789', null), s('5', 0, '123456789', 'SBIN0001234'), s('6', 7000, null, 'SBIN0001234')];
const bank = { debitAccount: '01600123456', debitBranch: '08586', separator: '#' };
test('SBI accounts: branch code, balanced', () => a.deepEqual(sbi.file(slips, 'sbi', '2027-01-07', '2026-12', bank).split('\r\n'), [
  '01600123456#08586#07/01/2027#24000.00##SAL1226#SALARY DEC 2026#', '01004567891#08586#07/01/2027##15000.00#SAL1226#SALARY DEC 2026 1#', '30000000001#01234#07/01/2027##9000.00#SAL1226#SALARY DEC 2026 3#', '']));
test('other banks: IFSC and NEFT', () => a.equal(sbi.file(slips, 'other', '2027-01-07', '2026-12', { ...bank, separator: '|' }), '01600123456|08586|07/01/2027|12000.00||SAL1226|SALARY DEC 2026|NEFT\r\n20100000000001|BKID0000860|07/01/2027||12000.00|SAL1226|SALARY DEC 2026 2|NEFT\r\n'));
test('people left out are listed, nobody is lost', () => { const x = sbi.summary(slips); a.equal(x.left.people, 2); a.equal(x.sbi.total + x.other.total + x.left.total, 51000); a.equal(sbi.file([], 'sbi', '2027-01-07', '2026-12', bank), ''); });
