// Every pay and deduction column Maxus has, beyond Basic, DA, HRA, Conveyance,
// Washing and Special allowance. A head shows on screens and sheets only where
// it is used. [key, name, counts as wages for PF and ESIC?, other headings]
const PAY = [
  ['other_allowance', 'Other allowance', 1], ['other_allowance_v', 'Other allowance V', 1, ['otherallowance5']],
  ['transport', 'Transport allowance', 0], ['travelling', 'Travelling allowance', 0], ['fair_wages', 'Fair wages', 1], ['per_day_50', 'Per day Rs 50 allowance', 1, ['perdayrs50allow']],
  ['cca', 'CCA', 1, ['citycompensatoryallowance']], ['leave_wages', 'Leave with wages', 0, ['leavewages', 'lvwages']], ['bonus', 'Bonus', 0], ['bonus_variable', 'Bonus variable', 0], ['ex_gratia', 'Ex-gratia', 0],
  ['education', 'Educational allowance', 1, ['educationallowance']], ['medical', 'Medical allowance', 1], ['meal', 'Meal allowance', 1, ['meal']], ['food', 'Food allowance', 1, ['foodallowance1']],
  ['site', 'Site allowance', 1], ['performance', 'Performance allowance', 1], ['management', 'Management allowance', 1], ['relieving', 'Relieving charges', 1], ['mobile', 'Mobile allowance', 1],
  ['arms', 'Arms allowance', 1], ['experience', 'Experience allowance', 1], ['risk', 'Risk allowance', 1], ['incentive', 'Incentive allowance', 1, ['incentive']], ['additional', 'Additional allowance', 1],
  ['work', 'Work allowance', 1], ['driver', 'Driver allowance', 1, ['driveralw']], ['fuel', 'Fuel allowance', 1], ['npcil', 'NPCIL special allowance', 1, ['npcilsplalw']], ['self_cert', 'Self certification', 1], ['fixed_comp', 'Fixed comp', 1],
  ['holiday_pay', 'Paid holiday pay', 1], ['national_pay', 'National / festival holiday pay', 1, ['nationalfestivalholiday']], ['spl_holiday_pay', 'Special paid holiday variable', 1, ['splpaidholidayvariable']], ['leave_pay', 'Paid leave pay', 1], ['weekly_off_pay', 'Weekly off pay', 1],
  ['basic_da_arrears', 'Basic DA arrears', 1], ['other_arrears', 'Other arrears', 1, ['arrears']], ['extra_ot', 'Extra OT amount', 0, ['extraot']],
  ['gratuity', 'Gratuity', 0], ['ltc', 'LTC', 0], ['lta', 'LTA', 0], ['attire', 'Attire', 0], ['uniform_cost', 'Uniform cost', 0], ['admin_fund', 'Admin fund', 1],
  ['vehicle_reimb', 'Vehicle reimbursement', 0, ['vehiclereimb']], ['mobile_reimb', 'Mobile reimbursement', 0, ['mobilereimb']], ['fuel_reimb', 'Fuel reimbursement', 0, ['fuelreimb']],
].map(([key, name, counts, also = []]) => ({ key, name, counts: !!counts, also }));
const CUT = [
  ['food', 'Food deduction'], ['mess', 'Mess deduction'], ['meal', 'Meal deduction'], ['food_charges', 'Food charges'], ['room_rent', 'Room rent', ['roomrentdeduction']], ['uniform', 'Uniform deduction', ['uniform']],
  ['mobile', 'Mobile deduction'], ['medical', 'Medical deduction'], ['professional', 'Professional fees'], ['penalty', 'Penalty'], ['fine', 'Fine'], ['admin', 'Admin charges'], ['statutory', 'Statutory provision', ['statprovision']],
  ['police', 'Police verification'], ['training', 'Training verification'], ['medical_check', 'Medical verification'], ['other_amount', 'Other deduction amount'],
].map(([key, name, also = []]) => ({ key, name, also }));

const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
// Heads are stored together as { "p.bonus": 100, "d.food": 200 }.
const ALL = [...PAY.map(h => ({ ...h, id: 'p.' + h.key })), ...CUT.map(h => ({ ...h, id: 'd.' + h.key, cut: true }))];
const BY_ID = new Map(ALL.map(h => [h.id, h])), BY_NAME = new Map();
ALL.forEach(h => [norm(h.name), ...h.also].forEach(x => BY_NAME.set(x, h.id)));
const NOT_WAGES = PAY.filter(h => !h.counts).map(h => 'p.' + h.key);
const idOf = heading => BY_NAME.get(norm(heading)) || null;
const nameOf = id => (BY_ID.get(id) || { name: id }).name;
const isHead = k => BY_ID.has(k);
const sum = o => Object.values(o || {}).reduce((a, v) => a + (Number(v) || 0), 0);
const inOrder = ids => ALL.filter(h => ids.has(h.id)).map(h => h.id);
// Heads found in a list of stored objects, in the usual order.
const used = list => { const s = new Set(); list.forEach(o => Object.entries(o || {}).forEach(([k, v]) => { if (Number(v)) s.add(k); })); return inOrder(s); };

module.exports = { ALL, NOT_WAGES, idOf, nameOf, isHead, sum, used, inOrder };
