// Brings site names from KHFM Report's site master into Payroll, once each.
// KHFM Report has no state, wage rates or staff, so those are added here.
const data = require('./data');
const store = require('../store');
const { pool, fail } = data;
const STATES = ['Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chandigarh', 'Chhattisgarh', 'Delhi', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jammu and Kashmir', 'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Puducherry', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal'];
const CITIES = { Maharashtra: 'mumbai|vashi|thane|pune|nagpur|nashik|nasik|aurangabad|sambhajinagar|kolhapur|solapur|panvel|kalyan|andheri|bandra|powai|belapur|nerul|kharghar|bhiwandi|raigad|ratnagiri', 'Andhra Pradesh': 'tirupati|tirumala|vijayawada|visakhapatnam|vizag|guntur|nellore', Telangana: 'hyderabad|secunderabad|warangal', Karnataka: 'bengaluru|bangalore|mysuru|mysore|hubli|mangalore|mangaluru', 'Tamil Nadu': 'chennai|coimbatore|madurai|trichy|salem', Gujarat: 'ahmedabad|surat|vadodara|baroda|rajkot|gandhinagar|jamnagar|dahej|hazira', Delhi: 'new delhi', 'Uttar Pradesh': 'lucknow|kanpur|noida|varanasi|prayagraj|agra|ghaziabad', Haryana: 'gurgaon|gurugram|faridabad|panipat', Rajasthan: 'jaipur|jodhpur|udaipur|kota', 'Madhya Pradesh': 'bhopal|indore|gwalior|jabalpur', Jharkhand: 'dhanbad|ranchi|jamshedpur|bokaro', Bihar: 'patna|gaya|barauni', 'West Bengal': 'kolkata|howrah|durgapur|siliguri|haldia', Odisha: 'bhubaneswar|cuttack|paradip|paradeep|rourkela', Kerala: 'kochi|cochin|thiruvananthapuram|kozhikode', Chhattisgarh: 'raipur|bhilai|bilaspur', Assam: 'guwahati|dibrugarh', Uttarakhand: 'dehradun|haridwar|roorkee', Punjab: 'ludhiana|amritsar|mohali' };
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// A guess from the place name, only when it points to one state.
function guessState(t) {
  t = ` ${norm(t)} `;
  const hit = [...new Set([...STATES.filter(s => t.includes(` ${norm(s)} `)), ...Object.entries(CITIES).filter(([, c]) => new RegExp(` (${c}) `).test(t)).map(([s]) => s)])];
  return hit.length === 1 ? hit[0] : '';
}
const SMALL = new Set(['the', 'and', 'site', 'ltd', 'limited', 'hospital', 'of', 'at', 'for', 'pvt', 'housekeeping', 'services']);
const words = s => norm(s).split(' ').filter(w => w.length > 2 && !SMALL.has(w));
// A payroll site that may be the same place, so nothing is added twice.
function looksLike(name, sites) {
  const a = words(name); if (!a.length) return null;
  return sites.find(s => norm(s.name) === norm(name)) || sites.find(s => { const b = new Set(words(`${s.name} ${s.client || ''}`)), n = a.filter(w => b.has(w)).length; return n && n / a.length >= 0.5; }) || null;
}
async function list() {
  const doc = await store.getDoc('report'), have = (await pool.query('SELECT name, client, report_id FROM pr_sites')).rows, done = new Set(have.map(s => s.report_id).filter(Boolean));
  const all = ((doc && doc.sites) || []).filter(s => s && s.id && String(s.name || '').trim() && s.name !== 'New site');
  return { states: STATES, total: all.length, added: all.filter(s => done.has(String(s.id))).length,
    rows: all.filter(s => !done.has(String(s.id))).map(s => { const m = looksLike(s.name, have); return { id: String(s.id), name: String(s.name).trim(), location: String(s.location || '').trim(), state: guessState(`${s.name} ${s.location || ''}`), same: m ? m.name : null }; }) };
}
async function bring(picked, user) {
  if (!Array.isArray(picked) || !picked.length) throw fail('Tick at least one site.');
  const { rows } = await list(), by = new Map(rows.map(r => [r.id, r]));
  return data.tx(async c => {
    await c.query("SELECT pg_advisory_xact_lock(hashtext('payroll-sites'))");
    let n = Number((await c.query("SELECT coalesce(max(substr(code, 2)::int), 0) AS n FROM pr_sites WHERE code ~ '^S[0-9]{1,6}$'")).rows[0].n), count = 0;
    for (const p of picked) {
      const r = by.get(String(p.id)); if (!r) throw fail('The list has changed. Open it again.');
      if (!STATES.includes(p.state)) throw fail(`${r.name}: choose the state.`);
      if ((await c.query('SELECT 1 FROM pr_sites WHERE report_id = $1', [r.id])).rows[0]) continue;
      const s = await data.saveSite({ code: 'S' + String(++n).padStart(3, '0'), name: r.name, state: p.state }, null, c);
      await c.query('UPDATE pr_sites SET report_id = $2 WHERE id = $1', [s.id, r.id]); count++;
    }
    await data.audit(user, `Added ${count} site(s) from KHFM Report`, c);
    return { count };
  });
}
module.exports = { list, bring, guessState, looksLike };
