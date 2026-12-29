// SBI YONO Business bulk payment file (Notepad): one debit line, then one
// credit line per person. Fields, in order:
//   account # branch code (KHFM) or IFSC (staff) # date # debit # credit # file number # name # NEFT #
// SBI-account files stop after the name. Matches files KHFM uploaded in May 2026.
// SBI accounts and other banks go in separate files, each balancing by itself.
const { rupee } = require('./calc');
const isSbi = s => /^SBIN0/.test(s.emp.ifsc || '');
const plain = v => String(v).replace(/[^A-Za-z0-9 .&]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();

function split(slips) {
  const out = { sbi: [], other: [], left: [] };
  slips.filter(s => s.net > 0).forEach(s => {
    const e = s.emp, why = !e.bank_account ? 'No bank account' : !e.ifsc ? 'No IFSC code' : !/^\d{6,17}$/.test(e.bank_account) ? 'Bank account is not 6 to 17 digits' : !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(e.ifsc) ? 'IFSC code is not right' : '';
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
// no: KHFM's running file number, the same on every line; company: name on the debit line
function file(slips, kind, date, bank, no, company) {
  const rows = split(slips)[kind], sep = bank.separator === '|' ? '|' : '#', on = date.split('-').reverse().join('/');
  const end = kind === 'other' ? ['NEFT', ''] : [''], money = v => String(rupee(v));
  const lines = [[bank.debitAccount, bank.debitBranch, on, money(sum(rows)), '', no, plain(company), ...end],
    ...rows.map(s => [s.emp.bank_account, s.emp.ifsc, on, '', money(s.net), no, plain(s.emp.name), ...end])];
  return rows.length ? lines.map(l => l.join(sep)).join('\r\n') + '\r\n' : '';
}
module.exports = { split, summary, file };
