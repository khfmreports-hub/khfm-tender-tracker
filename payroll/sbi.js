// SBI YONO Business bulk payment file (Notepad): one debit line, then one
// credit line per person. Fields, in order:
//   account # branch code (KHFM) or IFSC (staff) # date # debit # credit # file number # name # NEFT #
// SBI-account files stop after the name. Matches files KHFM uploaded in May 2026.
// SBI accounts and other banks go in separate files, each balancing by itself.
// Rows are payslips plus: due (still to pay), paid, hold (reason, or null).
const { rupee } = require('./calc');
const isSbi = s => /^SBIN0/.test(s.emp.ifsc || '');
const plain = v => String(v).replace(/[^A-Za-z0-9 .&]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
const noBank = e => (!e.bank_account ? 'No bank account' : !e.ifsc ? 'No IFSC code' : !/^\d{6,17}$/.test(e.bank_account) ? 'Bank account is not 6 to 17 digits' : !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(e.ifsc) ? 'IFSC code is not right' : '');

function split(rows) {
  const out = { sbi: [], other: [], held: [], left: [] };
  rows.filter(s => s.due > 0).forEach(s => {
    const why = noBank(s.emp), one = { employee_id: s.employee_id, name: s.emp.name, code: s.emp.code, site: s.site.name, due: s.due };
    if (s.hold) out.held.push({ ...one, why: s.hold }); else if (why) out.left.push({ ...one, why }); else out[isSbi(s) ? 'sbi' : 'other'].push(s);
  });
  return out;
}
const sum = (l, k = 'due') => l.reduce((a, s) => a + s[k], 0);
function summary(rows) {
  const p = split(rows), paid = rows.filter(s => s.paid > 0), n = l => ({ people: l.length, total: sum(l) }), list = l => ({ ...n(l), rows: l.slice(0, 100) });
  return { sbi: n(p.sbi), other: n(p.other), held: list(p.held), left: list(p.left), paid: { people: paid.length, total: sum(paid, 'paid') } };
}
// Where one person's pay stands, in words.
const status = s => (s.net <= 0 ? 'Nothing to pay' : !s.due ? 'Paid' : s.hold ? 'On hold' : s.paid ? 'Part paid' : noBank(s.emp) ? 'No bank details' : 'Not paid yet');
// date: YYYY-MM-DD; bank: { debitAccount, debitBranch, separator }; lines: { account, ifsc, amount, name }
// no: KHFM's running file number, the same on every line; company: name on the debit line
function write(lines, kind, date, bank, no, company) {
  if (!lines.length) return '';
  const sep = bank.separator === '|' ? '|' : '#', on = date.split('-').reverse().join('/'), end = kind === 'other' ? ['NEFT', ''] : [''], money = v => String(rupee(v));
  return [[bank.debitAccount, bank.debitBranch, on, money(sum(lines, 'amount')), '', no, plain(company), ...end],
    ...lines.map(l => [l.account, l.ifsc, on, '', money(l.amount), no, plain(l.name), ...end])].map(l => l.join(sep)).join('\r\n') + '\r\n';
}
const line = s => ({ employee_id: s.employee_id, account: s.emp.bank_account, ifsc: s.emp.ifsc, amount: s.due, name: s.emp.name });
const file = (rows, kind, date, bank, no, company) => write(split(rows)[kind].map(line), kind, date, bank, no, company);
module.exports = { split, summary, status, write, line, file, noBank };
