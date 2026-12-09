// Mungiz on the phone: the same tasks as the PC, through the user's own Google Drive (see sync.js).
// Works offline from a local copy; syncs when it can. Nothing is sent anywhere except the user's Drive.
const $ = (id) => document.getElementById(id);
const CFG = window.MUNGIZ_CONFIG || {};
const q = new URLSearchParams(location.search);
// local testing only (http://localhost): ?api=<fake Drive>&token=<fake token>
const LOCAL = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const TEST_API = LOCAL && q.get('api'), TEST_TOKEN = LOCAL && q.get('token');

const ymd = (d) => d.toLocaleDateString('en-CA');
const today = () => ymd(new Date());
const addDays = (s, n) => { const x = new Date(s + 'T12:00'); x.setDate(x.getDate() + n); return ymd(x); };
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const catOf = (t) => (t.cat === 'work' ? 'work' : 'personal');
const STATUS = { todo: 'var(--todo)', progress: 'var(--progress)', pending: 'var(--pending)', done: 'var(--done)' };
const statusOf = (t) => (STATUS[t.status] ? t.status : 'todo');

// ---------- colors: the PC's (Settings → Appearance), received through the sync file ----------
function applyTheme(th) {
  th = th || (() => { try { return JSON.parse(localStorage.getItem('mungiz.theme')) || {}; } catch { return {}; } })();
  const root = document.documentElement, ok = (v) => /^#[0-9a-f]{6}$/i.test(v || '');
  for (const k of ['todo', 'progress', 'pending', 'done', 'accent']) if (ok(th[k])) root.style.setProperty('--' + k, th[k]);
  const bg = ok(th.bg) ? th.bg : '#161820'; root.style.setProperty('--bg-solid', bg);
  const n = parseInt(bg.slice(1), 16), f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  root.classList.toggle('light', 0.2126 * f(n >> 16 & 255) + 0.7152 * f(n >> 8 & 255) + 0.0722 * f(n & 255) > 0.45);
  const meta = document.querySelector('meta[name="theme-color"]'); if (meta) meta.content = ok(th.accent) ? th.accent : '#6c8cff';
}
function gotTheme(th) { const s = JSON.stringify(th || {}); if (s !== localStorage.getItem('mungiz.theme')) { localStorage.setItem('mungiz.theme', s); applyTheme(th); } }
applyTheme();

// ---------- local copy ----------
const KEY = 'mungiz.v1';
function load() {
  try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && Array.isArray(s.tasks)) { s.meta = Object.assign({ mt: {}, hash: {}, deleted: {} }, s.meta || {}); return s; } } catch {}
  return { tasks: [], meta: { mt: {}, hash: {}, deleted: {} } };
}
function store(s) { localStorage.setItem(KEY, JSON.stringify({ tasks: s.tasks, meta: s.meta })); }
let state = load();
const setTasks = (tasks) => { state = load(); state.tasks = tasks; store(state); render(); scheduleSync(); };

// ---------- Google sign-in (token only lives in memory; ~1 hour) ----------
let token = TEST_TOKEN || '', tokenExp = TEST_TOKEN ? Infinity : 0, tokenClient = null, tokenWait = null, email = localStorage.getItem('mungiz.email') || '';
window.mzGisReady = () => {
  if (!CFG.googleClientId || TEST_TOKEN) return;
  tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: CFG.googleClientId,
    scope: 'https://www.googleapis.com/auth/drive.appdata openid email',
    callback: (r) => {
      if (r.error) { tokenWait && tokenWait.reject(new Error(r.error_description || r.error)); tokenWait = null; return; }
      token = r.access_token; tokenExp = Date.now() + (Number(r.expires_in) || 3000) * 1000 - 60000;
      localStorage.setItem('mungiz.signedIn', '1');
      fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { Authorization: 'Bearer ' + token } }).then(x => x.json()).then(u => { if (u.email) { email = u.email; localStorage.setItem('mungiz.email', email); showWho(); } }).catch(() => {});
      tokenWait && tokenWait.resolve(token); tokenWait = null;
      showWho(); syncNow();
    },
    error_callback: (e) => { tokenWait && tokenWait.reject(new Error(e && e.type === 'popup_closed' ? 'Sign-in closed' : 'Sign-in failed')); tokenWait = null; showWho(); },
  });
  showWho();
};
function getToken() {
  if (token && Date.now() < tokenExp) return Promise.resolve(token);
  if (!tokenClient) return Promise.reject(new Error(CFG.googleClientId ? 'Google sign-in is still loading' : 'This copy has no Google client ID yet'));
  return new Promise((resolve, reject) => { tokenWait = { resolve, reject }; tokenClient.requestAccessToken({ prompt: '', login_hint: email || undefined }); });
}
const signedIn = () => !!(token && Date.now() < tokenExp);
function showWho() {
  $('who').textContent = email && localStorage.getItem('mungiz.signedIn') ? email : '';
  $('signBtn').hidden = signedIn();
  $('signBtn').textContent = localStorage.getItem('mungiz.signedIn') ? '⟳ Sync' : 'Sign in with Google'; $('signBtn').classList.add('primary');
  if (!signedIn() && !syncing) $('syncText').textContent = !CFG.googleClientId && !TEST_TOKEN ? 'Google sign-in not set up yet' : localStorage.getItem('mungiz.signedIn') ? 'Tap Sync to update' : 'Not signed in — tasks stay on this phone';
  $('welcome').hidden = !!(localStorage.getItem('mungiz.signedIn') || state.tasks.length);
}
$('signBtn').onclick = () => { getToken().catch(e => toast(e.message)); };

// ---------- sync ----------
const syncer = MzSync.create({ getToken, load, onTheme: gotTheme, onTime: gotTime, onMeetings: gotMeetings, save: (s) => { store(s); state = s; render(); }, ...(TEST_API ? { api: TEST_API + '/drive', upload: TEST_API + '/upload' } : {}) });
let syncing = false, syncTimer = null;
async function syncNow() {
  if (!signedIn()) { showWho(); return; }
  syncing = true; $('syncText').textContent = 'Syncing…';
  try { await syncer.sync(); flushRecs(); recStatus(); $('syncText').textContent = '✓ Synced ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
  catch (e) { $('syncText').textContent = '⚠ ' + (/insufficient|scope/i.test(e.message) ? 'Allow Drive access: tap Sync and tick every box' : e.message); if (e.status === 401) { token = ''; tokenExp = 0; } }
  finally { syncing = false; showWho(); }
}
function scheduleSync() { clearTimeout(syncTimer); syncTimer = setTimeout(syncNow, 1500); }
setInterval(() => { if (document.visibilityState === 'visible') syncNow(); }, 30000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncNow(); });

// ---------- list ----------
let cat = localStorage.getItem('mungiz.tab') || 'all', stFilter = '';
const fmtDay = (d) => new Date(d + 'T12:00').toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
function render() {
  const all = state.tasks, inCat = (t) => cat === 'all' || catOf(t) === cat;
  const open = (t) => statusOf(t) !== 'done';
  const t0 = today(), t1 = addDays(t0, 1), week = addDays(t0, 14);
  $('nAll').textContent = all.filter(t => open(t) && t.date <= t0).length || '';
  $('nPersonal').textContent = all.filter(t => open(t) && t.date <= t0 && catOf(t) === 'personal').length || '';
  $('nWork').textContent = all.filter(t => open(t) && t.date <= t0 && catOf(t) === 'work').length || '';
  document.querySelectorAll('.cat').forEach(b => b.classList.toggle('on', b.dataset.c === cat));
  // today's boxes + progress line (like the PC)
  const day = all.filter(t => inCat(t) && t.date === t0), n = {};
  for (const k of Object.keys(STATUS)) n[k] = day.filter(t => statusOf(t) === k).length;
  $('sTodo').textContent = n.todo; $('sProgress').textContent = n.progress; $('sPending').textContent = n.pending; $('sDone').textContent = n.done;
  document.querySelectorAll('#summary .chip').forEach(c => c.classList.toggle('on', c.dataset.f === stFilter));
  $('prog').innerHTML = day.length ? ['done', 'progress', 'pending', 'todo'].map(k => n[k] ? `<span style="width:${(100 * n[k] / day.length).toFixed(2)}%;background:var(--${k})"></span>` : '').join('') : '';
  const mine = all.filter(t => inCat(t) && (!stFilter || statusOf(t) === stFilter));
  const byTime = (a, b) => (a.time || '99') < (b.time || '99') ? -1 : (a.time || '99') > (b.time || '99') ? 1 : (a.order || 0) - (b.order || 0);
  const groups = [
    ['Overdue', mine.filter(t => open(t) && t.date < t0 && t.date >= addDays(t0, -30)).sort((a, b) => (a.date < b.date ? -1 : 1)), 'late'],
    ['Today', mine.filter(t => t.date === t0).sort((a, b) => (open(a) === open(b) ? byTime(a, b) : open(a) ? -1 : 1)), 'today'],
    ['Tomorrow', mine.filter(t => t.date === t1).sort(byTime)],
    ['Next 2 weeks', mine.filter(t => t.date > t1 && t.date <= week).sort((a, b) => (a.date === b.date ? byTime(a, b) : a.date < b.date ? -1 : 1))],
  ];
  const L = $('list'); L.innerHTML = '';
  for (const [name, list, cls] of groups) {
    if (!list.length) continue;
    const h = document.createElement('h2'); if (cls) h.className = cls;
    h.textContent = name + (name === 'Today' ? ' · ' + new Date().toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) : '');
    const c = document.createElement('span'); c.className = 'cnt'; c.textContent = list.length; h.appendChild(c); L.appendChild(h);
    const ul = document.createElement('ul');
    for (const t of list) ul.appendChild(row(t, name));
    L.appendChild(ul);
  }
  if (!L.children.length) L.innerHTML = `<div class="empty">${stFilter ? 'No tasks with this status.' : 'Nothing here yet — add a task below.'}</div>`;
  showWho();
}
function row(t, group) {
  const li = document.createElement('li'); const st = statusOf(t);
  li.dataset.s = st; li.style.setProperty('--c', STATUS[st]);
  const dot = document.createElement('button'); dot.className = 'status'; dot.setAttribute('aria-label', 'Status');
  if (st === 'done') dot.textContent = '✓';
  dot.onclick = (e) => { e.stopPropagation(); openStatus(t.id); };
  const body = document.createElement('div'); body.className = 'body';
  const title = document.createElement('div'); title.className = 't'; title.dir = 'auto'; title.textContent = t.title;
  const meta = document.createElement('div'); meta.className = 'meta';
  const bits = [];
  if (group === 'Overdue' || group === 'Next 2 weeks') bits.push(fmtDay(t.date));
  if (t.time) bits.push('🕒 ' + t.time);
  if (bits.length) { const s = document.createElement('span'); s.textContent = bits.join(' · '); meta.appendChild(s); }
  if (cat === 'all') { const g = document.createElement('span'); g.className = 'tag'; const k = catOf(t); g.style.setProperty('--k', `var(--${k})`); g.textContent = k === 'work' ? '💼 Work' : '👤 Personal'; meta.appendChild(g); }
  if (t.notes) { const b = document.createElement('span'); b.className = 'badge'; b.textContent = '📝 Note'; meta.appendChild(b); }
  if (Array.isArray(t.links) && t.links.length) { const b = document.createElement('span'); b.className = 'badge'; b.textContent = '📎 ' + t.links.length; b.title = 'Files are on the PC'; meta.appendChild(b); }
  body.append(title); if (meta.children.length) body.append(meta);
  li.append(dot, body);
  li.onclick = () => openSheet(t.id);
  return li;
}
function edit(id, patch) { const tasks = load().tasks.map(t => (t.id === id ? { ...t, ...patch } : t)); setTasks(tasks); }
document.querySelectorAll('.cat').forEach(b => b.onclick = () => { cat = b.dataset.c; localStorage.setItem('mungiz.tab', cat); if (cat !== 'all') { newCat = cat; showNewCat(); } render(); });
document.querySelectorAll('#summary .chip').forEach(c => c.onclick = () => { stFilter = stFilter === c.dataset.f ? '' : c.dataset.f; render(); });

// ---------- status picker (tap the circle) ----------
let stId = null;
function openStatus(id) {
  const t = load().tasks.find(x => x.id === id); if (!t) return; stId = id;
  $('stTitle').textContent = t.title;
  document.querySelectorAll('#stPick button').forEach(b => b.classList.toggle('on', b.dataset.s === statusOf(t)));
  $('stBg').hidden = false;
}
const closeStatus = () => { $('stBg').hidden = true; stId = null; };
document.querySelectorAll('#stPick button').forEach(b => b.onclick = () => { const id = stId; closeStatus(); edit(id, { status: b.dataset.s }); if (b.dataset.s === 'done') toast('Done ✓'); });
$('stClose').onclick = closeStatus;
$('stEdit').onclick = () => { const id = stId; closeStatus(); openSheet(id); };
$('stBg').onclick = (e) => { if (e.target === $('stBg')) closeStatus(); };

// ---------- add (typing or voice) ----------
let newDay = today(), newCat = cat === 'all' ? (localStorage.getItem('mungiz.newCat') || 'personal') : cat;
function showNewCat() { $('newCat').textContent = newCat === 'work' ? '💼 Work' : '👤 Personal'; }
showNewCat();
$('newCat').onclick = () => { newCat = newCat === 'work' ? 'personal' : 'work'; localStorage.setItem('mungiz.newCat', newCat); showNewCat(); };
function pickChip(el) { document.querySelectorAll('#opts [data-d], #pickDay').forEach(c => c.classList.toggle('on', c === el)); }
document.querySelectorAll('#opts [data-d]').forEach(c => c.onclick = () => { newDay = addDays(today(), +c.dataset.d); pickChip(c); });
$('pickDay').onclick = () => { const i = $('dayInput'); i.value = newDay; i.hidden = false; i.showPicker ? i.showPicker() : i.click(); };
$('dayInput').onchange = () => { if ($('dayInput').value) { newDay = $('dayInput').value; $('pickDay').textContent = '📅 ' + new Date(newDay + 'T12:00').toLocaleDateString([], { day: 'numeric', month: 'short' }); pickChip($('pickDay')); } $('dayInput').hidden = true; };

// "tomorrow at 5 pm", "بكرة الساعة ٥", "الساعة 3 العصر" → day + time (anything else stays in the title)
function parse(text) {
  let s = text.replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)), date = null, time = '';
  const words = [[/\b(tomorrow)\b|بكر[هة]|غدا|غدًا/i, 1], [/\b(today)\b|النهارد[هة]|اليوم/i, 0], [/بعد بكر[هة]|\bday after tomorrow\b/i, 2]];
  for (const [re, n] of words.reverse()) if (re.test(s)) { date = addDays(today(), n); s = s.replace(re, ' '); break; }
  // "الساعة 5", "at 5:30", or a bare number with a day-part word: "5 مساء", "5pm". Longer words first so "مساء" isn't read as "م".
  const AP = '(am|pm|الصبح|صباحًا|صباحا|صباح|العصر|المغرب|بالليل|بليل|مساءً|مساءا|مساء|الضهر|الظهر|ص|م)(?![a-z\\u0600-\\u06FF])';
  const m = s.match(new RegExp('(?:\\bat\\s+|الساع[ةه]\\s*)(\\d{1,2})(?:[:.](\\d{2}))?\\s*(?:' + AP + ')?', 'i'))
    || s.match(new RegExp('(?:^|\\s)(\\d{1,2})(?:[:.](\\d{2}))?\\s*' + AP, 'i'));
  if (m) {
    let h = +m[1]; const mi = m[2] || '00', ap = (m[3] || '').toLowerCase();
    if (/pm|^م$|العصر|المغرب|ليل|مساء/.test(ap) && h < 12) h += 12; else if (/am|^ص$|الصبح|صباح/.test(ap) && h === 12) h = 0;
    else if (!ap && h >= 1 && h <= 7) h += 12;   // "الساعة 5" usually means 5 pm
    else if (/الضهر|الظهر/.test(ap) && h < 6) h += 12;
    if (h < 24 && +mi < 60) { time = String(h).padStart(2, '0') + ':' + mi; s = s.replace(m[0], ' '); }
  }
  return { title: s.replace(/\s+/g, ' ').trim(), date, time };
}
function add(text) {
  const p = parse(text); if (!p.title) return;
  const t = { id: uid(), title: p.title, date: p.date || newDay, cat: newCat, status: 'todo', time: p.time, reminder: !!p.time, order: Date.now(), createdAt: new Date().toISOString() };
  setTasks([...load().tasks, t]);
  toast(`Added${t.date === today() ? '' : ' for ' + new Date(t.date + 'T12:00').toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}${t.time ? ' at ' + t.time : ''}`);
}
$('newTitle').addEventListener('keydown', (e) => { if (e.key === 'Enter' && $('newTitle').value.trim()) { add($('newTitle').value); $('newTitle').value = ''; } });

let voiceLang = localStorage.getItem('mungiz.voice') || 'ar-EG';
const showLang = () => { $('voiceLang').textContent = voiceLang === 'ar-EG' ? '🗣 العربية' : '🗣 English'; };
showLang();
$('voiceLang').onclick = () => { voiceLang = voiceLang === 'ar-EG' ? 'en-US' : 'ar-EG'; localStorage.setItem('mungiz.voice', voiceLang); showLang(); };
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null;
$('mic').onclick = () => {
  if (!SR) { toast('Voice typing is not available in this browser — use the keyboard mic.'); $('newTitle').focus(); return; }
  if (rec) { rec.stop(); return; }
  rec = new SR(); rec.lang = voiceLang; rec.interimResults = true; rec.maxAlternatives = 1;
  let finalText = '';
  rec.onresult = (e) => { let s = ''; for (const r of e.results) { s += r[0].transcript; if (r.isFinal) finalText = s; } $('newTitle').value = s; };
  rec.onerror = (e) => { if (e.error !== 'no-speech' && e.error !== 'aborted') toast('Mic: ' + e.error); };
  rec.onend = () => { $('mic').classList.remove('on'); rec = null; const txt = (finalText || $('newTitle').value).trim(); if (txt) { add(txt); $('newTitle').value = ''; } };
  $('mic').classList.add('on'); rec.start();
};

// ---------- edit sheet ----------
let editing = null;
function openSheet(id) {
  const t = load().tasks.find(x => x.id === id); if (!t) return; editing = id;
  $('eTitle').value = t.title; $('eDate').value = t.date || today(); $('eTime').value = t.time || ''; $('eStatus').value = statusOf(t); $('eCat').value = catOf(t); $('eNotes').value = t.notes || '';
  $('sheetBg').hidden = false;
}
const closeSheet = () => { $('sheetBg').hidden = true; editing = null; };
$('eCancel').onclick = closeSheet;
$('sheetBg').onclick = (e) => { if (e.target === $('sheetBg')) closeSheet(); };
$('eSave').onclick = () => {
  const title = $('eTitle').value.trim(); if (!title) return;
  const time = $('eTime').value;
  const old = load().tasks.find(x => x.id === editing) || {};
  const patch = { title, date: $('eDate').value || today(), time, status: $('eStatus').value, cat: $('eCat').value, reminder: time ? (old.time ? !!old.reminder : true) : false };
  const notes = $('eNotes').value.trim();
  const tasks = load().tasks.map(t => { if (t.id !== editing) return t; const n = { ...t, ...patch }; if (notes) n.notes = notes; else delete n.notes; return n; });
  closeSheet(); setTasks(tasks);
};
$('eDel').onclick = () => { if (!confirm('Delete this task?')) return; const id = editing; closeSheet(); setTasks(load().tasks.filter(t => t.id !== id)); toast('Deleted'); };

// ---------- My time (the PC's report; read-only here) ----------
const CAT_COLOR = { work: '#6c8cff', meetings: '#9b7bea', communication: '#3fb6a8', browsing: '#e0a92e', entertainment: '#e0568a', other: '#8a8f98' };
const CAT_ORDER = ['work', 'meetings', 'communication', 'browsing', 'entertainment', 'other'];
const CAT_NAME = { work: 'Work', meetings: 'Meetings', communication: 'Communication', browsing: 'Browsing', entertainment: 'Entertainment', other: 'Other' };
let tDay = null;
const getTime = () => { try { return JSON.parse(localStorage.getItem('mungiz.time')); } catch { return null; } };
function gotTime(t) { if (t) localStorage.setItem('mungiz.time', JSON.stringify(t)); else localStorage.removeItem('mungiz.time'); if (!$('timeBg').hidden) paintTime(); }
const mins = (m) => { m = Math.round(m || 0); const h = Math.floor(m / 60); return h ? `${h}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`; };
const escH = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const hm = (ms) => (ms ? new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');
function paintTime() {
  const T = getTime(), t0 = today(), B = $('tBody');
  $('tDay').textContent = tDay === t0 ? 'Today' : tDay === addDays(t0, -1) ? 'Yesterday' : fmtDay(tDay);
  $('tNext').disabled = tDay >= t0; $('tPrev').disabled = tDay <= addDays(t0, -6);
  if (!T) { B.innerHTML = '<div class="tnote"><b>See where your day goes — from your PC.</b><br>On the PC open Mungiz → <b>My time</b>, tick <b>Track my time automatically</b> and <b>Show this report on my phone</b>, then tap <b>⟳ Sync</b> here.<br><br>🔒 Only totals and app names come over (never window titles), through your own Google Drive.</div>'; return; }
  const labels = Object.assign({}, CAT_NAME, T.labels || {}), r = (T.days || {})[tDay];
  let h = '';
  if (!r) h += '<div class="tnote">Nothing tracked on this day.</div>';
  else {
    const cats = CAT_ORDER.filter(c => r.cats[c]), tot = r.active || 1;
    h += `<div class="tbig"><span class="v">${mins(r.active)}</span><span class="l">active${r.first ? ` · ${hm(r.first)} → ${hm(r.last)}` : ''}${r.idle > 10 ? ` · away ${mins(r.idle)}` : ''}</span></div>`;
    h += `<div class="tstack">${cats.map(c => `<i style="width:${(r.cats[c] / tot * 100).toFixed(1)}%;background:${CAT_COLOR[c]}"></i>`).join('')}</div>`;
    h += `<div class="tlegend">${cats.map(c => `<span><i style="background:${CAT_COLOR[c]}"></i>${escH(labels[c])} <b>${mins(r.cats[c])}</b></span>`).join('')}</div>`;
    const hrs = r.hours || [], maxH = Math.max(1, ...hrs);
    const from = Math.min(8, ...hrs.map((v, i) => (v ? i : 99))), to = Math.max(20, ...hrs.map((v, i) => (v ? i : -1)));
    h += '<h4>By hour</h4><div class="thours">';
    for (let i = from; i <= to; i++) h += `<div><i style="height:${Math.round((hrs[i] || 0) / maxH * 100)}%"></i><span>${i % 3 === 0 ? i : ''}</span></div>`;
    h += '</div>';
    if (r.apps && r.apps.length) {
      const maxA = r.apps[0].min || 1;
      h += '<h4>Apps</h4>' + r.apps.map(x => `<div class="tapp"><span class="n">${escH(x.name)}</span><span class="b"><i style="width:${(x.min / maxA * 100).toFixed(0)}%;background:${CAT_COLOR[x.cat] || CAT_COLOR.other}"></i></span><b>${mins(x.min)}</b></div>`).join('');
    }
  }
  const byId = new Map(state.tasks.map(t => [String(t.id), t]));
  const tt = (T.tasks || []).map(x => ({ ...x, t: byId.get(String(x.id)) })).filter(x => x.t);
  if (tt.length) h += '<h4>Time on tasks (while “In progress”)</h4>' + tt.map(x => `<div class="tapp" style="grid-template-columns:1fr auto"><span class="n" dir="auto">${escH(x.t.title)}</span><b>${mins(x.min)}</b></div>`).join('');
  const week = []; for (let i = 6; i >= 0; i--) { const d = addDays(t0, -i); week.push({ d, r: (T.days || {})[d] }); }
  const maxW = Math.max(1, ...week.map(w => (w.r ? w.r.active : 0)));
  h += '<h4>Last 7 days</h4><div class="tweek">' + week.map(w => `<div data-d="${w.d}" class="${w.d === tDay ? 'on' : ''}"><div class="col">${w.r ? CAT_ORDER.filter(c => w.r.cats[c]).map(c => `<i style="height:${(w.r.cats[c] / maxW * 100).toFixed(1)}%;background:${CAT_COLOR[c]}"></i>`).join('') : ''}</div><span>${new Date(w.d + 'T12:00').toLocaleDateString([], { weekday: 'narrow' })}</span></div>`).join('') + '</div>';
  if (T.at) h += `<div class="tfoot">From your PC · updated ${new Date(T.at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}</div>`;
  B.innerHTML = h;
  B.querySelectorAll('.tweek > div').forEach(el => el.onclick = () => { tDay = el.dataset.d; paintTime(); });
}
$('timeBtn').onclick = () => { tDay = today(); $('timeBg').hidden = false; paintTime(); if (signedIn()) syncNow(); };
$('tClose').onclick = () => { $('timeBg').hidden = true; };
$('timeBg').onclick = (e) => { if (e.target === $('timeBg')) $('timeBg').hidden = true; };
$('tPrev').onclick = () => { if (tDay > addDays(today(), -6)) { tDay = addDays(tDay, -1); paintTime(); } };
$('tNext').onclick = () => { if (tDay < today()) { tDay = addDays(tDay, 1); paintTime(); } };

// ---------- Assistant ✨: questions go to Drive (mungiz-ask.json), Mungiz on the PC writes the answers (mungiz-answer.json) ----------
const ASK = 'mungiz-ask.json', ANSWER = 'mungiz-answer.json';
const getChat = () => { try { return JSON.parse(localStorage.getItem('mungiz.chat')) || []; } catch { return []; } };
const putChat = (c) => localStorage.setItem('mungiz.chat', JSON.stringify(c.slice(-40)));
let aiTimer = null, aiPolling = false;
function paintChat() {
  const c = getChat(), M = $('aiMsgs');
  if (!c.length) { M.innerHTML = '<div class="tnote" style="padding:10px 4px">Try: <b>«إيه مواعيدي بكرة؟»</b>, <b>"add call Ahmed Thursday at 5"</b>, <b>"what did we decide in the last meeting?"</b></div>'; return; }
  const t = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  M.innerHTML = c.map(m => {
    let h = `<div class="bub me" dir="auto">${escH(m.text)}<small>${t(m.at)}</small></div>`;
    if (m.answer) h += `<div class="bub ai" dir="auto">${escH(m.answer)}<small>💻 ${t(m.answerAt)}</small></div>`;
    else h += `<div class="bub wait">${Date.now() - m.at > 90000 ? '💤 Waiting for your PC — it answers when Mungiz is running there (PC on, sync on).' : '💻 Your PC is thinking…'}</div>`;
    return h;
  }).join('');
  M.scrollTop = M.scrollHeight;
}
async function pushQuestions() {
  const c = getChat().filter(m => Date.now() - m.at < 24 * 3600000).slice(-20);
  await syncer.writeJson(ASK, { app: 'mungiz', q: c.map(m => ({ id: m.id, text: m.text, at: m.at })) });
}
async function pullAnswers() {
  const r = await syncer.readJson(ANSWER); if (!r) return false;
  const ans = r.json.a || {}; let changed = false;
  const c = getChat().map(m => { if (!m.answer && ans[m.id]) { changed = true; return { ...m, answer: ans[m.id].text, answerAt: ans[m.id].at }; } return m; });
  if (changed) { putChat(c); if (navigator.vibrate) navigator.vibrate(30); }
  return changed;
}
function pollAnswers() {
  if (aiPolling) return; aiPolling = true;
  const started = Date.now();
  const tick = async () => {
    try { if (signedIn()) await pullAnswers(); } catch {}
    paintChat();
    const pending = getChat().some(m => !m.answer && Date.now() - m.at < 24 * 3600000);
    if (pending && !$('aiBg').hidden) aiTimer = setTimeout(tick, Date.now() - started < 3 * 60000 ? 4000 : 15000);
    else aiPolling = false;
  };
  tick();
}
async function sendAi() {
  const text = $('aiText').value.trim(); if (!text) return;
  if (!signedIn()) { toast('Tap ⟳ Sync first (sign in), then send.'); try { await getToken(); } catch { return; } }
  const c = getChat(); c.push({ id: uid(), text: text.slice(0, 4000), at: Date.now() }); putChat(c);
  $('aiText').value = ''; paintChat();
  try { await pushQuestions(); } catch (e) { toast('⚠ ' + e.message); }
  clearTimeout(aiTimer); aiPolling = false; pollAnswers();
}
$('aiBtn').onclick = () => { $('aiBg').hidden = false; paintChat(); pollAnswers(); };
$('aiClose').onclick = () => { $('aiBg').hidden = true; };
$('aiSend').onclick = sendAi;
$('aiText').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendAi(); } });
$('aiClear').onclick = () => { if (confirm('Clear this conversation on the phone?')) { putChat([]); paintChat(); pushQuestions().catch(() => {}); } };
$('aiMic').onclick = () => {
  if (!SR) { toast('Voice typing is not available in this browser — use the keyboard mic.'); $('aiText').focus(); return; }
  const r = new SR(); r.lang = voiceLang; r.interimResults = true;
  r.onresult = (e) => { let s = ''; for (const x of e.results) s += x[0].transcript; $('aiText').value = s; };
  r.onend = () => { $('aiMic').classList.remove('on'); if ($('aiText').value.trim()) sendAi(); };
  $('aiMic').classList.add('on'); r.start();
};

// ---------- Meetings (summaries + minutes made on the PC; read-only here) ----------
const getMeetings = () => { try { return JSON.parse(localStorage.getItem('mungiz.meetings')); } catch { return null; } };
let mOpen = null, mTab = 'mom';
function gotMeetings(m) { if (m) localStorage.setItem('mungiz.meetings', JSON.stringify(m)); else localStorage.removeItem('mungiz.meetings'); if (!$('meetBg').hidden) paintMeetings(); }
const meetDate = (iso) => new Date(iso).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const durTxt = (s) => { const m = Math.round((s || 0) / 60); return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m} min`; };
function paintMeetings() {
  const M = getMeetings(), B = $('mBody');
  const list = (M && M.list) || [], m = mOpen && list.find(x => x.id === mOpen);
  $('mBack').hidden = !m && mOpen !== '__rec';
  if (mOpen === '__rec') { paintRecorder(); return; }
  if (!m) {
    mOpen = null; $('mHead').textContent = 'Meetings';
    const top = '<button class="recbtn" id="recNew">🎙 Record a meeting</button>' + pendingHtml();
    B.innerHTML = top; $('recNew').onclick = () => { mOpen = '__rec'; paintMeetings(); };
    if (!M) { B.insertAdjacentHTML('beforeend', '<div class="tnote"><b>Your meetings, from your PC.</b><br>On the PC open Mungiz → ⚙ → <b>Sync &amp; phone</b> and tick <b>Show my meetings on my phone too</b>, then tap <b>⟳ Sync</b> here.<br><br>🔒 Only the summary and the Minutes of Meeting come over — never the recording or the full transcript — through your own Google Drive.</div>'); return; }
    if (!list.length) { B.insertAdjacentHTML('beforeend', '<div class="tnote">No summarized meetings in the last 90 days. Record a meeting on the PC and press <b>Summarize</b> or make the <b>Minutes</b>.</div>'); return; }
    B.insertAdjacentHTML('beforeend', '<div class="mlist">' + list.map(x => `<a class="m" data-id="${escH(x.id)}" style="--k:var(--${x.cat === 'work' ? 'work' : 'personal'})"><div class="t" dir="auto">${escH(x.title || 'Meeting')}</div><div class="s"><span>${meetDate(x.startedAt)}</span><span>· ${durTxt(x.durationSec)}</span>${x.rec ? '<span class="badge">📱 Phone</span>' : ''}${x.summary ? '<span class="badge">Summary</span>' : ''}${x.mom ? '<span class="badge">📋 Minutes</span>' : ''}</div></a>`).join('') + '</div>');
    B.querySelectorAll('.m').forEach(el => el.onclick = () => { mOpen = el.dataset.id; const x = list.find(y => y.id === mOpen); mTab = x && x.mom ? 'mom' : 'sum'; paintMeetings(); $('meetBg').querySelector('.sheet').scrollTop = 0; });
    return;
  }
  $('mHead').textContent = m.title || 'Meeting';
  let h = `<div class="tfoot" style="margin:0 2px 8px">${meetDate(m.startedAt)} · ${durTxt(m.durationSec)}</div>`;
  if (m.summary && m.mom) h += `<div class="mtabs"><span class="pill ${mTab === 'mom' ? 'on' : ''}" data-t="mom">📋 Minutes</span><span class="pill ${mTab === 'sum' ? 'on' : ''}" data-t="sum">Summary</span></div>`;
  const tab = m.mom && (mTab === 'mom' || !m.summary) ? 'mom' : 'sum';
  if (!m.summary && !m.mom) h += '<div class="tnote">' + (m.rec ? 'Recorded on your phone. ' : '') + 'There is no summary yet (connect an AI in the assistant on your PC, then press Summarize or make the Minutes there).</div>';
  else if (tab === 'mom') {
    h += window.MomDoc ? `<div class="paper">${MomDoc.html(m.mom, { company: (M && M.company) || '' })}</div>` : '<div class="tnote">Minutes can\'t be shown offline yet — open the app once online.</div>';
  } else {
    const s = m.summary, ul = (arr) => `<ul>${arr.map(x => `<li dir="auto">${escH(x)}</li>`).join('')}</ul>`;
    h += '<div class="msum" dir="auto">';
    if (s.overview) h += `<h5>Overview</h5><p dir="auto">${escH(s.overview)}</p>`;
    if (s.key_points.length) h += '<h5>Key points</h5>' + ul(s.key_points);
    if (s.decisions.length) h += '<h5>Decisions</h5>' + ul(s.decisions);
    if (s.tasks.length) h += '<h5>Action items</h5>' + ul(s.tasks.map(t => t.title + (t.owner && !/^(me|others)$/i.test(t.owner) ? ` — ${t.owner}` : '') + (t.due_date ? ` (${t.due_date})` : '')));
    if (s.open_questions.length) h += '<h5>Open questions</h5>' + ul(s.open_questions);
    h += '</div>';
  }
  h += '<div class="tfoot">Edit, and save as PDF or Word, on your PC (Meetings).</div>';
  B.innerHTML = h;
  B.querySelectorAll('.mtabs .pill').forEach(p => p.onclick = () => { mTab = p.dataset.t; paintMeetings(); });
}
$('meetBtn').onclick = () => { mOpen = null; $('meetBg').hidden = false; paintMeetings(); if (signedIn()) syncNow(); };
$('mBack').onclick = () => { if (recState) { toast('Stop the recording first'); return; } mOpen = null; paintMeetings(); };
$('mClose').onclick = () => { if (recState) { toast('Recording continues — keep the app open'); } $('meetBg').hidden = true; };
$('meetBg').onclick = (e) => { if (e.target === $('meetBg') && !recState) $('meetBg').hidden = true; };
if (window.MomDoc && !document.getElementById('momCss')) { const st = document.createElement('style'); st.id = 'momCss'; st.textContent = MomDoc.CSS.replace(/@page[^}]*\}/, ''); document.head.appendChild(st); }

// ---------- Recording a meeting on the phone: 5-minute audio parts → Drive → Mungiz on the PC (text, summary, minutes) ----------
// Parts wait in IndexedDB until they're uploaded, so nothing is lost without internet.
const REC_PART_SEC = 300;
const recs = () => { try { return JSON.parse(localStorage.getItem('mungiz.recs')) || []; } catch { return []; } };
const putRecs = (r) => localStorage.setItem('mungiz.recs', JSON.stringify(r.slice(-20)));
const idb = () => new Promise((res, rej) => { const q = indexedDB.open('mungiz-rec', 1); q.onupgradeneeded = () => q.result.createObjectStore('parts', { keyPath: 'key' }); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
const idbDo = async (mode, fn) => { const db = await idb(); return new Promise((res, rej) => { const t = db.transaction('parts', mode), s = t.objectStore('parts'), r = fn(s); t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error); }); };
const partsAll = () => idbDo('readonly', s => s.getAll());
let recState = null;   // { rec, title, cat, lang, startedAt, mime, stream, mr, part, partStart, chunks, timer, wake, ctx, an }
const pickMime = () => ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/aac'].find(t => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || '';
const clock = (s) => { s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s % 60).padStart(2, '0'); };

function paintRecorder() {
  const B = $('mBody'); $('mBack').hidden = !!recState; $('mHead').textContent = recState ? '● Recording' : 'Record a meeting';
  if (recState) {
    B.innerHTML = `<div class="recbox"><div dir="auto"><b>${escH(recState.title || 'Meeting')}</b></div><div class="clock" id="recClock"><span class="dot"></span>0:00</div>
      <div class="lvl"><i id="recLvl"></i></div><div class="tfoot">Keep this screen open. Parts saved: <b id="recParts">0</b></div>
      <button class="bigbtn stop" id="recStop">■ Stop and send to my PC</button></div>`;
    $('recStop').onclick = stopRec; tickRec(); return;
  }
  const last = JSON.parse(localStorage.getItem('mungiz.recPrefs') || '{}');
  B.innerHTML = `<div class="recform"><label>Meeting name</label><input id="recTitle" dir="auto" placeholder="e.g. Site meeting with Essam">
    <div class="row"><div><label>List</label><select id="recCat"><option value="work">💼 Work</option><option value="personal">👤 Personal</option></select></div>
    <div><label>Language spoken</label><select id="recLang"><option value="auto">Auto / mixed</option><option value="ar">العربية</option><option value="en">English</option></select></div></div>
    <button class="bigbtn" id="recStart">● Start recording</button>
    <div class="tfoot">Put the phone in the middle of the table and keep this app open with the screen on. The audio goes to your own Google Drive; Mungiz on your PC turns it into text, makes the summary and the minutes, then deletes the audio. Calls in the Teams app on this phone usually can't be recorded — record those on the PC.</div></div>`;
  $('recCat').value = last.cat || 'work'; $('recLang').value = last.lang || 'auto';
  $('recStart').onclick = startRec;
}
async function startRec() {
  const mime = pickMime();
  if (!mime || !navigator.mediaDevices) { toast('This browser can\'t record audio. Use Chrome (Android) or Safari (iPhone).'); return; }
  let stream; try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true } }); }
  catch (e) { toast('Microphone not allowed: ' + (e.message || e.name)); return; }
  const title = $('recTitle').value.trim(), cat = $('recCat').value, lang = $('recLang').value;
  localStorage.setItem('mungiz.recPrefs', JSON.stringify({ cat, lang }));
  recState = { rec: 'r' + uid(), title, cat, lang, startedAt: Date.now(), mime, stream, part: 0, partStart: 0, saved: 0 };
  try { recState.wake = await navigator.wakeLock.request('screen'); } catch {}
  try { const ctx = new AudioContext(), an = ctx.createAnalyser(); an.fftSize = 512; ctx.createMediaStreamSource(stream).connect(an); recState.ctx = ctx; recState.an = an; } catch {}
  newPart();
  recState.timer = setInterval(() => { tickRec(); if ((Date.now() - recState.startedAt) / 1000 - recState.partStart >= REC_PART_SEC) rotatePart(); }, 500);
  paintRecorder();
}
function newPart() {
  const s = recState, mr = new MediaRecorder(s.stream, { mimeType: s.mime, audioBitsPerSecond: 32000 }), chunks = [], part = s.part, start = s.partStart;
  mr.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  mr.onstop = () => savePart(s.rec, part, start, new Blob(chunks, { type: s.mime.split(';')[0] }), s.mime);
  mr.start(10000); s.mr = mr;
}
function rotatePart() { const s = recState; const old = s.mr; s.part += 1; s.partStart = Math.round((Date.now() - s.startedAt) / 1000); newPart(); old.stop(); }
async function savePart(rec, part, start, blob, mime) {
  if (blob.size < 2000) return;   // nothing recorded
  await idbDo('readwrite', st => st.put({ key: rec + '-' + part, rec, part, start, blob, mime }));
  const r = recs(), x = r.find(y => y.rec === rec); if (x) { x.saved = (x.saved || 0) + 1; putRecs(r); }
  if (recState && recState.rec === rec) { recState.saved += 1; const el = $('recParts'); if (el) el.textContent = recState.saved; }
  flushRecs();
}
function tickRec() {
  const s = recState; if (!s) return;
  const c = $('recClock'); if (c) c.innerHTML = '<span class="dot"></span>' + clock((Date.now() - s.startedAt) / 1000);
  if (s.an && $('recLvl')) { const d = new Uint8Array(s.an.fftSize); s.an.getByteTimeDomainData(d); let m = 0; for (const v of d) m = Math.max(m, Math.abs(v - 128)); $('recLvl').style.width = Math.min(100, m * 1.6) + '%'; }
}
async function stopRec() {
  const s = recState; if (!s) return;
  clearInterval(s.timer);
  const durationSec = Math.round((Date.now() - s.startedAt) / 1000);
  await new Promise(res => { s.mr.addEventListener('stop', () => setTimeout(res, 300), { once: true }); s.mr.stop(); });
  s.stream.getTracks().forEach(t => t.stop()); try { s.ctx && s.ctx.close(); } catch {} try { s.wake && s.wake.release(); } catch {}
  const r = recs(); r.push({ rec: s.rec, title: s.title, cat: s.cat, lang: s.lang, startedAt: new Date(s.startedAt).toISOString(), durationSec, parts: s.part + 1, mime: s.mime.split(';')[0], state: 'uploading' }); putRecs(r);
  recState = null; mOpen = null; paintMeetings();
  toast('Saved — sending it to your PC'); flushRecs();
}
let flushing = false;
async function flushRecs() {
  if (flushing || !signedIn()) return; flushing = true;
  try {
    for (const p of await partsAll()) {
      const ext = /mp4|aac/.test(p.mime) ? 'm4a' : 'webm';
      await syncer.uploadFile({ name: `mungiz-rec-${p.rec}-${p.part}.${ext}`, appProperties: { mz: 'rec', rec: p.rec, part: String(p.part), start: String(p.start) } }, p.blob, p.mime.split(';')[0]);
      await idbDo('readwrite', st => st.delete(p.key));
    }
    const left = new Set((await partsAll()).map(p => p.rec)), r = recs();
    for (const x of r) if (x.state === 'uploading' && !left.has(x.rec) && !(recState && recState.rec === x.rec)) {
      const meta = { app: 'mungiz', rec: x.rec, title: x.title, cat: x.cat, lang: x.lang, startedAt: x.startedAt, durationSec: x.durationSec, parts: x.parts, mime: x.mime };
      await syncer.uploadFile({ name: `mungiz-rec-${x.rec}.json`, appProperties: { mz: 'recmeta', rec: x.rec } }, new Blob([JSON.stringify(meta)], { type: 'application/json' }), 'application/json');
      x.state = 'sent';
    }
    putRecs(r);
  } catch (e) { /* no internet / signed out: try again at the next sync */ }
  finally { flushing = false; if (!$('meetBg').hidden && mOpen === null) paintMeetings(); }
}
async function recStatus() {   // what the PC is doing with each sent recording
  const r = recs(); if (!r.some(x => x.state === 'sent' || x.state === 'working') || !signedIn()) return;
  try {
    const files = await syncer.listFiles("appProperties has { key='mz' and value='recmeta' }");
    const M = getMeetings(), have = new Set(((M && M.list) || []).map(m => m.rec).filter(Boolean));
    for (const x of r) {
      const f = files.find(y => (y.appProperties || {}).rec === x.rec), p = (f && f.appProperties) || {};
      if (have.has(x.rec)) x.state = 'done';
      else if (p.state === 'working') { x.state = 'working'; x.pct = +p.pct || 0; }
      else if (p.state === 'error') { x.state = 'sent'; x.err = p.err; }
      else if (p.state === 'done') x.state = 'ready';   // the meeting arrives with the next sync
    }
    putRecs(r.filter(x => !(x.state === 'done' && Date.now() - Date.parse(x.startedAt) > 3 * 86400000)));
    if (!$('meetBg').hidden && mOpen === null) paintMeetings();
  } catch {}
}
function pendingHtml() {
  const r = recs().filter(x => x.state !== 'done'); if (!r.length) return '';
  const label = (x) => x.state === 'uploading' ? `⬆ Sending to your Drive… (${x.saved || 0}/${x.parts} parts)` : x.state === 'sent' ? (x.err ? '⚠ Your PC could not process it yet: ' + escH(x.err) : '💤 Waiting for your PC (Mungiz must be running there)')
    : x.state === 'working' ? `💻 Your PC is writing it out… ${x.pct || 0}%` : '✅ Ready — arriving with the next sync';
  return r.map(x => `<div class="pend"><b dir="auto">🎙 ${escH(x.title || 'Meeting')}</b>${meetDate(x.startedAt)} · ${durTxt(x.durationSec)}<br>${label(x)}</div>`).join('');
}
setInterval(() => { if (document.visibilityState === 'visible') { flushRecs(); recStatus(); } }, 20000);
window.addEventListener('beforeunload', (e) => { if (recState) { e.preventDefault(); e.returnValue = ''; } });

// ---------- help ----------
const showHelp = (l) => { l = l || localStorage.getItem('mungiz.helpLang') || 'ar'; localStorage.setItem('mungiz.helpLang', l); $('helpAr').hidden = l !== 'ar'; $('helpEn').hidden = l !== 'en'; document.querySelectorAll('#helpBg [data-l]').forEach(c => c.classList.toggle('on', c.dataset.l === l)); $('helpBg').hidden = false; };
$('helpBtn').onclick = () => showHelp();
$('helpClose').onclick = () => { $('helpBg').hidden = true; };
$('helpBg').onclick = (e) => { if (e.target === $('helpBg')) $('helpBg').hidden = true; };
document.querySelectorAll('#helpBg [data-l]').forEach(c => c.onclick = () => showHelp(c.dataset.l));
function toast(msg, ms = 2200) { const d = document.createElement('div'); d.className = 'toast'; d.textContent = msg; document.body.appendChild(d); setTimeout(() => d.remove(), ms); }

render();
if (TEST_TOKEN) { localStorage.setItem('mungiz.signedIn', '1'); syncNow(); }
if ('serviceWorker' in navigator && (!LOCAL || new URLSearchParams(location.search).has('sw'))) navigator.serviceWorker.register('sw.js').catch(() => {});

// ---------- 🔔 notifications: sent by Mungiz on the PC (Web Push), received here even when the app is closed ----------
const PUSH_KEYS = 'mungiz-push.json';
const devId = () => { let d = localStorage.getItem('mungiz.dev'); if (!d) { d = Math.random().toString(36).slice(2, 12); localStorage.setItem('mungiz.dev', d); } return d; };
const subFile = () => 'mungiz-push-sub-' + devId() + '.json';
const pushOn = () => localStorage.getItem('mungiz.push') === '1' && 'Notification' in window && Notification.permission === 'granted';
const keyBytes = (s) => { const b = atob(s.replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(b, c => c.charCodeAt(0)); };
function paintBell() { const b = $('bellBtn'); b.textContent = pushOn() ? '🔔' : '🔕'; b.title = pushOn() ? 'Notifications are on — tap to turn off' : 'Turn on notifications'; }
async function turnPushOn() {
  const iOS = /iPhone|iPad|iPod/.test(navigator.userAgent), standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    toast(iOS && !standalone ? 'On iPhone: add Mungiz to your Home Screen first (Share ⬆️ → Add to Home Screen), open it from the icon, then tap 🔕.' : 'This browser can’t show notifications. Use Chrome on Android, or the Home Screen app on iPhone.', 7000); return;
  }
  if (!signedIn()) { toast('Sign in first: tap ⟳ Sync.', 4000); return; }
  const k = await syncer.readJson(PUSH_KEYS).catch(() => null);
  if (!k || !k.json.key) { toast('Open Mungiz on your PC once (signed in, sync on), wait a minute, then tap 🔕 again.', 6000); return; }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') { toast('Notifications are blocked. Allow them for this app in your phone’s settings, then try again.', 6000); return; }
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  const want = keyBytes(k.json.key);
  if (sub && sub.options && sub.options.applicationServerKey && new Uint8Array(sub.options.applicationServerKey).join() !== want.join()) { await sub.unsubscribe(); sub = null; }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want });
  const j = sub.toJSON();
  await syncer.writeJson(subFile(), { app: 'mungiz', endpoint: j.endpoint, keys: j.keys, at: Date.now(), device: iOS ? 'iPhone' : /Android/.test(navigator.userAgent) ? 'Android' : 'Browser' });
  localStorage.setItem('mungiz.push', '1'); paintBell();
  toast('🔔 Notifications on. A test one comes from your PC within about a minute.', 5000);
}
async function turnPushOff() {
  localStorage.removeItem('mungiz.push'); paintBell();
  try { const reg = await navigator.serviceWorker.ready; const s = await reg.pushManager.getSubscription(); if (s) await s.unsubscribe(); } catch {}
  try { if (signedIn()) await syncer.writeJson(subFile(), { app: 'mungiz', endpoint: null, at: Date.now() }); } catch {}
  toast('🔕 Notifications off.');
}
$('bellBtn').onclick = () => (pushOn() ? turnPushOff() : turnPushOn()).catch(e => toast('⚠ ' + (e.message || e), 5000));
paintBell();
