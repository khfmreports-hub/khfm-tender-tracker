// Works out one person's month. No database or web code here, so the rules
// can be tested on their own (npm test).
const { FIXED, EARNINGS, DEDUCTIONS, PROVISIONS } = require('./columns');

// PF wage ceiling, by start date. Add a line when the law changes; never edit
// an old one, because past months must keep giving the same answer.
const PF_CEILING = [
  { from: '2014-09-01', limit: 15000 },
  { from: '2026-09-17', limit: 25000 },
];
const PF_RATE = 0.12, PF_COMPANY_RATE = 0.13, ESI_RATE = 0.0075, ESI_COMPANY_RATE = 0.0325;

const fix = n => Number(n.toFixed(6));              // hides 0.1 + 0.2 noise before rounding
const round = n => Math.floor(fix(n) + 0.5);
const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
const RATE_OF = c => 'FIXED_' + c;

// If the ceiling changes inside this month, returns both limits and the day.
function ceilingFor(month) {
  const first = month + '-01', last = month + '-31';
  const before = PF_CEILING.filter(c => c.from <= first).pop() || PF_CEILING[0];
  const change = PF_CEILING.find(c => c.from > first && c.from <= last);
  return change
    ? { split: true, day: Number(change.from.slice(8)), limit1: before.limit, limit2: change.limit }
    : { split: false, limit1: before.limit, limit2: before.limit };
}

/* person: {
     info:   { FULLNAME, EMPCODE, SITEDIVISIONDAYS ... }   copied to the sheet as they are
     rates:  { BASIC: 661, 'LEAVE WITH WAGES': 1657 }
     basis:  { 'LEAVE WITH WAGES': 'month' }               default is per day
     days1, days2: days worked (days2 = from the day the PF ceiling changed, split months only)
     typed:  { 'OTHER ALLOWANCE V': 1500, PT: 200 }        amounts entered by hand
     esi:    true if ESI applies to this person }
   site: { pfOn: ['BASIC', ...], esiOn: ['BASIC'] } */
function calculate(person, site, month) {
  const out = { ...(person.info || {}) };
  const rates = person.rates || {}, basis = person.basis || {}, typed = person.typed || {};
  const cap = ceilingFor(month);
  const d1 = num(person.days1), d2 = cap.split ? num(person.days2) : 0, days = d1 + d2;
  const monthDays = num(out.SITEDIVISIONDAYS) || 26;

  let fixedGross = 0;
  for (const f of FIXED) { out[f] = num(rates[f.slice(6)]); fixedGross += out[f]; }
  out.FIXEDGROSS = fix(fixedGross);
  out.NORMALDAYS = days;

  let gross = 0;
  for (const c of EARNINGS) {
    const rate = FIXED.includes(RATE_OF(c)) ? num(rates[c]) : 0;
    const earned = basis[c] === 'month' ? round(rate * Math.min(days / monthDays, 1)) : round(rate * days);
    out[c] = earned + num(typed[c]);
    gross += out[c];
  }
  out['GROSS AMT'] = fix(gross);

  const wages = list => (list || []).reduce((t, c) => t + num(out[c]), 0);
  const pfFull = wages(site.pfOn);
  if (cap.split) {
    const part = (limit, d) => round(Math.min(pfFull, limit) * Math.min(d / monthDays, 1) * PF_RATE);
    out.PF = part(cap.limit1, d1) + part(cap.limit2, d2);
    out['PF WAGES'] = round(out.PF / PF_RATE);
  } else {
    out['PF WAGES'] = Math.min(pfFull, cap.limit1);
    out.PF = round(out['PF WAGES'] * PF_RATE);
  }
  out['PF COMPANY'] = round(out['PF WAGES'] * PF_COMPANY_RATE);

  out['ESI WAGES'] = person.esi ? wages(site.esiOn) : 0;
  out.ESIC = Math.ceil(fix(out['ESI WAGES'] * ESI_RATE)); // staff share goes up to the next rupee
  out['ESIC COMPANY'] = round(out['ESI WAGES'] * ESI_COMPANY_RATE);
  out['LWF COMPANY'] = num(typed['LWF COMPANY']);

  let ded = 0;
  for (const c of DEDUCTIONS) {
    if (c !== 'PF' && c !== 'ESIC') out[c] = num(typed[c]);
    ded += out[c];
  }
  out.TOTALDEDUCTION = fix(ded);
  out.NETPAYABLE = fix(gross - ded);

  let ctc = gross + out['PF COMPANY'] + out['ESIC COMPANY'] + out['LWF COMPANY'];
  for (const c of PROVISIONS) { out[c] = num(typed[c]); ctc += out[c]; }
  out.CTC = fix(ctc);
  return out;
}

module.exports = { calculate, ceilingFor, round, num, PF_CEILING };
