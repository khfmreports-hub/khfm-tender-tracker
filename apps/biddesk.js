// KHFM BidDesk, served at /biddesk: tender analysis with AI.
// The pages in public/biddesk talk to this file through hub-bridge.js.
//   biddesk_docs   tenders, company details, tasks, settings (JSON, one row each)
//   biddesk_files  uploaded company documents
//   biddesk_usage  one row for each use of the AI, with its cost in US dollars
//   biddesk_credit the credit balance an admin typed in; what is left = that, less the use since then
// The AI needs ANTHROPIC_API_KEY in Render > Environment. The key stays on the server.
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const { pool } = require('../db');
const { appGuard } = require('../auth');

const MODELS = ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5'];
const DEFAULT_MODEL = MODELS.includes(process.env.BIDDESK_MODEL) ? process.env.BIDDESK_MODEL : 'claude-sonnet-5-6';
// US dollars for a million tokens, from https://platform.claude.com/docs/en/about-claude/pricing (Dec 2026).
// Claude has no way for a program to read the credit balance, so the Hub works out the use itself.
const PRICE = { 'claude-opus-5-6': { in: 4, write: 5, read: .2, out: 20 }, 'claude-sonnet-5-6': { in: 2, write: 2.5, read: .1, out: 10 }, 'claude-haiku-5-5': { in: .1, write: .125, read: .01, out: .5 } };
const SEARCH_PRICE = .01; // one web search
function costOf(model, u) {
  const p = PRICE[model], long = model === 'claude-haiku-5-5' && u.fresh + u.write + u.read > 100000 ? 5 : 1; // Haiku costs more for long prompts
  return (u.fresh * p.in + u.write * p.write + u.read * p.read + u.output * p.out) * long / 1e6 + u.searches * SEARCH_PRICE;
}
const DAILY_LIMIT = Number(process.env.BIDDESK_DAILY_LIMIT) || 400; // AI requests a day for everyone together
const API_URL = process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com';
const FILE_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg']);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 32 * 1024 * 1024, files: 1 } });

// "tenders/abc" is a document, "tenders" and "tenders/abc/text" are lists.
const PATH = /^[\w.~:@+-]{1,200}(\/[\w.~:@+-]{1,200}){0,7}$/;
const okPath = (p, doc) => typeof p === 'string' && PATH.test(p) && !p.split('/').some(s => s === '.' || s === '..') && p.split('/').length % 2 === (doc ? 0 : 1);
const parentOf = p => p.slice(0, p.lastIndexOf('/'));

async function init() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS biddesk_docs (
      path TEXT PRIMARY KEY,
      parent TEXT NOT NULL,
      data JSONB NOT NULL,
      seq BIGSERIAL,
      updated_by INTEGER,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS biddesk_docs_parent ON biddesk_docs (parent);
    CREATE TABLE IF NOT EXISTS biddesk_files (
      id TEXT PRIMARY KEY,
      mimetype TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      data BYTEA NOT NULL,
      uploaded_by INTEGER,
      uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS biddesk_usage (
      id BIGSERIAL PRIMARY KEY,
      user_id INTEGER,
      model TEXT,
      input_tokens INTEGER,
      output_tokens INTEGER,
      at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS biddesk_usage_at ON biddesk_usage (at);
    ALTER TABLE biddesk_usage ADD COLUMN IF NOT EXISTS cost NUMERIC;
    CREATE TABLE IF NOT EXISTS biddesk_credit (
      id BIGSERIAL PRIMARY KEY,
      amount NUMERIC NOT NULL,
      set_by INTEGER,
      at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  // Use from before costs were kept: full price, as the reused part was not recorded.
  for (const [model, p] of Object.entries(PRICE)) await pool.query('UPDATE biddesk_usage SET cost = (COALESCE(input_tokens, 0) * $2::numeric + COALESCE(output_tokens, 0) * $3::numeric) / 1000000 WHERE cost IS NULL AND model = $1', [model, p.in, p.out]);
}

// Turns the page's request into messages for the Claude API.
function toMessages(input, images, pdf) {
  const list = typeof input === 'string' ? [{ role: 'user', content: input }] : input;
  if (!Array.isArray(list) || !list.length || list.length > 40) return null;
  const out = [];
  for (const m of list) {
    if (!m || !['user', 'assistant'].includes(m.role) || typeof m.content !== 'string' || !m.content.trim()) return null;
    const last = out[out.length - 1];
    if (last && last.role === m.role) last.content[0].text += '\n\n' + m.content;
    else out.push({ role: m.role, content: [{ type: 'text', text: m.content }] });
  }
  if (out[0].role !== 'user' || out[out.length - 1].role !== 'user') return null;
  // The four parts of one analysis share the same long tender text, so let the API reuse it at a lower price.
  const first = out[0].content[0], cut = first.text.indexOf('\n</tender>\n\nReply in this JSON shape');
  if (out.length === 1 && cut > 20000) out[0].content = [{ type: 'text', text: first.text.slice(0, cut + 10), cache_control: { type: 'ephemeral' } }, { type: 'text', text: first.text.slice(cut + 10) }];
  if (out.reduce((n, m) => n + m.content.reduce((k, c) => k + Buffer.byteLength(c.text), 0), 0) > 300 * 1024) return null;
  if (images && images.length) {
    if (images.length > 5 || images.some(i => typeof i !== 'string')) return null;
    out[out.length - 1].content.unshift(...images.map(d => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: d } })));
  }
  if (pdf) {
    if (typeof pdf !== 'string') return null;
    out[out.length - 1].content.unshift({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdf } });
  }
  return out;
}

// One streamed answer. Calls onText with each new piece.
// usage is filled in as the answer arrives, so a stopped answer is counted too.
async function askOnce(body, signal, onText, usage) {
  let r;
  for (let go = 0; ; go++) {
  r = await fetch(API_URL + '/v1/messages', {
    method: 'POST', signal, body: JSON.stringify({ ...body, stream: true }),
    headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
  });
    // New API accounts have low limits a minute, so wait and try again a few times.
    if (![429, 529].includes(r.status) || go >= 4) break;
    const wait = Math.min(60, Number(r.headers.get('retry-after')) || 5 * 2 ** go);
    await r.text().catch(() => '');
    console.log(`BidDesk AI busy (${r.status}), trying again in ${wait}s`);
    await new Promise(done => setTimeout(done, wait * 1000));
    if (signal.aborted) throw { code: 'cancelled' };
  }
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    console.error(`BidDesk AI error ${r.status}: ${t.slice(0, 400)}`);
    const credit = /credit balance|billing/i.test(t);
    throw { code: r.status === 401 || r.status === 403 ? 'bad_key' : credit ? 'no_credit' : r.status === 429 || r.status === 529 ? 'rate_limited' : 'upstream_error' };
  }
  const blocks = [], json = {};
  let stop = null, buf = '';
  const dec = new TextDecoder();
  for await (const chunk of r.body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      let e; try { e = JSON.parse(line.slice(5)); } catch { continue; }
      if (e.type === 'message_start') { const u = e.message.usage || {}; usage.fresh = u.input_tokens || 0; usage.read = u.cache_read_input_tokens || 0; usage.write = u.cache_creation_input_tokens || 0; }
      else if (e.type === 'content_block_start') { blocks[e.index] = { ...e.content_block }; if (e.content_block.type === 'server_tool_use') json[e.index] = ''; }
      else if (e.type === 'content_block_delta') {
        const b = blocks[e.index], d = e.delta; if (!b) continue;
        if (d.type === 'text_delta') { b.text = (b.text || '') + d.text; usage.output += d.text.length / 3.5; onText(d.text); } // a guess until the real count comes at the end
        else if (d.type === 'thinking_delta') b.thinking = (b.thinking || '') + d.thinking;
        else if (d.type === 'signature_delta') b.signature = d.signature;
        else if (d.type === 'input_json_delta' && e.index in json) json[e.index] += d.partial_json;
        else if (d.type === 'citations_delta') (b.citations = b.citations || []).push(d.citation);
      } else if (e.type === 'content_block_stop') { if (e.index in json) { try { blocks[e.index].input = JSON.parse(json[e.index] || '{}'); } catch { /* keep as sent */ } } }
      else if (e.type === 'message_delta') { stop = e.delta.stop_reason || stop; const u = e.usage || {}; if (u.output_tokens) usage.output = u.output_tokens; if (u.input_tokens) usage.fresh = u.input_tokens; if (u.cache_read_input_tokens) usage.read = u.cache_read_input_tokens; if (u.cache_creation_input_tokens) usage.write = u.cache_creation_input_tokens; if (u.server_tool_use) usage.searches = u.server_tool_use.web_search_requests || 0; }
      else if (e.type === 'error') throw { code: e.error && e.error.type === 'overloaded_error' ? 'rate_limited' : 'upstream_error' };
    }
  }
  if (!stop) throw { code: 'upstream_error' };
  return { stop, blocks: blocks.filter(Boolean) };
}

function createBidDeskApp() {
  const router = express.Router();
  const guard = appGuard('biddesk');
  const fail = (res, e) => { console.error(e); res.status(500).json({ code: 'unavailable', error: 'Something went wrong. Try again.' }); };

  // Changes must come from our own pages, not from another site.
  const sameSite = (req, res, next) => {
    const from = req.headers.origin;
    if (req.method !== 'GET' && from) { let host = ''; try { host = new URL(from).host; } catch { /* refused below */ } if (host !== req.headers.host) return res.status(403).json({ code: 'not_granted', error: 'Not allowed.' }); }
    next();
  };
  router.use(guard, sameSite);

  router.get('/api/status', (req, res) => res.json({ ai: !!process.env.ANTHROPIC_API_KEY, user: req.user.name || req.user.username }));

  // ---------- Saved data ----------
  router.get('/api/doc', async (req, res) => {
    if (!okPath(req.query.path, true)) return res.status(400).json({ code: 'invalid_argument' });
    try { const { rows } = await pool.query('SELECT data FROM biddesk_docs WHERE path = $1', [req.query.path]); res.json({ data: rows[0] ? rows[0].data : null }); } catch (e) { fail(res, e); }
  });
  router.get('/api/list', async (req, res) => {
    if (!okPath(req.query.path, false)) return res.status(400).json({ code: 'invalid_argument' });
    try { const { rows } = await pool.query('SELECT path, data FROM biddesk_docs WHERE parent = $1 ORDER BY path COLLATE "C"', [req.query.path]); res.json({ docs: rows.map(r => ({ id: r.path.slice(r.path.lastIndexOf('/') + 1), data: r.data })) }); } catch (e) { fail(res, e); }
  });
  // A short mark for each list. It changes whenever anything in the list does.
  router.get('/api/marks', async (req, res) => {
    const paths = String(req.query.paths || '').split(',').filter(p => okPath(p, false)).slice(0, 20);
    try {
      const { rows } = await pool.query('SELECT parent, COUNT(*)::int AS n, MAX(seq) AS s FROM biddesk_docs WHERE parent = ANY($1) GROUP BY parent', [paths]);
      const out = Object.fromEntries(paths.map(p => [p, '0'])); rows.forEach(r => { out[r.parent] = r.n + ':' + r.s; }); res.json(out);
    } catch (e) { fail(res, e); }
  });
  // full: replace everything. Otherwise only the changed fields are sent, so
  // two people working on different parts of one tender don't undo each other.
  router.put('/api/doc', express.json({ limit: '4mb' }), async (req, res) => {
    const { path: p, data, full, set, unset } = req.body || {}, body = full ? data : set;
    if (!okPath(p, true) || !body || typeof body !== 'object' || Array.isArray(body) || (unset && !(Array.isArray(unset) && unset.every(k => typeof k === 'string')))) return res.status(400).json({ code: 'invalid_argument' });
    // Postgres text can't hold the null character, which some PDFs contain.
    const json = JSON.stringify(body).replace(/(?<!\\)((?:\\\\)*)\\u0000/g, '$1');
    try {
      if (full) await pool.query(`INSERT INTO biddesk_docs (path, parent, data, updated_by) VALUES ($1,$2,$3,$4)
        ON CONFLICT (path) DO UPDATE SET data = EXCLUDED.data, updated_by = EXCLUDED.updated_by, updated_at = now(), seq = nextval(pg_get_serial_sequence('biddesk_docs','seq'))`, [p, parentOf(p), json, req.user.id]);
      else {
        const { rowCount } = await pool.query(`UPDATE biddesk_docs SET data = (data || $2::jsonb) - $3::text[], updated_by = $4, updated_at = now(), seq = nextval(pg_get_serial_sequence('biddesk_docs','seq')) WHERE path = $1`, [p, json, unset || [], req.user.id]);
        if (!rowCount) return res.status(409).json({ code: 'gone' });
      }
      res.json({ ok: true });
    } catch (e) { fail(res, e); }
  });
  router.delete('/api/doc', async (req, res) => {
    if (!okPath(req.query.path, true)) return res.status(400).json({ code: 'invalid_argument' });
    try { await pool.query('DELETE FROM biddesk_docs WHERE path = $1', [req.query.path]); res.json({ ok: true }); } catch (e) { fail(res, e); }
  });

  // ---------- Uploaded documents ----------
  router.post('/api/files', (req, res) => upload.single('file')(req, res, async err => {
    if (err) return res.status(400).json({ code: err.code === 'LIMIT_FILE_SIZE' ? 'too_large' : 'invalid_request' });
    const f = req.file; if (!f || !f.size) return res.status(400).json({ code: 'invalid_request' });
    const b = f.buffer, real = b.slice(0, 1024).includes('%PDF') ? 'application/pdf' : b[0] === 0x89 && b[1] === 0x50 ? 'image/png' : b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg' : null;
    if (!FILE_TYPES.has(real)) return res.status(400).json({ code: 'unsupported_type' });
    try { const id = crypto.randomBytes(16).toString('hex'); await pool.query('INSERT INTO biddesk_files (id, mimetype, size_bytes, data, uploaded_by) VALUES ($1,$2,$3,$4,$5)', [id, real, f.size, b, req.user.id]); console.log(`BidDesk file stored: ${real}, ${Math.round(f.size / 1024)} KB`); res.status(201).json({ id, url: '/_blob/' + id, sizeBytes: f.size, contentType: real }); } catch (e) { fail(res, e); }
  }));
  router.delete('/api/files/:id', async (req, res) => {
    try { const { rowCount } = await pool.query('DELETE FROM biddesk_files WHERE id = $1', [req.params.id]); res.json({ deleted: rowCount > 0 }); } catch (e) { fail(res, e); }
  });

  // ---------- AI credit ----------
  const credit = async req => {
    const { rows: [u] } = await pool.query(`SELECT COALESCE(SUM(cost), 0)::float AS used,
      COALESCE(SUM(cost) FILTER (WHERE at >= date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'), 0)::float AS month FROM biddesk_usage`);
    const { rows: [c] } = await pool.query('SELECT c.amount::float AS amount, c.at, (SELECT COALESCE(SUM(cost), 0) FROM biddesk_usage WHERE at > c.at)::float AS since FROM biddesk_credit c ORDER BY c.id DESC LIMIT 1');
    return { used: u.used, month: u.month, left: c ? Math.max(0, c.amount - c.since) : null, amount: c ? c.amount : null, setAt: c ? c.at : null, canSet: !!req.user.isAdmin };
  };
  router.get('/api/credit', async (req, res) => { try { res.json(await credit(req)); } catch (e) { fail(res, e); } });
  router.put('/api/credit', express.json(), async (req, res) => {
    if (!req.user.isAdmin) return res.status(403).json({ code: 'not_granted', error: 'Only a KHFM admin can change this.' });
    const n = req.body && req.body.amount;
    if (typeof n !== 'number' || !(n >= 0 && n <= 1e6)) return res.status(400).json({ code: 'invalid_argument' });
    try { await pool.query('INSERT INTO biddesk_credit (amount, set_by) VALUES ($1,$2)', [n.toFixed(2), req.user.id]); res.json(await credit(req)); } catch (e) { fail(res, e); }
  });

  // ---------- AI ----------
  router.post('/api/ai', express.json({ limit: '25mb' }), async (req, res) => {
    if (!process.env.ANTHROPIC_API_KEY) return res.status(503).json({ code: 'no_key' });
    const { input, images, pdf, json, model, webSearch } = req.body || {}, messages = toMessages(input, images, pdf);
    if (!messages) return res.status(400).json({ code: 'invalid_request' });
    try { const { rows } = await pool.query("SELECT COUNT(*)::int AS n FROM biddesk_usage WHERE at > now() - interval '1 day'"); if (rows[0].n >= DAILY_LIMIT) return res.status(429).json({ code: 'daily_limit' }); } catch (e) { return fail(res, e); }
    const use = MODELS.includes(model) ? model : DEFAULT_MODEL, ctl = new AbortController(), began = Date.now();
    let result = 'stopped by the page';
    res.on('close', () => { if (!res.writableEnded) ctl.abort(); });
    res.set({ 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    const send = o => { if (!res.destroyed) res.write(JSON.stringify(o) + '\n'); };
    send({ wait: 1 }); const beat = setInterval(() => send({ wait: 1 }), 15000);
    const uses = [];
    try {
      let stop;
      for (let turn = 0; turn < 4; turn++) {
        const u = { fresh: 0, write: 0, read: 0, output: 0, searches: 0 }; uses.push(u);
        const r = await askOnce({ model: use, max_tokens: 64000, messages, ...(json ? { system: 'Your final reply is read by a program. It must be exactly one valid JSON value, as asked for in the message, with no words, headings or code fences around it.' } : {}), ...(webSearch ? { tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 8, user_location: { type: 'approximate', country: 'IN', timezone: 'Asia/Kolkata' } }] } : {}) }, ctl.signal, t => send({ t }), u);
        stop = r.stop;
        if (stop !== 'pause_turn') break;
        messages.push({ role: 'assistant', content: r.blocks }); // a long search carries on
      }
      result = stop; send(stop === 'refusal' ? { error: 'refused' } : { done: 1, truncated: stop === 'max_tokens' || stop === 'pause_turn', model: use });
    } catch (e) { if (!ctl.signal.aborted) { result = 'failed: ' + (e.code || e.message); if (!e.code || e instanceof Error) console.error('BidDesk AI:', e.message); send({ error: e instanceof Error ? 'upstream_error' : e.code }); } }
    clearInterval(beat);
    const input_t = uses.reduce((n, u) => n + u.fresh + u.write + u.read, 0), output_t = Math.round(uses.reduce((n, u) => n + u.output, 0)), cost = uses.reduce((n, u) => n + costOf(use, u), 0);
    await pool.query('INSERT INTO biddesk_usage (user_id, model, input_tokens, output_tokens, cost) VALUES ($1,$2,$3,$4,$5)', [req.user.id, use, input_t, output_t, cost.toFixed(6)]).catch(e => console.error(e));
    res.end();
    console.log(`BidDesk AI ${use}: ${result}, ${Math.round((Date.now() - began) / 1000)}s, ${input_t} in, ${output_t} out, $${cost.toFixed(3)}${images ? `, ${images.length} pictures` : ''}${pdf ? ', PDF pages' : ''}`);
  });

  router.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
  router.use((err, req, res, next) => { if (err.type === 'entity.too.large') return res.status(413).json({ code: 'quota_exceeded' }); next(err); });
  router.use(express.static(path.join(__dirname, '..', 'public', 'biddesk'), { etag: true, setHeaders: r => r.setHeader('Cache-Control', 'no-cache') }));

  // Stored files, opened at /_blob/<id>.
  const files = express.Router();
  files.get('/:id', guard, async (req, res) => {
    try {
      const { rows } = await pool.query('SELECT mimetype, data FROM biddesk_files WHERE id = $1', [req.params.id]);
      if (!rows[0]) return res.status(404).send('This file is no longer here.');
      res.set({ 'Content-Type': rows[0].mimetype, 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline', 'Cache-Control': 'private, max-age=600' }); res.send(rows[0].data);
    } catch (e) { console.error(e); res.status(500).send('The file could not be opened.'); }
  });
  return { router, files, init };
}

module.exports = { createBidDeskApp };
