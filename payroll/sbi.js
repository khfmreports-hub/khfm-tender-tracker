// SBI YONO Business bulk payment file (Notepad): one debit line, then one
// credit line per person. Fields, in order:
//   account # branch code or IFSC # date # debit # credit # reference # description # NEFT or blank
// SBI accounts and other banks go in separate files, each balancing by itself.
const { rupee } = require('./calc');
const isSbi = s => /^SBIN0/.test(s.emp.ifsc || '');
const branch = ifsc => ifsc.slice(-5); // SBIN0008586 -> 08586
const plain = v => String(v).replace(/[^A-Za-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();

function split(slips) {
  const out = { sbi: [], other: [], left: [] };
  slips.filter(s => s.net > 0).forEach(s => {
    const e = s.emp, why = !e.bank_account ? 'No bank account' : !e.ifsc ? 'No IFSC code' : !/^\d{6,17}$/.test(e.bank_account) ? 'Bank account is not 6 to 17 digits' : isSbi(s) && !/^\d{5}$/.test(branch(e.ifsc)) ? 'IFSC has no SBI branch code' : '';
    if (why) out.left.push({ name: e.name, code: e.code, site: s.site.name, net: s.net, why }); else out[isSbi(s) ? 'sbi' : 'other'].push(s);
  });
  return out;
}
const sum = l => l.reduce((a, s) => a + s.net, 0);
function summary(slips) {
  const p = split(slips);
  return { sbi: { people: p.sbi.length, total: sum(p.sbi) }, other: { people: p.other.length, total: sum(p.other) }, left: { people: p.left.length, total: sum(p.left), rows: p.left.slice(0, 100) } };
}
// kind: sbi or other; date: YYYY-MM-DD; bank: { debitAccount, debitBranch, separator }
function file(slips, kind, date, month, bank) {
  const rows = split(slips)[kind], sep = bank.separator === '|' ? '|' : '#', on = date.split('-').reverse().join('/'), type = kind === 'other' ? 'NEFT' : '';
  const mon = new Date(month + '-15T00:00:00Z').toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' }).toUpperCase() + ' ' + month.slice(0, 4), ref = 'SAL' + month.slice(5) + month.slice(2, 4), money = v => rupee(v).toFixed(2);
  const lines = [[bank.debitAccount, bank.debitBranch, on, money(sum(rows)), '', ref, 'SALARY ' + mon, type],
    ...rows.map(s => [s.emp.bank_account, kind === 'sbi' ? branch(s.emp.ifsc) : s.emp.ifsc, on, '', money(s.net), ref, plain(`SALARY ${mon} ${s.emp.code}`), type])];
  return rows.length ? lines.map(l => l.join(sep)).join('\r\n') + '\r\n' : '';
}
module.exports = { split, summary, file };
