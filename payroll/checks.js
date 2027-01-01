// Small pure rules: daily marks, loan recovery, month-to-month check, due dates.
const num = v => Number(v) || 0;

// ---------- Daily marks ----------
const MARKS = { P: 'Present', HD: 'Half day', A: 'Absent', PL: 'Paid leave', PH: 'Paid holiday', WO: 'Weekly off' };
// Weekly offs are already inside a 26-day rate; on calendar days they are paid.
function countMarks(marks, dayBasis) {
  const t = { days: 0, paid_leave: 0, earned_leave: 0 };
  for (const raw of Object.values(marks || {})) {
    const m = String(raw).toUpperCase();
    if (m === 'P' || m === '1') t.days++;
    else if (m === 'HD' || m === '0.5') t.days += 0.5;
    else if (['PH', 'H', 'CL', 'SL'].includes(m)) t.paid_leave++;
    else if (['PL', 'EL'].includes(m)) t.earned_leave++;
    else if (['WO', 'W', 'OFF'].includes(m) && dayBasis === 'calendar') t.paid_leave++;
  }
  return t;
}
// Days this person was employed in the month but nobody marked.
function unmarked(marks, month, lastDay, doj, dol) {
  let n = 0;
  for (let d = 1; d <= lastDay; d++) {
    const date = `${month}-${String(d).padStart(2, '0')}`;
    if ((!doj || date >= doj) && (!dol || date <= dol) && !(marks || {})[d]) n++;
  }
  return n;
}

// ---------- Loans ----------
// loans: [{ id, due }] oldest first; room: the most that may be taken this month.
function recoverLoans(loans, room) {
  const parts = []; let left = Math.max(0, Math.floor(room)), short = false;
  for (const l of loans || []) {
    const amt = Math.min(num(l.due), left);
    if (amt < num(l.due)) short = true;
    if (amt > 0) { parts.push({ id: l.id, amt }); left -= amt; }
  }
  return { parts, total: parts.reduce((a, p) => a + p.amt, 0), short };
}

// ---------- This month against last month ----------
function compareSlips(cur, prev) {
  const old = new Map(prev.map(s => [s.employee_id, s])), seen = new Set();
  const who = s => ({ employee_id: s.employee_id, name: s.emp.name, code: s.emp.code, site: s.site.name });
  const added = [], gone = [], rate = [], big = [], sum = (l, k) => l.reduce((a, s) => a + s[k], 0);
  for (const s of cur) {
    seen.add(s.employee_id); const p = old.get(s.employee_id);
    if (!p || (!p.gross && s.gross)) { if (s.gross) added.push({ ...who(s), now: s.net }); continue; }
    if (p.gross && !s.gross) { gone.push({ ...who(s), before: p.net }); continue; }
    if (s.fullWages !== p.fullWages) rate.push({ ...who(s), before: p.fullWages, now: s.fullWages });
    const diff = s.net - p.net;
    if (Math.abs(diff) >= 1000 && Math.abs(diff) >= Math.abs(p.net) * 0.2) {
      const why = [s.fullWages !== p.fullWages && 'wage rate changed', s.paidDays !== p.paidDays && `${p.paidDays} days, now ${s.paidDays}`, s.ot !== p.ot && `overtime ₹${p.ot}, now ₹${s.ot}`,
        num(s.advance) + num(s.loan) !== num(p.advance) + num(p.loan) && 'advance or loan', num(s.tds) !== num(p.tds) && 'income tax'].filter(Boolean).join('; ') || 'other pay or deductions';
      big.push({ ...who(s), before: p.net, now: s.net, why });
    }
  }
  for (const p of prev) if (!seen.has(p.employee_id) && p.gross) gone.push({ ...who(p), before: p.net });
  big.sort((a, b) => Math.abs(b.now - b.before) - Math.abs(a.now - a.before));
  const cut = l => ({ count: l.length, rows: l.slice(0, 25) });
  return { net: sum(cur, 'net') - sum(prev, 'net'), people: cur.filter(s => s.gross).length - prev.filter(s => s.gross).length, added: cut(added), gone: cut(gone), rate: cut(rate), big: cut(big) };
}

// ---------- Due dates ----------
const DUES = { salary: 'Pay salaries', tds: 'Income tax (TDS)', pf: 'PF', esic: 'ESIC', pt: 'Professional tax, Maharashtra', pt_ap: 'Professional tax, Andhra Pradesh', pt_ts: 'Professional tax, Telangana', lwf: 'Labour welfare fund, Maharashtra' };
function dueList(month, slips, totals) {
  const [y, m] = month.split('-').map(Number), next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  const add = (f, state = 'Maharashtra') => slips.reduce((a, s) => a + (s.site.state === state ? f(s) : 0), 0);
  return [['salary', '07', totals.net], ['tds', m === 3 ? '30' : '07', totals.tds], ['pf', '15', totals.pfTotal], ['esic', '15', totals.esiTotal], ['pt', '15', add(s => s.pt)], ['pt_ap', '10', add(s => s.pt, 'Andhra Pradesh')], ['pt_ts', '10', add(s => s.pt, 'Telangana')], ['lwf', '15', add(s => s.lwf.ee + s.lwf.er)]]
    .filter(r => r[2] > 0).map(([kind, d, amount]) => ({ kind, date: `${next}-${d}`, amount }));
}
module.exports = { MARKS, DUES, countMarks, unmarked, recoverLoans, compareSlips, dueList };
