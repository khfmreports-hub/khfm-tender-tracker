// Printable payslips, two to an A4 page. "Print / save as PDF" in any browser.
const { COMPONENTS } = require('./calc');
const heads = require('./heads');
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = v => Number(v || 0).toLocaleString('en-IN');
const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
function words(n) {
  if (n < 0) return 'Minus ' + words(-n); if (!n) return 'Zero';
  const two = x => (x < 20 ? ONES[x] : TENS[Math.floor(x / 10)] + (x % 10 ? ' ' + ONES[x % 10] : '')), out = [];
  for (const [size, name] of [[10000000, 'Crore'], [100000, 'Lakh'], [1000, 'Thousand'], [100, 'Hundred']]) { const q = Math.floor(n / size); if (q) { out.push((q > 99 ? words(q) : two(q)) + ' ' + name); n %= size; } }
  if (n) out.push(two(n)); return out.join(' ');
}
// Same layout as the wage slips KHFM's staff already know (Form XIX), two to a page.
function payslipPage(slips, run, month) {
  const co = run.settings.company, [y, m] = month.split('-').map(Number), mdays = new Date(Date.UTC(y, m, 0)).getUTCDate(), mon = new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' });
  const d1 = v => Number(v || 0).toFixed(1), d2 = v => Number(v || 0).toFixed(2), dmy = d => (d ? d.split('-').reverse().join('/') : '');
  const NAMES = { basic: 'BASIC', da: 'VDA', hra: 'HRA', conveyance: 'CONVEYANCE', washing: 'WASHING ALLOWANCE', special: 'SPECIAL ALLOWANCE' };
  const one = s => {
    const per = k => (s.rate.type === 'daily' ? s.rate[k] : s.rate[k] / s.basis), weekly = Object.values(s.marks || {}).filter(x => ['WO', 'W', 'OFF'].includes(String(x).toUpperCase())).length, absent = Object.values(s.marks || {}).filter(x => x === 'A').length;
    const rx = s.rate.extra || {}, perX = k => (s.rate.type === 'daily' ? Number(rx[k]) : Number(rx[k]) / s.basis) || 0, line = o => heads.used([o]).map(k => [heads.nameOf(k).toUpperCase(), rx[k] ? d2(Math.round(perX(k))) : '', o[k]]);
    const earn = [...COMPONENTS.filter(k => s.earn[k] || s.rate[k]).map(k => [NAMES[k], d2(Math.round(per(k))), s.earn[k]]), ...line(s.more), ...[['OT AMOUNT', s.ot], ['BONUS', s.bonus, rx['p.bonus'] ? d2(Math.round(perX('p.bonus'))) : ''], ['LEAVE ENCASHMENT', s.encash], ['OTHER EARNING', s.otherEarn]].filter(r => r[1]).map(r => [r[0], r[2] || '', r[1]])];
    const less = [['PF', s.pf.ee], ['ESIC', s.esi.ee], ['PT', s.pt], ['LWF', s.lwf.ee], ['INCOME TAX', s.tds], ['LOAN INSTALMENT', s.loan], ['ADVANCE', s.advance], ['OTHER DEDUCTION', s.otherDed], ...heads.used([s.cuts]).map(k => [heads.nameOf(k).toUpperCase(), s.cuts[k]])].filter(r => r[1]);
    const f = (a, b) => `<div><span>${a}</span><span>: ${esc(b)}</span></div>`, tab = (rows, n) => rows.map(r => `<tr>${r.map((v, i) => `<td class="${i ? 'n' : ''}">${typeof v === 'number' ? d2(v) : esc(v)}</td>`).join('')}</tr>`).join('') + `<tr class="fill"><td></td>${'<td></td>'.repeat(n - 1)}</tr>`;
    return `<section class="slip">${run.status === 'locked' ? '' : '<span class="draft">DRAFT</span>'}<h1>${esc(co.name).toUpperCase()}</h1><div class="ad">${esc(co.address)}</div><div class="fx">FORM XIX [SEE RULE 78(1)(B)] / FORM V &nbsp; WAGE SLIP</div>
<div class="ps"><b>Pay Slip</b><b>Salary Statement for the Period From &nbsp; 01-${mon}-${y} &nbsp; To &nbsp; ${mdays}-${mon}-${y}</b></div>
<div class="info"><div>${f('Employee Name', s.emp.name)}${s.emp.father_name ? f('Father / Spouse', s.emp.father_name) : ''}${f('Client Name', s.site.client || '')}${f('Site Name', s.site.name)}${f('DOJ', dmy(s.emp.doj))}${f('Month Days', d1(mdays))}${f('Payable Days', d1(s.paidDays))}${s.otDays ? f('OT Days', d1(s.otDays)) : ''}${s.otHours ? f('OT Hours', d1(s.otHours)) : ''}</div>
<div>${f('Working Days', d1(s.present))}${f('Paid Holidays', d1(s.holidays))}${f('Weekly Offs', d1(weekly))}${f('Paid Leave', d1(s.leaveTaken))}${f('Absent Days', d1(absent))}</div>
<div>${f('Code', s.emp.code)}${f('DOB', dmy(s.emp.dob))}${f('Designation', s.designation)}${f('PAN', s.emp.pan || '')}${f('ESIC No.', [co.esicCode, s.emp.esic_no].filter(Boolean).join('/'))}${f('EPF No.', co.pfCode ? co.pfCode + '/' : '')}${f('UAN', s.emp.uan || '')}${f('Aadhaar No.', s.emp.id_last4 ? 'XXXX XXXX ' + s.emp.id_last4 : '')}</div></div>
<div class="cols"><table class="e"><thead><tr><th>Earnings</th><th class="n">Payable</th><th class="n">Earned</th></tr></thead><tbody>${tab(earn, 3)}</tbody><tfoot><tr><td class="n">Total Earnings</td><td class="n">${d2(Math.round(COMPONENTS.reduce((a, k) => a + per(k), 0) + Object.keys(rx).reduce((a, k) => a + perX(k), 0)))}</td><td class="n">${d2(s.gross)}</td></tr></tfoot></table>
<table class="x"><thead><tr><th>Deductions</th><th class="n">Amount</th></tr></thead><tbody>${tab(less, 2)}</tbody><tfoot><tr><td class="n">Total Deductions</td><td class="n">${d2(s.deductions)}</td></tr><tr><td class="n">Net Pay Amount</td><td class="n">${d2(s.net)}</td></tr></tfoot></table></div>
<p><b>RUPEES ${words(s.net).toUpperCase()} ONLY</b></p>${s.emp.bank_account ? `<p>Payment transferred to Employee A/c. no ${esc(s.emp.bank_account)}${s.emp.bank_name ? ' of ' + esc(s.emp.bank_name) : ''} via direct transfer</p>` : ''}<p class="small">This is computer generated advice and does not require signature</p></section>`;
  };
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Payslips ${mon} ${y}</title><style>
*{box-sizing:border-box}body{margin:0;font:10.5px/1.45 Verdana,Arial,sans-serif;color:#000;background:#EFEBE4}.bar{padding:12px 16px;background:#12294A}.bar button{height:44px;padding:0 18px;border:0;border-radius:8px;background:#C0272D;color:#fff;font:600 15px Arial;cursor:pointer}
.slip{background:#fff;max-width:194mm;margin:12px auto;padding:5mm 6mm;border-bottom:1px dashed #000;break-inside:avoid;position:relative}.slip h1{font-size:15px;margin:0;text-align:center}.ad,.fx{text-align:center}.fx{font-weight:700;margin-top:6px;font-size:9.5px}.ps{display:flex;justify-content:space-between;gap:12px;border-top:2px solid #000;padding:3px 0;margin-top:4px}
.info{display:grid;grid-template-columns:1.5fr .8fr 1.35fr;gap:4px 10px;border:1px solid #000;padding:5px 7px}.info>div>div{display:grid;grid-template-columns:92px minmax(0,1fr)}.info span{overflow-wrap:anywhere}.cols{display:grid;grid-template-columns:1.28fr 1fr;gap:4px;margin-top:3px}
table{width:100%;height:100%;border-collapse:collapse}th,tfoot td{border:1px solid #000;padding:3px 5px;font-weight:700}tbody td{border:solid #000;border-width:0 1px;padding:1px 5px}.e th:nth-child(n+2){width:21%}.x th+th{width:26%}tbody tr{height:1px}.fill{height:auto}.fill td{height:26px}.n{text-align:right;font-variant-numeric:tabular-nums}p{margin:5px 0 0}.small{font-size:9px}.draft{position:absolute;right:6mm;top:5mm;color:#9E1E23;font-weight:700;border:2px solid;padding:2px 8px}
@media(max-width:600px){.slip{padding:14px 10px}.info,.cols{grid-template-columns:minmax(0,1fr)}.ps{display:block}}@media print{@page{size:A4;margin:7mm}body{background:#fff}.bar{display:none}.slip{margin:0 0 3mm;max-width:none;padding:2mm 0 3mm}}</style></head><body><div class="bar"><button onclick="print()">Print or save as PDF</button></div>${[...slips].sort((a, b) => a.site.name.localeCompare(b.site.name) || String(a.emp.code).localeCompare(String(b.emp.code), 'en', { numeric: true })).map(one).join('')}</body></html>`;
}
module.exports = { payslipPage, words, esc, inr };
