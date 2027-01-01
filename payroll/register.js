// Register of wages in the layout KHFM's clients already receive (Form XVII),
// as a printable page and as Excel, one block per site.
const { ExcelJS, buffer } = require('./excel');
const { daysInMonth } = require('./calc');
const { esc } = require('./payslip');
const { sum } = require('./heads');
const leave = s => (s.encash || 0) + ((s.more || {})['p.leave_wages'] || 0);
const PER_PAGE = 8;
const extra = s => s.earn.conveyance + s.earn.washing + s.earn.special + s.otherEarn + (s.bonus || 0) + sum(s.more) - ((s.more || {})['p.leave_wages'] || 0);
const other = s => (s.advance || 0) + (s.loan || 0) + (s.tds || 0) + s.otherDed + sum(s.cuts);
// [heading, value, add up?, width %]
const COLS = [['SI. No.', (s, i) => i + 1, 0, 3.5], ['Name of Workman', s => `${s.emp.name} (${s.emp.code})`, 0, 11], ['Sl.No in the register of Workmen', () => '', 0, 4.5], ['Designation / Nature of work done', s => s.designation, 0, 8], ['No.of days worked', () => '', 0, 3.8], ['Units of work done', s => s.paidDays, 1, 4],
  ['Daily Rate of wages / Piece Rate', s => (s.rate.type === 'daily' ? s.rate.basic + s.rate.da : ''), 0, 4], ['Basic Wages', s => s.earn.basic, 1, 4.6], ['Dearness Allowance', s => s.earn.da, 1, 4.8], ['Over Time', s => s.ot, 1, 4], ['HRA', s => s.earn.hra, 1, 4], ['Special Allowance', extra, 1, 4.8], ['Leave wages', leave, 1, 3.6],
  ['Total Earnings', s => s.gross, 1, 5], ['PF', s => s.pf.ee, 1, 4], ['ESI', s => s.esi.ee, 1, 3.4], ['Prof. Tax', s => s.pt, 1, 3.8], ['Labour Welfare Fund', s => s.lwf.ee, 1, 3.8], ['Advance / Other Deductions', other, 1, 5], ['Total Deductions', s => s.deductions, 1, 5], ['Net Amount Paid', s => s.net, 1, 4.6], ['Signature / Thumb Impression of Workmen / Bank AC No.', () => '', 0, 5.6], ['Initials of contractor or his representative', () => '', 0, 5.6]];
const WIDE = COLS.reduce((a, c) => a + c[3], 0);
const NOS = [['1', 1], ['2', 1], ['3', 1], ['4', 1], ['5', 1], ['6', 1], ['7', 1], ['8', 1], ['9', 1], ['10', 1], ['11', 3], ['12', 1], ['13', 6], ['14', 1], ['15', 1], ['16', 1]];
const monthName = m => new Date(m + '-15T00:00:00Z').toLocaleDateString('en-IN', { month: 'long', timeZone: 'UTC' }) + ' - ' + m.slice(0, 4);
function bySite(slips) { const g = new Map(); slips.forEach(s => { if (!g.has(s.site.id)) g.set(s.site.id, []); g.get(s.site.id).push(s); });
  g.forEach(l => l.sort((a, b) => String(a.emp.code).localeCompare(String(b.emp.code), 'en', { numeric: true }))); return [...g.values()]; }
const add = (rows, c) => Number(rows.reduce((a, s, i) => a + (Number(c[1](s, i)) || 0), 0).toFixed(2));
const place = s => [s.site.client, s.site.name].filter(Boolean).join(' - ');
const TITLE = ['FORM XVII', '(SEE RULE 78(1) (A) (I) OF THE CONTRACT LABOUR (Central) RULES, 1971)', 'REGISTER OF WAGES'];

function registerPage(slips, run, month) {
  const co = run.settings.company, blank = v => (v === 0 || v === '' ? '' : v), pages = [];
  for (const rows of bySite(slips)) for (let p = 0; p < rows.length; p += PER_PAGE) {
    const part = rows.slice(p, p + PER_PAGE), last = p + PER_PAGE >= rows.length;
    pages.push(`<section><div class="t">${TITLE.map(esc).join('<br>')}${run.status === 'locked' ? '' : '<b class="d">DRAFT</b>'}</div>
<div class="h"><div><b>Name and address of Contractor:</b><span><b>${esc(co.name).toUpperCase()}</b><br>${esc(co.address)}</span></div><div><b>Name and address of establishment in under which Contract is carried on</b></div><div><b>Nature and Location of Work:</b></div><div><b>Name and address of Principal Employer</b><br>${esc(place(rows[0]))}</div></div>
<div class="w"><span><b>Wage Period :</b> Monthly</span><span><b>Salary Details :</b> ${esc(monthName(month))}</span></div>
<table><colgroup>${COLS.map(c => `<col style="width:${(c[3] / WIDE * 100).toFixed(2)}%">`).join('')}</colgroup><thead><tr><th colspan="7"></th><th colspan="7">Amount of Wages Earned</th><th colspan="6">Deductions, if any (indicate nature)</th><th colspan="3"></th></tr><tr>${COLS.map(c => `<th>${esc(c[0])}</th>`).join('')}</tr><tr>${NOS.map(n => `<th colspan="${n[1]}" class="c">(${n[0]})</th>`).join('')}</tr></thead>
<tbody>${part.map((s, i) => `<tr>${COLS.map(c => { const x = c[1](s, p + i), v = c[0].startsWith('Units') ? Number(x).toFixed(2) : x; return `<td class="${typeof v === 'number' || c[2] ? 'n' : ''}">${esc(blank(v))}</td>`; }).join('')}</tr>`).join('')}${last ? `<tr class="s">${COLS.map((c, k) => `<td class="${c[2] ? 'n' : ''}">${k === 1 ? 'Total' : c[2] ? blank(add(rows, c)) : ''}</td>`).join('')}</tr>` : ''}</tbody></table></section>`);
  }
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Wage register ${esc(monthName(month))}</title><style>
*{box-sizing:border-box}body{margin:0;font:9px/1.25 Arial,sans-serif;color:#000;background:#EFEBE4}.bar{padding:12px 16px;background:#12294A;position:sticky;left:0}.bar button{height:44px;padding:0 18px;border:0;border-radius:8px;background:#C0272D;color:#fff;font:600 15px Arial;cursor:pointer}
section{background:#fff;width:283mm;min-height:196mm;margin:12px auto;padding:5mm;break-after:page}.t{text-align:center;font-weight:700;font-size:10px;line-height:1.5;position:relative}.d{position:absolute;right:0;top:0;border:2px solid;padding:2px 8px;color:#9E1E23}
.h{display:grid;grid-template-columns:1.1fr 1fr;gap:6px 16px;margin-top:4px}.h span{display:inline-block;margin-left:8px;vertical-align:top;max-width:62%}.w{display:flex;justify-content:center;gap:70px;margin:12px 0 4px}
table{width:calc(100% - 2px);border-collapse:collapse;table-layout:fixed}th,td{border:1px solid #000;padding:2px 3px;vertical-align:top;text-align:left;overflow-wrap:break-word}th{font-weight:400;font-size:7.5px;padding:2px}.c{text-align:center}tbody td{height:12.5mm;border-width:1px 0}tbody td:first-child{border-left-width:1px;text-align:center}tbody td:last-child{border-right-width:1px}.n{text-align:right}.s td{font-weight:700;height:8mm;vertical-align:middle}
@media print{@page{size:A4 landscape;margin:6mm}body{background:#fff}.bar{display:none}section{margin:0;padding:0;width:auto;min-height:0}section:last-child{break-after:auto}}</style></head><body><div class="bar"><button onclick="print()">Print or save as PDF</button></div>${pages.join('')}</body></html>`;
}
async function registerExcel(slips, run, month) {
  const wb = new ExcelJS.Workbook(), co = run.settings.company, seen = new Set();
  for (const rows of bySite(slips)) {
    let name = `${rows[0].site.code} ${rows[0].site.name}`.replace(/[\\/*?:[\]]/g, ' ').slice(0, 31); if (seen.has(name)) name = String(rows[0].site.id); seen.add(name);
    const ws = wb.addWorksheet(name, { pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
    [...TITLE, `Contractor: ${co.name}, ${co.address}`, `Principal Employer: ${place(rows[0])}`, `Wage Period: Monthly     Salary Details: ${monthName(month)}${run.status === 'locked' ? '' : '     DRAFT'}`].forEach((t, i) => { ws.addRow([t]).font = { bold: i < 3 }; });
    const h = ws.addRow(COLS.map(c => c[0])); h.font = { bold: true }; h.alignment = { wrapText: true, vertical: 'top' };
    rows.forEach((s, i) => ws.addRow(COLS.map(c => c[1](s, i)))); ws.addRow(COLS.map((c, k) => (k === 1 ? 'Total' : c[2] ? add(rows, c) : ''))).font = { bold: true };
    COLS.forEach((c, i) => { ws.getColumn(i + 1).width = i === 1 ? 32 : i === 3 ? 18 : 11; }); ws.views = [{ state: 'frozen', ySplit: h.number, xSplit: 2 }]; ws.pageSetup.printTitlesRow = `${h.number}:${h.number}`;
  }
  return buffer(wb);
}
module.exports = { registerPage, registerExcel };
