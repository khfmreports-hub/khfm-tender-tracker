// Connects the BidDesk pages to KHFM Hub: saved data, files, downloads and AI.
window.HUB = true;
window.claude = (() => {
  const API = '/biddesk/api/', copy = v => JSON.parse(JSON.stringify(v)), same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  async function call(path, opt = {}) {
    let r; try { r = await fetch(API + path, { credentials: 'same-origin', headers: { Accept: 'application/json', ...(opt.json ? { 'Content-Type': 'application/json' } : {}) }, method: opt.method || 'GET', body: opt.json ? JSON.stringify(opt.json) : opt.body }); } catch { throw { code: 'unavailable', message: 'No connection' }; }
    if (r.status === 401) { location.href = '/login?next=/biddesk/'; throw { code: 'revoked', message: 'Signed out' }; }
    const d = await r.json().catch(() => ({})); if (!r.ok) throw { code: d.code || 'unavailable', message: d.error || '' }; return d;
  }

  /* saved data */
  const known = new Map(), subs = []; // known: the last copy of each document this page has seen
  const snap = (id, data) => ({ id, exists: data != null, data: () => data == null ? undefined : copy(data), metadata: { fromCache: false, hasPendingWrites: false } });
  const readList = async p => { const { docs } = await call('list?path=' + encodeURIComponent(p)); docs.forEach(d => known.set(p + '/' + d.id, d.data)); return { docs: docs.map(d => snap(d.id, d.data)), size: docs.length, empty: !docs.length, metadata: { fromCache: false, hasPendingWrites: false } }; };
  async function setDoc(path, data) {
    const old = known.get(path), now = copy(data); let done = false;
    if (old) {
      const set = {}, unset = Object.keys(old).filter(k => !(k in now)); for (const k in now) if (!same(now[k], old[k])) set[k] = now[k];
      if (!Object.keys(set).length && !unset.length) return;
      try { await call('doc', { method: 'PUT', json: { path, set, unset } }); done = true; } catch (e) { if (e.code !== 'gone') throw e; }
    }
    if (!done) await call('doc', { method: 'PUT', json: { path, data: now, full: true } });
    known.set(path, now);
  }
  const doc = path => ({ id: path.split('/').pop(), path, get: async () => { const { data } = await call('doc?path=' + encodeURIComponent(path)); if (data) known.set(path, data); return snap(path.split('/').pop(), data); }, set: d => setDoc(path, d), delete: async () => { await call('doc?path=' + encodeURIComponent(path), { method: 'DELETE' }); known.delete(path); } });
  // Looks for other people's changes every few seconds while the page is in view.
  async function check() {
    if (!subs.length || document.hidden) return; const marks = await call('marks?paths=' + encodeURIComponent(subs.map(s => s.path).join(',')));
    for (const s of subs) if (marks[s.path] !== s.mark) { const q = await readList(s.path); s.mark = marks[s.path]; s.next(q); }
  }
  let busy = false; const tick = async () => { if (busy) return; busy = true; try { await check(); } catch { /* tries again */ } busy = false; };
  setInterval(tick, 8000); document.addEventListener('visibilitychange', tick);
  const db = { doc, collection: path => ({ path, doc: id => doc(path + '/' + id), get: () => readList(path), onSnapshot: next => { const s = { path, next, mark: null }; subs.push(s); clearTimeout(db.t); db.t = setTimeout(tick, 0); return () => subs.splice(subs.indexOf(s), 1); } }) };

  /* AI */
  async function shrink(blob) { const b = await createImageBitmap(blob), k = Math.min(1, 1568 / Math.max(b.width, b.height)), c = document.createElement('canvas'); c.width = Math.round(b.width * k); c.height = Math.round(b.height * k); const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(b, 0, 0, c.width, c.height); return c.toDataURL('image/jpeg', .85).split(',')[1]; }
  async function ai(input, o = {}) {
    let text = '', end = null, r; const stop = () => ({ code: 'cancelled', message: 'Stopped', text });
    const images = o.images ? await Promise.all([].concat(o.images instanceof FileList ? [...o.images] : o.images).map(shrink)).catch(() => { throw { code: 'image_rejected', message: 'Picture could not be read' }; }) : undefined;
    const pdf = o.pdf ? await new Promise((y, n) => { const f = new FileReader(); f.onload = () => y(String(f.result).split(',')[1]); f.onerror = () => n({ code: 'image_rejected' }); f.readAsDataURL(o.pdf); }) : undefined;
    try { r = await fetch(API + 'ai', { method: 'POST', credentials: 'same-origin', signal: o.signal, headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ input, images, pdf, json: !!o.json, model: o.model, webSearch: !!o.webSearch }) }); } catch { throw o.signal?.aborted ? stop() : { code: 'upstream_error', message: 'No connection' }; }
    if (r.status === 401) { location.href = '/login?next=/biddesk/'; throw { code: 'session_expired' }; }
    if (!r.ok) { const d = await r.json().catch(() => ({})); throw { code: d.code === 'quota_exceeded' ? 'prompt_too_large' : d.code || 'upstream_error', message: '' }; }
    const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '';
    try { for (;;) { const { value, done } = await rd.read(); if (done) break; buf += dec.decode(value, { stream: true }); let i, d = ''; while ((i = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); if (m.t) d += m.t; else if (m.done || m.error) end = m; } if (d) { text += d; o.onText?.({ text, delta: d }); } } } catch { throw o.signal?.aborted ? stop() : { code: 'upstream_error', message: 'Connection lost', text }; }
    if (!end) throw { code: 'upstream_error', message: 'Cut short', text }; if (end.error) throw { code: end.error, message: '' }; if (!text.trim()) throw { code: 'empty_completion', message: '' };
    return { text, truncated: !!end.truncated, modelTierApplied: 'default', modelApplied: end.model };
  }
  ai.limits = async () => ({ maxPromptBytes: 262144, images: { maxCount: 5, mediaTypes: ['image/jpeg', 'image/png'] }, webSearch: { maxSearches: 8 } });

  /* files and downloads */
  const assets = { upload: async (blob, o = {}) => { const f = new FormData(); f.append('file', new File([blob], 'file', { type: o.type || blob.type })); return call('files', { method: 'POST', body: f }); }, delete: id => call('files/' + encodeURIComponent(id), { method: 'DELETE' }) };
  const downloads = { save: async ({ filename, data }) => { const u = URL.createObjectURL(data instanceof Blob ? data : new Blob([data])), a = document.createElement('a'); a.href = u; a.download = filename; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 60000); return { status: 'saved' }; } };
  const status = call('status').catch(() => ({ ai: false }));
  window.HUBCREDIT = { get: () => call('credit'), set: amount => call('credit', { method: 'PUT', json: { amount } }) };
  return { use: async n => n === 'db' ? db : n === 'assets' ? assets : n === 'downloads' ? downloads : n === 'sample' ? ((await status).ai ? ai : null) : null };
})();
