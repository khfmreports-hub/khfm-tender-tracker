// New joiners entered on a phone at the site, checked and approved by the office.
const data = require('./data');
const { pool, fail } = data;
const FIELDS = ['name', 'father_name', 'gender', 'dob', 'doj', 'designation', 'phone', 'address', 'permanent_address', 'birth_place', 'education', 'employment_type', 'skill', 'uan', 'esic_no', 'pan', 'id_last4', 'id_mark',
  'bank_account', 'ifsc', 'nominee', 'nominee_relation', 'family', 'disabled'];
const KINDS = ['photo', 'id_proof', 'bank_proof', 'signature'], MUST = ['photo', 'id_proof', 'signature'];
const mime = b => (b.length > 100 && b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg' : b.length > 100 && b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ? 'image/png' : null);

function clean(raw) {
  const b = {}; FIELDS.forEach(k => { b[k] = raw[k]; });
  const e = data.cleanEmployee({ ...b, code: 'NEW' }), out = {}; FIELDS.forEach(k => { out[k] = e[k]; });
  for (const [k, l] of [['father_name', "Father's or spouse's name"], ['gender', 'Gender'], ['dob', 'Date of birth'], ['doj', 'Date of joining'], ['designation', 'Designation'], ['phone', 'Mobile number'], ['address', 'Address']]) if (!out[k]) throw fail(`${l} is needed`);
  if (!/^[6-9]\d{9}$/.test(out.phone)) throw fail('Mobile number should be 10 digits');
  const eighteen = `${Number(out.dob.slice(0, 4)) + 18}${out.dob.slice(4)}`;
  if (eighteen > out.doj) throw fail('This person is under 18 on the joining date. Speak to the office.');
  if (raw.consent !== true) throw fail('The worker must agree to their details being kept.');
  out.consent_at = new Date().toISOString();
  return out;
}
async function submit({ id, siteId, raw, files, user, sites }) {
  siteId = Number(siteId);
  if (sites && !sites.includes(siteId)) throw fail('Choose one of your sites.');
  const d = clean(raw), pics = KINDS.filter(k => files[k]).map(k => { const type = mime(files[k]); if (!type) throw fail('Photos must be JPG or PNG.'); return [k, type, files[k]]; });
  return data.tx(async c => {
    const { rows: ok } = await c.query('SELECT 1 FROM pr_rates WHERE site_id = $1 AND lower(designation) = lower($2)', [siteId, d.designation]);
    if (!ok[0]) throw fail('Choose a designation from the list for this site.');
    if (id) {
      const { rows } = await c.query("UPDATE pr_joiners SET status = 'pending', site_id = $2, data = $3, note = NULL WHERE id = $1 AND status = 'returned' AND created_by = $4 RETURNING id", [id, siteId, JSON.stringify(d), user.id]);
      if (!rows[0]) throw fail('This entry can no longer be changed.');
    } else id = (await c.query('INSERT INTO pr_joiners (site_id, data, created_by, created_name) VALUES ($1,$2,$3,$4) RETURNING id', [siteId, JSON.stringify(d), user.id, user.name || user.username])).rows[0].id;
    for (const [k, type, buf] of pics) await c.query('INSERT INTO pr_files (joiner_id, kind, mime, data) VALUES ($1,$2,$3,$4) ON CONFLICT (joiner_id, kind) DO UPDATE SET mime = EXCLUDED.mime, data = EXCLUDED.data', [id, k, type, buf]);
    const have = (await c.query('SELECT kind FROM pr_files WHERE joiner_id = $1', [id])).rows.map(r => r.kind), miss = MUST.filter(k => !have.includes(k));
    if (miss.length) throw fail('Still needed: ' + miss.map(k => ({ photo: "worker's photo", id_proof: 'ID proof photo', signature: 'signature' }[k])).join(', '));
    await data.audit(user.username, `New joiner sent: ${d.name}`, c);
    return { id };
  });
}
// The office sees everyone; a site login sees only what it sent, without bank or ID details.
async function list(user, office) {
  const { rows } = await pool.query(`SELECT j.id, j.status, j.note, j.site_id, s.name AS site_name, j.data, j.created_name, j.created_at, e.code FROM pr_joiners j JOIN pr_sites s ON s.id = j.site_id LEFT JOIN pr_employees e ON e.id = j.employee_id
    WHERE ($1::int IS NULL OR j.created_by = $1) ORDER BY (j.status = 'pending') DESC, j.id DESC LIMIT 100`, [office ? null : user.id]);
  return rows.map(r => ({ ...r, data: undefined, name: r.data.name, designation: r.data.designation, doj: r.data.doj, form: !office && r.status === 'returned' ? r.data : undefined }));
}
async function duplicates(d) {
  const { rows } = await pool.query(`SELECT code, name, dol, (uan = $1) AS uan, (esic_no = $2) AS esic, (bank_account = $3) AS bank, (pan = $4) AS pan, (phone = $5) AS phone, (lower(name) = lower($6) AND dob = $7) AS person
    FROM pr_employees WHERE uan = $1 OR esic_no = $2 OR bank_account = $3 OR pan = $4 OR phone = $5 OR (lower(name) = lower($6) AND dob = $7) LIMIT 10`, [d.uan, d.esic_no, d.bank_account, d.pan, d.phone, d.name, d.dob]);
  return rows.map(r => `${r.name} (${r.code}${r.dol ? ', left ' + r.dol : ''}): same ${[['uan', 'UAN'], ['esic', 'ESIC number'], ['bank', 'bank account'], ['pan', 'PAN'], ['phone', 'phone'], ['person', 'name and birth date']].filter(x => r[x[0]]).map(x => x[1]).join(', ')}`);
}
async function get(id) {
  const { rows: [j] } = await pool.query('SELECT j.*, s.name AS site_name FROM pr_joiners j JOIN pr_sites s ON s.id = j.site_id WHERE j.id = $1', [id]);
  if (!j) throw fail('Not found.');
  const { rows: files } = await pool.query('SELECT id, kind FROM pr_files WHERE joiner_id = $1', [id]);
  const { rows: [last] } = await pool.query("SELECT code FROM pr_employees WHERE code ~ '[0-9]{1,9}$' ORDER BY id DESC LIMIT 1");
  let next = ''; // continue the numbering of the newest employee
  if (last) { const [, a, d] = last.code.match(/^(.*?)(\d{1,9})$/), { rows: [m] } = await pool.query("SELECT max(substr(code, $2)::bigint)::text AS m FROM pr_employees WHERE left(code, $3) = $1 AND substr(code, $2) ~ '^[0-9]{1,9}$'", [a, a.length + 1, a.length]); next = a + String(Number(m.m) + 1).padStart(d.length, '0'); }
  return { ...j, files, duplicates: j.status === 'pending' ? await duplicates(j.data) : [], next };
}
async function approve(id, b, user) {
  return data.tx(async c => {
    const { rows: [j] } = await c.query('SELECT * FROM pr_joiners WHERE id = $1 FOR UPDATE', [id]);
    if (!j || j.status !== 'pending') throw fail('This entry has already been dealt with.');
    const dup = await duplicates({ ...j.data, ...b });
    if (dup.length && !b.confirmed) { const e = fail('This may be someone already on your list. Check, then approve again.'); e.details = dup; throw e; }
    const merged = { ...j.data }; FIELDS.forEach(k => { if (k in b) merged[k] = b[k]; });
    const e = await data.saveEmployee({ ...merged, code: b.code, site_id: Number(b.site_id) || j.site_id }, null, c);
    await c.query('UPDATE pr_files SET employee_id = $2 WHERE joiner_id = $1', [id, e.id]);
    await c.query("UPDATE pr_joiners SET status = 'approved', employee_id = $2, decided_by = $3, decided_at = now() WHERE id = $1", [id, e.id, user]);
    await data.audit(user, `Approved new joiner ${e.name} as ${e.code}`, c);
    return { id: e.id, code: e.code };
  });
}
async function sendBack(id, note, reject, user) {
  note = String(note || '').trim().slice(0, 300); if (!note) throw fail('Write what needs to be corrected.');
  const { rows: [j] } = await pool.query("UPDATE pr_joiners SET status = $2, note = $3, decided_by = $4, decided_at = now() WHERE id = $1 AND status = 'pending' RETURNING data", [id, reject ? 'rejected' : 'returned', note, user]);
  if (!j) throw fail('This entry has already been dealt with.');
  if (reject) { // keep only what shows a decision was made
    await pool.query('DELETE FROM pr_files WHERE joiner_id = $1', [id]);
    await pool.query("UPDATE pr_joiners SET data = jsonb_build_object('name', data->'name', 'designation', data->'designation', 'doj', data->'doj') WHERE id = $1", [id]);
  }
  await data.audit(user, `${reject ? 'Rejected' : 'Sent back'} new joiner ${j.data.name}`);
}
module.exports = { FIELDS, KINDS, submit, list, get, approve, sendBack };
