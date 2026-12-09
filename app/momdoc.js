// Minutes of Meeting document: one HTML template for the editable preview (Meetings window) and the PDF export (main).
// mom = { lang: 'ar'|'en'|'mixed', title, date, time, duration, location, prepared_by, attendees: [{ name, role }], objective,
//         agenda: [{ topic, discussion: [..], decisions: [..] }], actions: [{ action, owner, due, status }], open_issues: [..], next_meeting }
(function (root) {
  const L = {
    en: { doc: 'Minutes of Meeting', meeting: 'Meeting', date: 'Date', time: 'Time', duration: 'Duration', location: 'Location / platform', prepared: 'Prepared by',
      attendees: 'Attendees', no: '#', name: 'Name', role: 'Role / organization', objective: 'Objective', agenda: 'Agenda & discussion', discussion: 'Discussion',
      decisions: 'Decisions', actions: 'Action items', action: 'Action', owner: 'Owner', due: 'Due date', status: 'Status', open: 'Open issues', next: 'Next meeting',
      footer: 'Prepared with Mungiz', none: '—' },
    ar: { doc: 'محضر اجتماع', meeting: 'الاجتماع', date: 'التاريخ', time: 'الوقت', duration: 'المدة', location: 'المكان / المنصة', prepared: 'أعدّه',
      attendees: 'الحضور', no: '#', name: 'الاسم', role: 'الصفة / الجهة', objective: 'الهدف من الاجتماع', agenda: 'البنود والمناقشات', discussion: 'المناقشة',
      decisions: 'القرارات', actions: 'المهام والمتابعة', action: 'الإجراء المطلوب', owner: 'المسؤول', due: 'الموعد', status: 'الحالة', open: 'نقاط معلّقة', next: 'الاجتماع القادم',
      footer: 'أُعدّ بواسطة منجز', none: '—' },
  };
  const labels = (lang) => lang === 'ar' ? L.ar : lang === 'en' ? L.en
    : Object.fromEntries(Object.keys(L.en).map(k => [k, k === 'no' || k === 'none' ? L.en[k] : k === 'footer' ? L.en[k] : `${L.en[k]} · ${L.ar[k]}`]));
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const isAr = (s) => (String(s).match(/[؀-ۿ]/g) || []).length > (String(s).match(/[A-Za-z]/g) || []).length;

  const CSS = `
  @page { size: A4; margin: 16mm 14mm 18mm; }
  .mom { --ink: #1c1f2b; --muted: #5d6478; --line: #d9dce6; --brand: #2a2160; --brand2: #5b4bd6; --soft: #f3f2fb; --ok: #1f8f55;
    font: 10.5pt/1.55 'Segoe UI', 'Noto Sans Arabic', Tahoma, Arial, sans-serif; color: var(--ink); background: #fff; }
  .mom * { box-sizing: border-box; }
  .mom .hd { display: flex; align-items: center; gap: 14px; padding-bottom: 10px; border-bottom: 3px solid var(--brand); }
  .mom .hd img { max-height: 52px; max-width: 150px; object-fit: contain; }
  .mom .hd .co { flex: 1; min-width: 0; }
  .mom .hd .co .cn { font-size: 13pt; font-weight: 700; color: var(--brand); }
  .mom .hd .co .dt { font-size: 9pt; color: var(--muted); letter-spacing: .08em; text-transform: uppercase; }
  .mom h1 { font-size: 17pt; margin: 14px 0 10px; color: var(--ink); }
  .mom h2 { font-size: 11pt; margin: 18px 0 7px; color: #fff; background: var(--brand); padding: 5px 10px; border-radius: 4px; break-after: avoid; }
  .mom table { width: 100%; border-collapse: collapse; break-inside: auto; }
  .mom tr { break-inside: avoid; }
  .mom td, .mom th { border: 1px solid var(--line); padding: 5px 8px; vertical-align: top; text-align: start; }
  .mom th { background: var(--soft); color: var(--brand); font-weight: 700; font-size: 9.5pt; }
  .mom table.info td.k { width: 22%; background: var(--soft); color: var(--brand); font-weight: 600; font-size: 9.5pt; }
  .mom td.n, .mom th.n { width: 34px; text-align: center; color: var(--muted); }
  .mom .item { border: 1px solid var(--line); border-radius: 6px; padding: 8px 10px; margin-bottom: 8px; break-inside: avoid; }
  .mom .item .tp { font-weight: 700; color: var(--brand); margin-bottom: 4px; }
  .mom .item .sub { font-size: 9pt; color: var(--muted); font-weight: 600; margin-top: 4px; }
  .mom ul { margin: 2px 0; padding-inline-start: 20px; }
  .mom ul.dec li::marker { content: '✔  '; color: var(--ok); }
  .mom p { margin: 0; }
  .mom .st { display: inline-block; font-size: 8.5pt; padding: 1px 8px; border-radius: 10px; background: #fff4d6; color: #8a5a00; }
  .mom .st.done { background: #dcf5e7; color: var(--ok); }
  .mom .ft { margin-top: 18px; padding-top: 6px; border-top: 1px solid var(--line); font-size: 8pt; color: var(--muted); display: flex; justify-content: space-between; }
  .mom [contenteditable] { outline: none; border-radius: 3px; min-width: 20px; display: inline-block; }
  .mom td > [contenteditable], .mom li > [contenteditable], .mom p[contenteditable], .mom .tp[contenteditable] { display: block; }
  .mom [contenteditable]:hover { background: #f6f5ff; } .mom [contenteditable]:focus { background: #eeebff; box-shadow: 0 0 0 1px var(--brand2); }
  .mom [contenteditable]:empty::before { content: '…'; color: #b5b9c7; }
  .mom .ed { display: inline-flex; gap: 4px; margin-top: 4px; }
  .mom .ed button { font: 9pt 'Segoe UI', sans-serif; border: 1px dashed #b9b4ee; background: #faf9ff; color: var(--brand2); border-radius: 5px; padding: 1px 8px; cursor: pointer; }
  .mom .x { border: 0; background: none; color: #c0465a; cursor: pointer; font-size: 11pt; padding: 0 4px; float: inline-end; }
  `;

  // editable: wrap a value so the Meetings window can edit it in place (data-p = path inside mom)
  function html(mom, { editable = false, company = '', logo = '' } = {}) {
    const T = labels(mom.lang), dirDoc = mom.lang === 'ar' || (mom.lang !== 'en' && isAr([mom.title, mom.objective].join(' '))) ? 'rtl' : 'ltr';
    const v = (p, val, tag = 'span') => editable ? `<${tag} contenteditable="true" dir="auto" data-p="${p}">${esc(val)}</${tag}>` : `<${tag} dir="auto">${esc(val) || T.none}</${tag}>`;
    const x = (p) => editable ? `<button class="x" data-del="${p}" title="Remove">×</button>` : '';
    const add = (p, label) => editable ? `<div class="ed"><button data-add="${p}">＋ ${label}</button></div>` : '';
    const bullets = (p, arr, cls = '') => (arr || []).length || editable
      ? `<ul class="${cls}">${(arr || []).map((s, i) => `<li>${x(`${p}.${i}`)}${v(`${p}.${i}`, s)}</li>`).join('')}</ul>` : '';
    const info = [['meeting', 'title'], ['date', 'date'], ['time', 'time'], ['duration', 'duration'], ['location', 'location'], ['prepared', 'prepared_by']];
    const att = mom.attendees || [], act = mom.actions || [], ag = mom.agenda || [];
    const done = (s) => /done|closed|complete|تم|منته|مكتمل/i.test(s || '');
    return `<div class="mom" dir="${dirDoc}">
  <div class="hd">${logo ? `<img src="${esc(logo)}" alt="">` : ''}<div class="co">${company ? `<div class="cn" dir="auto">${esc(company)}</div>` : ''}<div class="dt">${esc(T.doc)}</div></div></div>
  <h1>${v('title', mom.title)}</h1>
  <table class="info">${info.map(([k, p]) => `<tr><td class="k">${esc(T[k])}</td><td>${v(p, mom[p])}</td></tr>`).join('')}</table>
  <h2>${esc(T.attendees)}</h2>
  <table><tr><th class="n">${esc(T.no)}</th><th>${esc(T.name)}</th><th>${esc(T.role)}</th></tr>
  ${att.map((a, i) => `<tr><td class="n">${i + 1}</td><td>${x(`attendees.${i}`)}${v(`attendees.${i}.name`, a.name)}</td><td>${v(`attendees.${i}.role`, a.role)}</td></tr>`).join('')}</table>
  ${add('attendees', T.name)}
  ${mom.objective || editable ? `<h2>${esc(T.objective)}</h2>${v('objective', mom.objective, 'p')}` : ''}
  <h2>${esc(T.agenda)}</h2>
  ${ag.map((a, i) => `<div class="item">${x(`agenda.${i}`)}<div class="tp">${i + 1}. ${v(`agenda.${i}.topic`, a.topic)}</div>
    ${(a.discussion || []).length || editable ? `<div class="sub">${esc(T.discussion)}</div>${bullets(`agenda.${i}.discussion`, a.discussion)}${add(`agenda.${i}.discussion`, T.discussion)}` : ''}
    ${(a.decisions || []).length || editable ? `<div class="sub">${esc(T.decisions)}</div>${bullets(`agenda.${i}.decisions`, a.decisions, 'dec')}${add(`agenda.${i}.decisions`, T.decisions)}` : ''}</div>`).join('')}
  ${add('agenda', T.agenda)}
  <h2>${esc(T.actions)}</h2>
  <table><tr><th class="n">${esc(T.no)}</th><th>${esc(T.action)}</th><th style="width:20%">${esc(T.owner)}</th><th style="width:15%">${esc(T.due)}</th><th style="width:13%">${esc(T.status)}</th></tr>
  ${act.map((a, i) => `<tr><td class="n">${i + 1}</td><td>${x(`actions.${i}`)}${v(`actions.${i}.action`, a.action)}</td><td>${v(`actions.${i}.owner`, a.owner)}</td><td>${v(`actions.${i}.due`, a.due)}</td>
    <td>${editable ? v(`actions.${i}.status`, a.status) : `<span class="st ${done(a.status) ? 'done' : ''}">${esc(a.status || T.none)}</span>`}</td></tr>`).join('')}</table>
  ${add('actions', T.action)}
  ${(mom.open_issues || []).length || editable ? `<h2>${esc(T.open)}</h2>${bullets('open_issues', mom.open_issues)}${add('open_issues', T.open)}` : ''}
  ${mom.next_meeting || editable ? `<h2>${esc(T.next)}</h2>${v('next_meeting', mom.next_meeting, 'p')}` : ''}
  <div class="ft"><span>${esc(T.footer)}</span><span dir="ltr">${esc(mom.date || '')}</span></div>
</div>`;
  }

  // a whole printable page (PDF export)
  const page = (mom, opts) => `<!doctype html><html><head><meta charset="utf-8"><title>${esc(mom.title || 'Minutes of Meeting')}</title><style>body{margin:0}${CSS}</style></head><body>${html(mom, opts)}</body></html>`;

  // edit helpers on the mom object (paths like "agenda.0.decisions.2")
  function at(obj, p) { const k = p.split('.'); let o = obj; for (let i = 0; i < k.length - 1; i++) o = o[/^\d+$/.test(k[i]) ? +k[i] : k[i]]; return [o, /^\d+$/.test(k[k.length - 1]) ? +k[k.length - 1] : k[k.length - 1]]; }
  function setPath(mom, p, val) { const [o, k] = at(mom, p); o[k] = val; }
  function delPath(mom, p) { const [o, k] = at(mom, p); if (Array.isArray(o)) o.splice(k, 1); }
  function addTo(mom, p) {
    const [o, k] = at(mom, p); o[k] = o[k] || [];
    const blank = p === 'attendees' ? { name: '', role: '' } : p === 'agenda' ? { topic: '', discussion: [''], decisions: [] } : p === 'actions' ? { action: '', owner: '', due: '', status: '' } : '';
    o[k].push(blank);
  }

  const api = { labels, html, page, CSS, setPath, delPath, addTo, isAr };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.MomDoc = api;
})(typeof window !== 'undefined' ? window : globalThis);
