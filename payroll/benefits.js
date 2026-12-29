// Bonus, leave, gratuity and income tax arithmetic. No database code here.
const num = v => Number(v) || 0;
const clean = v => Number(num(v).toFixed(4));
const rupee = v => Math.round(clean(v));

const BENEFIT_SETTINGS = {
  // Code on Wages: wages up to "ceiling" qualify; bonus is worked out on wages
  // up to "base" or the minimum wage, whichever is higher.
  bonus: { ceiling: 21000, base: 7000, pct: 8.33, minDays: 30, minAmount: 100, prorateCap: 0 },
  // OSH Code s.32: a day's leave for every "daysPer" worked, after "minDays".
  leave: { daysPer: 20, minDays: 180, carry: 30 },
  gratuity: { days: 15, divisor: 26, minYears: 5, fixedMinYears: 1, cap: 2000000 },
  tds: { on: 1, noPanPct: 20 },
};

// ---------- Bonus ----------
// The part of a month's wages that counts for bonus (0 if over the ceiling).
function bonusWages(wages, fullWages, minWage, share, B) {
  if (fullWages > B.ceiling) return 0;
  const cap = Math.max(B.base, num(minWage)) * (B.prorateCap ? Math.min(1, share) : 1);
  return rupee(Math.min(wages, cap));
}
function yearlyBonus({ wages, days, paid = 0 }, B) {
  if (days < B.minDays || !wages) return { eligible: false, bonus: 0, due: 0 };
  const bonus = Math.max(B.minAmount, rupee(wages * B.pct / 100));
  return { eligible: true, bonus, due: Math.max(0, bonus - paid) };
}

// ---------- Leave ----------
// opening: balance and days worked this calendar year before this app started.
// years: { '2027': { worked, taken, encashed } } from payroll here.
function leaveLedger(opening, years, upTo, L) {
  const o = opening || {}, first = Math.min(...[o.year || upTo, ...Object.keys(years).map(Number)]);
  let balance = num(o.balance), row = null;
  for (let y = first; y <= upTo; y++) {
    const d = years[y] || {}, before = y === o.year ? num(o.worked) : 0, beforeQ = before + (y === o.year ? num(o.taken) : 0);
    const worked = before + num(d.worked), qualifying = beforeQ + num(d.worked) + num(d.taken);
    // Leave already earned before the start is inside the opening balance.
    const credited = beforeQ >= L.minDays ? Math.floor(before / L.daysPer) : 0;
    const earned = qualifying >= L.minDays ? Math.floor(worked / L.daysPer) - credited : 0;
    const start = balance;
    balance = clean(balance + earned - num(d.taken) - num(d.encashed));
    row = { year: y, opening: start, worked, qualifies: qualifying >= L.minDays, earned, taken: num(d.taken), encashed: num(d.encashed), balance, excess: Math.max(0, clean(balance - L.carry)) };
    if (y < upTo) balance = Math.min(balance, L.carry); // the excess is paid out, not carried
  }
  return row;
}

// ---------- Gratuity ----------
const utc = s => new Date(s + 'T00:00:00Z');
// Completed years, months and days between two dates, last day included.
function service(doj, end) {
  const a = utc(doj), b = new Date(utc(end).getTime() + 86400000);
  let y = b.getUTCFullYear() - a.getUTCFullYear(), m = b.getUTCMonth() - a.getUTCMonth(), d = b.getUTCDate() - a.getUTCDate();
  if (d < 0) { m--; d += new Date(Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), 0)).getUTCDate(); }
  if (m < 0) { y--; m += 12; }
  return { years: y, months: m, days: d };
}
// reason: how the person left, or null for someone still working.
function gratuity({ doj, end, wages, type, reason }, G) {
  if (!doj || end < doj) return { eligible: false, amount: 0, note: 'Date of joining missing' };
  const s = service(doj, end), exact = s.years + s.months / 12 + s.days / 365, fixed = type === 'fixed';
  if (reason === 'dismissed') return { service: s, eligible: false, amount: 0, note: 'Dismissed: decide by hand' };
  const noMinimum = reason === 'death' || reason === 'disablement', fixedDone = fixed && (!reason || reason === 'contract ended');
  const need = fixedDone ? G.fixedMinYears : G.minYears, eligible = noMinimum || s.years >= need;
  // Part of a year above six months counts as a year; fixed-term is pro rata.
  const counted = fixedDone ? exact : s.years + (s.months > 6 || (s.months === 6 && s.days > 0) ? 1 : 0);
  let note = '';
  if (!eligible && !fixed && s.years === G.minYears - 1 && s.months >= 6) note = 'Near 5 years: check days worked in the last year';
  if (fixed && reason === 'resigned' && !eligible && s.years >= G.fixedMinYears) note = 'Fixed-term, left early: check with your consultant';
  return { service: s, counted: clean(counted), eligible, amount: Math.min(G.cap, rupee(wages * G.days / G.divisor * counted)), note };
}

// ---------- Income tax on salary (Income-tax Act 2025, s.392) ----------
const REGIMES = {
  new: { standard: 75000, slabs: [[400000, 0], [800000, 5], [1200000, 10], [1600000, 15], [2000000, 20], [2400000, 25], [Infinity, 30]], rebateTo: 1200000, relief: true },
  old: { standard: 50000, slabs: [[250000, 0], [500000, 5], [1000000, 20], [Infinity, 30]], rebateTo: 500000, relief: false },
};
const TAX_YEARS = [2026]; // tax years (April start) these slabs were checked for
const SURCHARGE_FROM = 5000000;
const taxYear = month => Number(month.slice(0, 4)) - (Number(month.slice(5)) < 4 ? 1 : 0);
function annualTax(income, { regime = 'new', deductions = 0, pt = 0 } = {}) {
  const R = REGIMES[regime], taxable = Math.max(0, income - R.standard - (regime === 'old' ? num(deductions) + num(pt) : 0));
  let tax = 0, from = 0;
  for (const [to, rate] of R.slabs) { if (taxable > from) tax += (Math.min(taxable, to) - from) * rate / 100; from = to; }
  if (taxable <= R.rebateTo) tax = 0;
  else if (R.relief) tax = Math.min(tax, taxable - R.rebateTo);
  return { taxable, tax: rupee(tax * 1.04) };
}
// past: income/tax/pt already paid this tax year. monthlyFull: usual salary.
function monthlyTds({ past, gross, pt, monthlyFull, monthsAfter, regime, deductions, pan }, T) {
  if (!Number(T.on) || !gross) return { tds: 0, income: 0, annual: 0 };
  const income = num(past.income) + gross + monthlyFull * monthsAfter;
  const { tax, taxable } = annualTax(income, { regime, deductions, pt: num(past.pt) + pt * (monthsAfter + 1) });
  let tds = rupee(Math.max(0, tax - num(past.tax)) / (monthsAfter + 1));
  if (tax && !pan) tds = Math.max(tds, rupee(gross * T.noPanPct / 100));
  return { tds, income, taxable, annual: tax, surcharge: taxable > SURCHARGE_FROM };
}
module.exports = { BENEFIT_SETTINGS, TAX_YEARS, bonusWages, yearlyBonus, leaveLedger, service, gratuity, annualTax, monthlyTds, taxYear };
