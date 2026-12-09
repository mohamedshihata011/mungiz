// Sync with the same Google Drive file the PC app uses (see ../drivesync.js): same format, same merge rules.
//   mungiz-sync.json in the hidden appDataFolder = { app: 'mungiz', v: 1, updatedAt, tasks: [ {...task, _mt} ], deleted: { id: deletedAt } }
// The newest copy of a task wins; a deletion wins over anything older than it.
const MzSync = (() => {
  const FILE = 'mungiz-sync.json', KEEP_DELETED_DAYS = 90;
  const hashOf = (o) => { const s = JSON.stringify(o); let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36) + s.length.toString(36); };
  const clean = (t) => { const c = { ...t }; delete c._mt; return c; };

  function create({ getToken, load, save, onTheme, onTime, onMeetings, api = 'https://www.googleapis.com/drive/v3', upload = 'https://www.googleapis.com/upload/drive/v3' }) {
    // load() → { tasks, meta }; save({ tasks, meta })
    async function call(method, url, { body, type, raw } = {}) {
      const tk = await getToken();
      const r = await fetch(url, { method, headers: { Authorization: `Bearer ${tk}`, ...(type ? { 'Content-Type': type } : {}) }, body });
      if (raw && r.ok) return r.text();
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { const e = new Error((j.error && j.error.message) || ('Google Drive error ' + r.status)); e.status = r.status; throw e; }
      return j;
    }
    function scanLocal(st, now) {
      const m = st.meta, seen = new Set();
      for (const t of st.tasks) {
        const id = String(t.id); seen.add(id);
        const h = hashOf(clean(t));
        if (m.hash[id] !== h) { m.mt[id] = m.hash[id] === undefined && !m.started ? 1 : now; m.hash[id] = h; }
      }
      for (const id of Object.keys(m.hash)) if (!seen.has(id)) { m.deleted[id] = now; delete m.hash[id]; delete m.mt[id]; }
      m.started = true;
    }
    let busy = null;
    async function sync() {
      if (busy) return busy;
      busy = (async () => {
        const st = load(); const m = st.meta; const now = Date.now();
        scanLocal(st, now);
        const snapHash = { ...m.hash }, snapIds = new Set(st.tasks.map(t => String(t.id)));
        const q = new URLSearchParams({ spaces: 'appDataFolder', q: `name='${FILE}' and trashed=false`, fields: 'files(id,version,modifiedTime)', orderBy: 'modifiedTime desc', pageSize: '10' });
        const f = ((await call('GET', `${api}/files?${q}`)).files || [])[0] || null;
        if (f) m.fileId = f.id;
        let remote = null;
        if (f) { try { const j = JSON.parse(await call('GET', `${api}/files/${f.id}?alt=media`, { raw: true })); if (j && j.app === 'mungiz') remote = j; } catch {} }
        if (remote && remote.theme && onTheme) onTheme(remote.theme);
        if (remote && onTime) onTime(remote.time || null);
        if (remote && onMeetings) onMeetings(remote.meetings || null);
        const rTasks = new Map(((remote && remote.tasks) || []).map(t => [String(t.id), t]));
        const deleted = { ...((remote && remote.deleted) || {}) };
        for (const [id, ts] of Object.entries(m.deleted)) deleted[id] = Math.max(deleted[id] || 0, ts);
        const local = new Map(st.tasks.map(t => [String(t.id), t]));
        const merged = [], next = [];
        for (const id of new Set([...local.keys(), ...rTasks.keys()])) {
          const l = local.get(id), r = rTasks.get(id);
          const lmt = l ? (m.mt[id] || 1) : -1, rmt = r ? (r._mt || 1) : -1, wmt = Math.max(lmt, rmt);
          if ((deleted[id] || 0) >= wmt) { delete m.mt[id]; delete m.hash[id]; continue; }
          if (lmt >= rmt) { merged.push({ ...clean(l), _mt: lmt }); next.push(l); continue; }
          const t = clean(r); merged.push({ ...t, _mt: rmt }); next.push(t);
          m.mt[id] = rmt; m.hash[id] = hashOf(t);
        }
        const cutoff = now - KEEP_DELETED_DAYS * 86400000;
        for (const id of Object.keys(deleted)) if (deleted[id] < cutoff) delete deleted[id];
        m.deleted = deleted;
        const sig = (list, del) => hashOf({ t: [...list].map(t => [String(t.id), t._mt, hashOf(clean(t))]).sort((a, b) => (a[0] < b[0] ? -1 : 1)), del: Object.keys(del).sort() });
        if (!remote || sig(merged, deleted) !== sig(remote.tasks || [], remote.deleted || {})) {
          const body = JSON.stringify({ app: 'mungiz', v: 1, updatedAt: now, tasks: merged, deleted, theme: (remote && remote.theme) || undefined, time: (remote && remote.time) || undefined, meetings: (remote && remote.meetings) || undefined });
          let done = false;
          if (m.fileId) { try { await call('PATCH', `${upload}/files/${m.fileId}?uploadType=media&fields=id,version`, { body, type: 'application/json' }); done = true; } catch (e) { if (e.status !== 404) throw e; m.fileId = ''; } }
          if (!done) {
            const b = 'mngz' + Math.random().toString(16).slice(2, 18);
            const multi = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: FILE, parents: ['appDataFolder'] })}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${b}--`;
            m.fileId = (await call('POST', `${upload}/files?uploadType=multipart&fields=id,version`, { body: multi, type: `multipart/related; boundary=${b}` })).id;
          }
        }
        m.lastSync = Date.now();
        // edits made on this phone while we were talking to Drive win for now (the next sync sends them)
        const cur = load(), curMap = new Map(cur.tasks.map(t => [String(t.id), t])), out = [];
        for (const t of next) { const id = String(t.id); if (!snapIds.has(id)) { out.push(t); continue; } const c = curMap.get(id); if (!c) continue; out.push(hashOf(clean(c)) === snapHash[id] ? t : c); }
        for (const c of cur.tasks) if (!snapIds.has(String(c.id)) && !out.some(x => String(x.id) === String(c.id))) out.push(c);
        save({ tasks: out, meta: m });
        return { tasks: out.length };
      })();
      try { return await busy; } finally { busy = null; }
    }
    // small side files in the same hidden folder (the assistant's questions and the PC's answers)
    const ids = {};
    async function readJson(name) {
      const q = new URLSearchParams({ spaces: 'appDataFolder', q: `name='${name}' and trashed=false`, fields: 'files(id,modifiedTime)', orderBy: 'modifiedTime desc', pageSize: '5' });
      const f = ((await call('GET', `${api}/files?${q}`)).files || [])[0];
      if (!f) return null;
      ids[name] = f.id;
      try { const j = JSON.parse(await call('GET', `${api}/files/${f.id}?alt=media`, { raw: true })); return j && j.app === 'mungiz' ? { json: j, modifiedTime: f.modifiedTime } : null; } catch { return null; }
    }
    async function writeJson(name, obj) {
      const body = JSON.stringify(obj);
      if (!ids[name]) await readJson(name).catch(() => null);
      if (ids[name]) { try { await call('PATCH', `${upload}/files/${ids[name]}?uploadType=media&fields=id`, { body, type: 'application/json' }); return; } catch (e) { if (e.status !== 404) throw e; ids[name] = ''; } }
      const b = 'mngz' + Math.random().toString(16).slice(2, 18);
      const multi = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: ['appDataFolder'] })}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${b}--`;
      ids[name] = (await call('POST', `${upload}/files?uploadType=multipart&fields=id`, { body: multi, type: `multipart/related; boundary=${b}` })).id;
    }
    // recordings: list files by their app properties, upload audio with properties
    async function listFiles(q) {
      const p = new URLSearchParams({ spaces: 'appDataFolder', q: q + ' and trashed=false', fields: 'files(id,name,appProperties,modifiedTime)', pageSize: '100' });
      return (await call('GET', `${api}/files?${p}`)).files || [];
    }
    async function uploadFile(meta, blob, type) {
      const b = 'mngz' + Math.random().toString(16).slice(2, 18);
      const body = new Blob([`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ ...meta, parents: ['appDataFolder'] })}\r\n--${b}\r\nContent-Type: ${type}\r\n\r\n`, blob, `\r\n--${b}--`]);
      return (await call('POST', `${upload}/files?uploadType=multipart&fields=id`, { body, type: `multipart/related; boundary=${b}` })).id;
    }
    return { sync, readJson, writeJson, listFiles, uploadFile };
  }
  return { create, hashOf };
})();
