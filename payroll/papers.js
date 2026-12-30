// Staff papers filled from the employee's details: ID card, bio-data with the
// joining declaration, and the gratuity nomination. Only HTML here, no database.
//   PF: the 2026 scheme has no Form 11 or Form 2; the particulars are kept on a
//   declaration and the worker nominates on the EPFO website.
//   Gratuity: Form XI (rule 71) in Maharashtra, Form III (rule 32) under the
//   central rules. Both replaced Form F in 2026.
const { esc } = require('./payslip');
const dmy = s => (s ? s.split('-').reverse().join('/') : '');
const SEX = { M: 'Male', F: 'Female' };
const pic = (e, kind) => { const f = (e.files || []).find(x => x.kind === kind); return f ? `/payroll/api/files/${f.id}` : ''; };
const row = (l, v) => `<tr><th>${l}</th><td>${v ? esc(v) : ''}</td></tr>`;
const age = (dob, on) => { if (!dob) return ''; let a = on.slice(0, 4) - dob.slice(0, 4); if (on.slice(5) < dob.slice(5)) a--; return a; };

function idCard(e, co) {
  const photo = pic(e, 'photo');
  return `<div class="pair"><div class="card"><div class="top"><img src="/logo.gif" alt="KHFM"></div><div class="who"><div class="ph">${photo ? `<img src="${photo}" alt="">` : 'Photo'}</div><div><b>${esc(e.name)}</b><span>${esc(e.designation || '')}</span><dl><dt>Code</dt><dd>${esc(e.code)}</dd><dt>Site</dt><dd>${esc(e.site_name || '')}</dd></dl></div></div></div>
<div class="card back"><dl><dt>Joined</dt><dd>${dmy(e.doj)}</dd><dt>Phone</dt><dd>${esc(e.phone || '')}</dd><dt>Address</dt><dd>${esc(e.address || '')}</dd></dl><p>If found, return to ${esc(co.name)}, ${esc(co.address)}</p><div class="s">Authorised signature</div></div></div>`;
}
function bio(e, co) {
  const photo = pic(e, 'photo'), sig = pic(e, 'signature');
  return `<section><div class="head"><div><h1>${esc(co.name)}</h1><p>${esc(co.address)}</p><h2>Employee bio-data and joining declaration</h2></div><div class="ph">${photo ? `<img src="${photo}" alt="">` : 'Photo'}</div></div>
<table>${[['Employee code', e.code], ['Name', e.name], ["Father's or husband's name", e.father_name], ['Date of birth', dmy(e.dob)], ['Sex', SEX[e.gender]], ['Site', e.site_name], ['Designation', e.designation], ['Date of joining', dmy(e.doj)], ['Mobile number', e.phone], ['Present address', e.address], ['Permanent address', e.permanent_address], ['Place of birth', e.birth_place], ['Education', e.education], ['Identification mark', e.id_mark], ['Family members', e.family], ['Nominee', [e.nominee, e.nominee_relation].filter(Boolean).join(', ')]].map(r => row(...r)).join('')}</table>
<h2>For provident fund and salary</h2><table>${[['UAN', e.uan], ['Aadhaar number', e.id_last4 ? 'XXXX XXXX ' + e.id_last4 : ''], ['PAN', e.pan], ['Bank account', e.bank_account], ['IFSC', e.ifsc], ['ESIC number', e.esic_no]].map(r => row(...r)).join('')}<tr><th>Member of PF or pension before joining?</th><td>☐ Yes &nbsp; ☐ No &nbsp; If yes, last employer and leaving date:</td></tr></table>
<p>I declare that these details are true. I will tell the company if anything changes. I understand that I must make my PF nomination myself on the EPFO website, using my UAN.</p>
<div class="sig"><div>Date and place</div><div>${sig ? `<img src="${sig}" alt="">` : ''}Signature or thumb impression of employee</div><div>For ${esc(co.name)}</div></div></section>`;
}
function nomination(e, co, today) {
  const mh = e.state === 'Maharashtra', one = e.nominee ? `<tr><td>1</td><td>${esc(e.nominee)}</td><td>${esc(e.nominee_relation || '')}</td><td></td><td></td><td></td></tr>` : '';
  const blank = Array.from({ length: one ? 2 : 3 }, (_, i) => `<tr class="t"><td>${i + (one ? 2 : 1)}</td><td></td><td></td><td></td><td></td><td></td></tr>`).join('');
  return `<section class="nom"><div class="mid"><h1>${mh ? 'FORM XI' : 'FORM III'}</h1><p>${mh ? 'Rule 71, Social Security (Maharashtra) Rules, 2026' : 'Rule 32, Social Security (Central) Rules, 2026'}</p><h2>Nomination / Fresh nomination / Change of nomination for gratuity</h2><p>(Strike out what does not apply. Fill two copies.)</p></div>
<table>${[['1. Name of employee in full', e.name], ["2. Father's / Spouse's name", e.father_name], ['3. Date of birth', dmy(e.dob)], ['4. Universal Account Number', e.uan], ['5. Sex', SEX[e.gender]], ['6. Religion', ''], ['7. Unmarried / married / widow / widower', ''], ['8. Department / branch / section', e.site_name], ['9. Post held, with serial number', [e.designation, e.code].filter(Boolean).join(', ')], ['10. Date of appointment', dmy(e.doj)], ['11. Date of superannuation', ''], ['12. Permanent address, with PIN and mobile', [e.permanent_address, e.phone].filter(Boolean).join('. Mobile ')]].map(r => row(...r)).join('')}</table>
<p>To: ${esc(co.name)}, ${esc(co.address)}</p><p>I nominate the persons below to receive the gratuity payable after my death, and any gratuity due to me that is unpaid at my death, in the shares shown.</p>
<table class="nm"><tr><th>No.</th><th>Nominee's full name and address</th><th>Relationship</th><th>Age</th><th>Aadhaar number</th><th>Share</th></tr>${one}${blank}</table>
<ol><li>The persons named are members of my family as defined in section 2(33) of the Code on Social Security, 2020.</li><li>I have no family as defined in that section.</li><li>(a) My father / mother / parents are not dependent on me. (b) My husband's father / mother / parents are not dependent on him.</li><li>I have excluded my husband from my family by a notice to the competent authority.</li><li>This nomination cancels my earlier nomination.</li></ol><p>(Strike out the statements that do not apply.) How the family was acquired, for a fresh nomination: ____________________</p>
<div class="sig"><div>Date and place</div><div>Signature or thumb impression of employee</div></div>
${mh ? '<h2>Witnesses</h2><div class="sig"><div>1. Name, address and signature</div><div>2. Name, address and signature</div></div>' : ''}
<h2>Certificate by the employer</h2><p>The particulars above have been checked and recorded in this establishment. Reference number, if any: __________</p><div class="sig"><div>Date</div><div>Signature, designation and stamp<br>${esc(co.name)}</div></div>
<h2>Received by the employee</h2><p>I have received the second copy of this nomination, certified by the employer.</p><div class="sig"><div>Date</div><div>Signature of employee</div></div></section>`;
}
const KINDS = { id: ['ID cards', idCard], bio: ['Bio-data', bio], nomination: ['Gratuity nomination', nomination] };
const NOTE = { id: 'Print on card, cut and fold or laminate.', bio: 'Check the blanks, then take the signature.', nomination: 'Layout prepared from the 2026 rules. Show one to your labour consultant before using it, especially for sites outside Maharashtra.' };
function papersPage(kind, list, co, today) {
  const [title, one] = KINDS[kind];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>
*{box-sizing:border-box}body{margin:0;font:13px/1.45 Arial,sans-serif;color:#14213A;background:#EFEBE4}.bar{padding:12px 16px;background:#12294A;color:#fff}.bar button{height:44px;padding:0 18px;margin-right:12px;border:0;border-radius:8px;background:#C0272D;color:#fff;font:600 15px Arial;cursor:pointer}
section{background:#fff;max-width:190mm;margin:16px auto;padding:10mm;break-after:page}h1{font-size:17px;margin:0}h2{font-size:14px;margin:10px 0 6px;color:#1B3E6F}p{margin:6px 0}ol{margin:6px 0;padding-left:20px}table{width:100%;border-collapse:collapse}th,td{border:1px solid #999;padding:4px 6px;text-align:left;vertical-align:top;font-weight:400;overflow-wrap:anywhere}section table:not(.nm) th{width:38%;background:#F4F2EE}.nm th{background:#F4F2EE}.t td{height:9mm}
.head{display:flex;justify-content:space-between;gap:12px;margin-bottom:8px}.mid{text-align:center}.ph{width:26mm;height:32mm;flex:none;border:1px solid #999;display:grid;place-items:center;color:#667;overflow:hidden}.ph img{width:100%;height:100%;object-fit:cover}.sig{display:flex;justify-content:space-between;align-items:end;gap:20px;margin-top:34px}.sig>div{border-top:1px solid #999;padding-top:3px;flex:1}.sig img{display:block;height:34px;margin-top:-38px}.nom{font-size:11.5px;line-height:1.35}.nom p{margin:4px 0}.nom h2{margin:7px 0 3px}section.nom th,section.nom td{padding:2px 6px}.nom .t td{height:7mm}.nom .sig{margin-top:26px}.nom ol{margin:4px 0}
.all{display:grid;gap:5mm;padding:8mm;justify-content:center}.pair{display:flex;flex-wrap:wrap;gap:3mm;break-inside:avoid}.card{width:86mm;height:54mm;background:#fff;border:1px dashed #888;border-radius:3mm;overflow:hidden;position:relative}.top{height:14mm;padding:1.5mm 4mm;border-bottom:1.5mm solid #C0272D}.top img{height:100%}.who{display:flex;gap:4mm;padding:3mm 4mm}.who .ph{width:24mm;height:30mm;border-radius:2mm}.who b{display:block;font-size:15px;line-height:1.2}.who span{color:#1B3E6F;font-weight:700}dl{display:grid;grid-template-columns:auto 1fr;gap:1mm 3mm;margin:2mm 0 0;font-size:11px}dt{color:#556}dd{margin:0}.back{padding:4mm;font-size:11px}.back dl{margin:0}.back p{position:absolute;left:4mm;right:4mm;bottom:3mm;margin:0;padding-top:2mm;border-top:1px solid #bbb;font-size:10px}.back .s{position:absolute;right:4mm;bottom:18mm;font-size:10px;color:#556}
@media(max-width:600px){section{padding:16px;margin:0 0 12px}.all{padding:12px}.sig{flex-wrap:wrap}}@media print{@page{size:A4;margin:10mm}body{background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}.bar{display:none}section{margin:0;padding:0;max-width:none}section:last-child{break-after:auto}.all{padding:0}}</style></head><body><div class="bar"><button onclick="print()">Print or save as PDF</button>${NOTE[kind]}</div>${kind === 'id' ? '<div class="all">' : ''}${list.map(e => one(e, co, today)).join('')}${kind === 'id' ? '</div>' : ''}</body></html>`;
}
// What is missing or needs a look, for the staff check workbook.
function gaps(e, esic) {
  const need = [['father_name', 'Father / husband name'], ['gender', 'Gender'], ['dob', 'Date of birth'], ['doj', 'Date of joining'], ['phone', 'Phone'], ...(e.pf_applicable ? [['uan', 'UAN']] : []), ...(esic ? [['esic_no', 'ESIC number']] : []), ['bank_account', 'Bank account'], ['ifsc', 'IFSC']];
  return need.filter(([k]) => !e[k]).map(([k]) => k);
}
module.exports = { papersPage, gaps, age, PAPERS: Object.keys(KINDS) };
