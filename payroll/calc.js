// Payroll arithmetic. No database or web code here, so it can be tested alone.
// Money is worked out in whole rupees, component by component, so registers,
// payslips and statutory files always add up to the same totals.
const { BENEFIT_SETTINGS, TAX_YEARS, bonusWages, monthlyTds, taxYear } = require('./benefits');
const { recoverLoans } = require('./checks');
const heads = require('./heads');
const COMPONENTS = ['basic', 'da', 'hra', 'conveyance', 'washing', 'special'];
const LABELS = { basic: 'Basic', da: 'DA', hra: 'HRA', conveyance: 'Conveyance', washing: 'Washing allowance', special: 'Special allowance' };

const DEFAULT_SETTINGS = {
  company: { name: 'KHFM Hospitality & Facility Management Services Limited', address: '01 Nirma Plaza, Makhwana Road, Marol Naka, Andheri East, Mumbai - 400059', employer: '', owner: '', lin: '', pan: '', tan: '', pfCode: '', esicCode: '' },
  bank: { debitAccount: '', debitBranch: '', separator: '#' }, // KHFM's own SBI account, for the payment file
  ot: { multiplier: 2, hoursPerDay: 8 },
  // Components left out of "wages" (Code on Wages). If everything left out is
  // more than excludedCapPct of total pay, the excess is added back to wages.
  wages: { excluded: ['hra', 'conveyance', 'washing', ...heads.NOT_WAGES], excludedCapPct: 50 },
  pf: { ceiling: 25000, eePct: 12, erPct: 12, epsPct: 8.33, edliPct: 0.5, adminPct: 0.5, adminMin: 500, epsMaxAge: 58 },
  esi: { ceiling: 21000, ceilingDisabled: 25000, eePct: 0.75, erPct: 3.25, dailyExempt: 176 },
  // Monthly gross above "above" pays "amount" ("feb" in February).
  pt: [
    { state: 'Maharashtra', gender: 'M', above: 7500, amount: 175, feb: 175 },
    { state: 'Maharashtra', gender: 'M', above: 10000, amount: 200, feb: 300 },
    { state: 'Maharashtra', gender: 'F', above: 25000, amount: 200, feb: 300 },
    { state: 'Andhra Pradesh', gender: 'A', above: 15000, amount: 150, feb: 150 },
    { state: 'Andhra Pradesh', gender: 'A', above: 20000, amount: 200, feb: 200 },
    { state: 'Telangana', gender: 'A', above: 15000, amount: 150, feb: 150 },
    { state: 'Telangana', gender: 'A', above: 20000, amount: 200, feb: 200 },
  ],
  lwf: [{ state: 'Maharashtra', months: '6,12', employee: 25, employer: 75 }],
  ...BENEFIT_SETTINGS,
};

const num = v => Number(v) || 0;
const clean = v => Number(num(v).toFixed(4));       // removes floating point dust
const rupee = v => Math.round(clean(v));             // nearest rupee
const rupeeUp = v => Math.ceil(clean(v));            // next higher rupee (ESIC)
const pct = (amount, p) => amount * p / 100;

function daysInMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}
const monthEnd = month => `${month}-${String(daysInMonth(month)).padStart(2, '0')}`;
function ageAt(dob, date) {
  if (!dob) return null;
  let a = Number(date.slice(0, 4)) - Number(dob.slice(0, 4));
  if (date.slice(5) < dob.slice(5)) a--;
  return a;
}
// First month of the ESIC contribution period (Apr-Sep, Oct-Mar).
function esiPeriodStart(month) {
  const [y, m] = month.split('-').map(Number);
  if (m >= 4 && m <= 9) return `${y}-04`;
  return m >= 10 ? `${y}-10` : `${y - 1}-10`;
}

function codeWages(parts, other, settings) {
  const total = heads.sum(parts) + other;
  const left = settings.wages.excluded.reduce((a, k) => a + num(parts[k]), 0) + other;
  const cap = pct(total, settings.wages.excludedCapPct);
  return total - left + Math.max(0, left - cap);
}

function profTax(state, gender, gross, month, settings, exempt) {
  if (exempt) return 0;
  const rows = settings.pt.filter(r => r.state === state && (r.gender === 'A' || r.gender === gender) && gross > num(r.above));
  if (!rows.length) return 0;
  const top = rows.reduce((a, b) => (num(b.above) > num(a.above) ? b : a));
  return num(month.endsWith('-02') ? top.feb : top.amount);
}

// emp, rate, site, att: rows as stored. esiContinuing: was covered earlier in
// this ESIC contribution period. taxPast: pay and tax so far this tax year.
// leaveBalance: earned leave available for this month (null = not tracked yet).
function computeSlip({ emp, rate, site, att, settings, month, esiContinuing = false, taxPast = {}, leaveBalance = null, loans = [] }) {
  const warnings = [], errors = [];
  const calDays = daysInMonth(month);
  const basis = site.day_basis === 'calendar' ? calDays : 26;
  const daily = rate.rate_type === 'daily';
  const leaveTaken = num(att.earned_leave), encashDays = num(att.encash_days);
  const paidDays = num(att.days) + num(att.paid_leave) + leaveTaken;
  const factor = daily ? paidDays : paidDays / basis;
  if (paidDays > calDays) errors.push(`Paid days (${paidDays}) are more than the ${calDays} days in the month`);

  const earn = {}, full = {};
  COMPONENTS.forEach(k => {
    earn[k] = rupee(num(rate[k]) * factor);
    full[k] = num(rate[k]) * (daily ? 26 : 1);
  });
  // The other Maxus pay heads: a fixed rate for the post, plus any amount typed for the month.
  const rx = rate.extra || {}, ax = att.extra || {}, more = {}, moreFull = {}, cuts = {};
  new Set([...Object.keys(rx), ...Object.keys(ax)]).forEach(k => {
    if (!heads.isHead(k)) return;
    if (k.startsWith('d.')) { const v = rupee(ax[k]); if (v) cuts[k] = v; return; }
    const v = rupee(num(rx[k]) * factor) + rupee(ax[k]); if (v) more[k] = v;
    if (num(rx[k])) moreFull[k] = num(rx[k]) * (daily ? 26 : 1);
  });
  const fullWages = codeWages({ ...full, ...moreFull }, 0, settings);
  const otHours = num(att.ot_hours);
  const otRate = num(rate.ot_rate) || clean(fullWages / 26 / settings.ot.hoursPerDay * settings.ot.multiplier);
  // Extra duties counted in days: their own rate, or the hourly rule for a full day.
  const otDays = num(att.ot_days), otDayRate = num(rate.ot_day_rate) || otRate * settings.ot.hoursPerDay;
  const ot = rupee(otHours * otRate + otDays * otDayRate);
  const otherEarn = rupee(att.other_earning);
  // Leave encashment is a day's wages for each day and is not PF/ESIC wages.
  const encash = rupee(fullWages / 26 * encashDays);
  const basic = heads.sum(earn) + heads.sum(more) + otherEarn;
  const minWage = num(rate.min_wage), share = daily ? paidDays / 26 : factor;
  // Bonus paid with each month's salary, where the site works that way.
  const parts = { ...earn, ...more, special: earn.special + otherEarn };
  const before = rupee(codeWages(parts, ot, settings));
  const bonusBase = bonusWages(before, fullWages, minWage, share, settings.bonus);
  // A bonus typed in the rate or the month is used as it is, not added to the yearly rule.
  const typedBonus = num(more['p.bonus']) + num(more['p.bonus_variable']);
  const autoBonus = site.bonus_mode === 'monthly' && !typedBonus ? rupee(bonusBase * settings.bonus.pct / 100) : 0, bonus = autoBonus + typedBonus;
  const gross = basic + ot + autoBonus + encash;
  // Other earnings (arrears etc.) count as wages; overtime and bonus do not.
  const wages = rupee(codeWages(parts, ot + autoBonus, settings));
  delete more['p.bonus']; delete more['p.bonus_variable']; // shown once, as Bonus
  if (leaveBalance !== null && leaveTaken + encashDays > Math.max(0, leaveBalance)) warnings.push(`Leave used is more than the leave balance (${Math.max(0, leaveBalance)})`);
  if (minWage && fullWages < minWage) warnings.push(`Wage rate is below the minimum wage set for ${att.designation || 'this designation'}`);

  // Provident fund
  const P = settings.pf;
  const pf = { on: !!emp.pf_applicable, wages: 0, epsWages: 0, edliWages: 0, ee: 0, eps: 0, erEpf: 0, edli: 0, admin: 0 };
  if (pf.on) {
    const capped = Math.min(wages, P.ceiling);
    const age = ageAt(emp.dob, monthEnd(month));
    pf.wages = emp.pf_basis === 'actual' ? wages : capped;
    pf.epsWages = emp.eps_member && !(age !== null && age >= P.epsMaxAge) ? capped : 0;
    pf.edliWages = capped;
    pf.ee = rupee(pct(pf.wages, P.eePct));
    pf.eps = rupee(pct(pf.epsWages, P.epsPct));
    pf.erEpf = rupee(pct(pf.wages, P.erPct)) - pf.eps;
    pf.edli = clean(pct(pf.edliWages, P.edliPct));
    pf.admin = clean(pct(pf.wages, P.adminPct));
    if (wages && !emp.uan) warnings.push('No UAN: left out of the PF file');
  } else if (wages && fullWages <= P.ceiling) warnings.push('PF is switched off but wages are within the PF ceiling');

  // ESIC
  const E = settings.esi;
  const limit = emp.disabled ? E.ceilingDisabled : E.ceiling;
  const covered = emp.esi_mode === 'yes' || (emp.esi_mode !== 'no' && (fullWages <= limit || esiContinuing));
  const esi = { on: covered, wages: 0, ee: 0, er: 0 };
  if (covered) {
    esi.wages = wages;
    esi.er = rupeeUp(pct(wages, E.erPct));
    const perDay = paidDays ? wages / paidDays : 0;
    esi.ee = perDay <= E.dailyExempt ? 0 : rupeeUp(pct(wages, E.eePct));
    if (wages && !emp.esic_no) warnings.push('No ESIC number: left out of the ESIC file');
  } else if (emp.esi_mode === 'no' && wages && fullWages <= limit) warnings.push('ESIC is switched off but wages are within the ESIC ceiling');

  const hasPt = settings.pt.some(r => r.state === site.state), hasLwf = settings.lwf.some(r => r.state === site.state);
  if (!hasPt || !hasLwf) warnings.push(`No ${[!hasPt && 'PT', !hasLwf && 'LWF'].filter(Boolean).join(' or ')} rule set up for ${site.state || 'this site (no state)'}`);
  if (hasPt && !emp.gender) warnings.push('Gender missing: professional tax may be wrong');
  const pt = profTax(site.state, emp.gender, gross, month, settings, emp.disabled);
  const lwf = { ee: 0, er: 0 };
  const L = settings.lwf.find(r => r.state === site.state);
  if (L && gross && String(L.months).split(',').map(Number).includes(Number(month.slice(5))) && !(emp.dol && emp.dol < monthEnd(month))) {
    lwf.ee = num(L.employee); lwf.er = num(L.employer);
  }

  const monthsAfter = emp.dol && emp.dol <= monthEnd(month) ? 0 : (15 - Number(month.slice(5))) % 12; // months left to March
  const tax = monthlyTds({ past: taxPast, gross, pt, monthlyFull: heads.sum(full) + heads.sum(moreFull), monthsAfter, regime: emp.tax_regime === 'old' ? 'old' : 'new', deductions: emp.tax_deductions, pan: emp.pan }, settings.tds);
  if (tax.tds && !emp.pan) warnings.push('PAN missing: income tax taken at the higher rate');
  if (tax.annual && !TAX_YEARS.includes(taxYear(month))) warnings.push('Income tax slabs have not been checked for this tax year');
  if (tax.surcharge) warnings.push('Income above 50 lakh: surcharge is not worked out here');

  const advance = rupee(att.advance), otherDed = rupee(att.other_deduction);
  const beforeLoan = pf.ee + esi.ee + pt + lwf.ee + tax.tds + advance + otherDed + heads.sum(cuts);
  // Loan instalments give way so that all deductions stay within half the pay.
  const back = recoverLoans(loans, gross / 2 - beforeLoan), loan = back.total;
  if (back.short && gross) warnings.push('Loan instalment reduced to keep deductions within half of the salary');
  const deductions = beforeLoan + loan;
  const net = gross - deductions;
  if (net < 0) errors.push('Deductions are more than the salary');
  else if (gross && deductions > gross / 2) warnings.push('Deductions are more than half of the salary: the wage rules allow 50% a month');
  if (!gross) warnings.push('No paid days');
  if (net > 0 && (!emp.bank_account || !emp.ifsc)) warnings.push('No bank details: left out of the bank file');
  if (emp.dol && emp.dol < `${month}-01` && paidDays) errors.push('Left before this month but has attendance');
  if (emp.doj && emp.doj > monthEnd(month) && paidDays) errors.push('Joins after this month but has attendance');

  // Days without wages, for the PF file (whole days only).
  const unpaidBasis = daily || basis === 26 ? 26 : calDays;
  const ncp = paidDays ? Math.max(0, Math.floor(unpaidBasis - paidDays)) : calDays;

  // What this person adds to the client's bill, before service charge and GST.
  const employerCost = gross + pf.eps + pf.erEpf + pf.edli + pf.admin + esi.er + lwf.er;
  const bill = site.bill_mode === 'cost' ? clean(employerCost)
    : clean(num(rate.bill_rate) * factor + (otHours + otDays * settings.ot.hoursPerDay) * num(rate.bill_ot_rate));

  return { present: num(att.days), holidays: num(att.paid_leave), leaveTaken, encashDays, encash, bonus, bonusBase, minWage, fullWages, tds: tax.tds, tax, marks: att.marks || null,
    rate: { type: rate.rate_type || 'monthly', ...Object.fromEntries(COMPONENTS.map(k => [k, num(rate[k])])), extra: rx }, more, cuts, paidDays, basis, otHours, otRate, otDays, otDayRate: clean(otDayRate), earn, ot, otherEarn, gross, wages, pf, esi, pt, lwf, advance, loan, loanParts: back.parts, otherDed, deductions, net, ncp, employerCost: clean(employerCost), bill, warnings, errors };
}

module.exports = { COMPONENTS, LABELS, DEFAULT_SETTINGS, computeSlip, codeWages, profTax, daysInMonth, monthEnd, esiPeriodStart, rupee };
