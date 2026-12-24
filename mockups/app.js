/* Inky Letters mockups: view layer. Plain script, no dependencies. Everything here is synthetic. */
'use strict';

/* ------------------------------------------------------------ helpers */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const ic = (n, c = '') => `<svg class="i ${c}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[n] || ''}</svg>`;

const abtn = (act, arg, inner, cls = '', label = '', extra = '') =>
  `<button class="${cls}" data-act="${act}" data-arg="${esc(arg ?? '')}"${label ? ` aria-label="${esc(label)}"` : ''} ${extra}>${inner}</button>`;

const NOTE_BY_TITLE = Object.fromEntries(NOTES.map((n) => [n[0], n]));
const FOLDERS = ['Projects', 'Notes', 'Notes/Kitchen', 'Ideas', 'People', 'Inbox', 'Journal', 'Journal/2026', 'Archive'];
const TOPS = ['Projects', 'Notes', 'Ideas', 'People', 'Inbox', 'Journal', 'Archive'];
const topOf = (f) => f.split('/')[0];
const depth = (f) => f.split('/').length - 1;
const pathShow = (f) => f.split('/').join(' / ');
const inFolder = (n, f) => n[1] === f || n[1].startsWith(f + '/');
const CUR = 'Slow software';
const TODAY_PATH = 'Journal/2026/2026-12-19.md';
const flag = (id, tip = '') => `<span class="flag" title="${esc(tip)}">${id}</span>`;

function ageMin(a) {
  if (a === 'today') return 0.5;
  const m = /^(\d+) (min|h|d|y)$/.exec(a);
  if (!m) return 1e9;
  return +m[1] * { min: 1, h: 60, d: 1440, y: 525600 }[m[2]];
}
function incoming(title) { return NOTES.filter((n) => n[3].includes(title)).map((n) => n[0]); }

/* ------------------------------------------------------------ state */
const S = {
  screen: 'editor',
  sheet: null,
  device: 'desktop',
  sync: 'synced',
  flags: true,
  kb: false,
  doc: DOC0.slice(),
  active: null,
  activeDev: null,
  listTab: 'notes',
  openFolders: { Projects: true, Notes: true, Journal: true, 'Journal/2026': false },
  panelTab: 'links',
  query: 'slow',
  qFolder: null,
  qTag: null,
  swq: '',
  swi: 0,
  capText: 'Ask Maya whether the studio has a projector for the workshop talk',
  capDest: 'note',
  capFolder: 'Inbox',
  capTitle: '',
  capLog: false,
  folderMenu: false,
  menu: false,
  delDialog: false,
  extra: [],
  bookmarks: BOOKMARKS0.slice(),
  smartGone: {},
  inbox: INBOX.slice(),
  setSec: null,
  vineOpen: { 1: true },
  pins: ['new', 'capture-today'],
  recents: ['inbox', 'graph', 'sync'],
  lit: LIT.map((s) => ({ ...s, quotes: s.quotes.map((q) => ({ ...q })) })), litOpen: null, listen: false, playing: false,
  palMenu: null,
  gSugg: false,
  gOrph: false,
  opt: { vines: true, editorBar: true, suggest: true, contacts: true, bookmarkHints: true, embeddings: true, widgets: true, readFirst: false, props: true, litTo: 'slip', dayStart: '0', tz: 'America/New_York', capLog: false, defDest: 'note', folderMode: 'inbox' },
  daily: DAILY_ENTRIES.slice(),
  versions: HISTORY.slice(),
  histSel: 7,
  restoreAsk: false,
  cfPick: null,
  cfH1: null,
  cfTab: 'ours',
  cfDone: false,
  gHidden: {},
  gSel: null,
  gScope: 'vault',
  gZoom: 1,
  gList: false,
  gLabels: true,
  trash: TRASH.slice(),
  firstPct: 57,
  linked: {},
  tweaks: { accent: '#d9a066', prose: 'serif', col: 680, fs: 17, lh: 1.7 },
  demo: 'none',
  persist: true,
  upd: 'uptodate',
  rimg: false,
  pe: null,
  pa: null,
  pnote: '',
  pundo: null,
};
try { Object.assign(S.tweaks, JSON.parse(localStorage.getItem('ink-tweaks') || '{}')); } catch (e) { /* storage may be blocked */ }

/* ------------------------------------------------------------ inline markdown */
function inline(src) {
  let s = esc(src);
  const codes = [];
  s = s.replace(/`([^`]+)`/g, (m, c) => { codes.push(c); return '\u0000' + (codes.length - 1) + '\u0000'; });
  s = s.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (m, t, l) => {
    const ok = NOTE_BY_TITLE[t];
    return `<span class="wl${ok ? '' : ' dangling'}" data-act="open" data-arg="${t}">${l || t}</span>${ok ? '' : '<span class="dangling-hint">create</span>'}`;
  });
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
  s = s.replace(/==([^=]+)==/g, '<mark>$1</mark>');
  s = s.replace(/~~([^~]+)~~/g, '<s>$1</s>');
  s = s.replace(/\$([^$\s][^$]*)\$/g, (m, x) => `<span class="math-i">${x.replace(/\^(\w+)/g, '<sup>$1</sup>').replace(/_(\w+)/g, '<sub>$1</sub>')}</span>`);
  s = s.replace(/\[\^(\d+)\]/g, (m, n) => `<sup class="vn${S.vineOpen[n] ? ' on' : ''}" data-act="vine" data-arg="${n}" role="button" tabindex="0" aria-label="Margin note ${n}">${n}</sup>`);
  s = s.replace(/(^|\s)#([a-z][\w/-]*)/gi, '$1<span class="tg">#$2</span>');
  s = s.replace(/\u0000(\d+)\u0000/g, (m, i) => `<code class="inl">${codes[i]}</code>`);
  return s;
}

/* ------------------------------------------------------------ block rendering */
function kind(raw) {
  if (/^---\n[\s\S]*\n---$/.test(raw)) return 'fm';
  if (/^#{1,3} /.test(raw)) return 'h';
  if (/^- \[[ x]\] /.test(raw)) return 'task';
  if (/^- /.test(raw)) return 'li';
  if (/^> \[!/.test(raw)) return 'callout';
  if (/^>/.test(raw)) return 'quote';
  if (/^\[\^\d+\]: /.test(raw)) return 'vinedef';
  if (/^```widget/.test(raw)) return 'widget';
  if (/^```mermaid/.test(raw)) return 'mermaid';
  if (/^```/.test(raw)) return 'code';
  if (/^\$\$/.test(raw)) return 'math';
  if (/^\|/.test(raw)) return 'table';
  if (/^!\[[^\]]*\]\(https?:\/\//.test(raw)) return 'rimage';
  if (/^!\[\[.*\.(png|jpe?g|webp|gif)\]\]$/i.test(raw)) return 'image';
  if (/^!\[\[/.test(raw)) return 'embed';
  if (/^---$/.test(raw)) return 'hr';
  return 'p';
}

function fmLine(l) {
  const m = /^([\w-]+):\s*(.*)$/.exec(l);
  if (!m) return null;
  const list = /^\[(.*)\]$/.exec(m[2]);
  return { key: m[1], raw: m[2], list: !!list, items: list ? list[1].split(',').map((x) => x.trim()).filter(Boolean) : null };
}
function fmHTML(raw) {
  const ro = S.screen === 'reading';
  const rows = raw.split('\n').map((l, idx) => {
    const f = idx > 0 && fmLine(l);
    if (!f) return '';
    const k = esc(f.key);
    if (S.pe && S.pe.i === idx && !ro) {
      return `<div class="row edit"><span class="k">${k}</span><span class="pedit"><input data-in="pv" aria-label="Value of ${k}" value="${esc(S.pe.val)}" autocomplete="off" spellcheck="false">${S.pe.list ? '<span class="note">Separate with commas.</span>' : ''}<span class="row2">${abtn('psave', '', ic('check', 'sm') + ' Save', 'btn pri sm')}${abtn('pcancel', '', 'Cancel', 'btn sm')}</span></span></div>`;
    }
    const html = f.list
      ? f.items.map((v) => `<span class="tg">${f.key === 'tags' ? '#' : ''}${esc(v)}</span>`).join('')
      : `<span>${esc(f.raw)}</span>`;
    const ctl = ro ? '' : `<span class="pctl">${abtn('pedit', idx, ic('pen', 'sm'), 'ibtn sm', 'Edit ' + f.key)}${abtn('pdel', idx, ic('x', 'sm'), 'ibtn sm', 'Remove ' + f.key)}</span>`;
    return `<div class="row"><span class="k">${k}</span><span class="vals">${html}</span>${ctl}</div>`;
  }).join('');
  const add = ro ? '' : S.pa
    ? `<div class="padd"><span class="pedit"><input data-in="pak" aria-label="New property name" placeholder="name" value="${esc(S.pa.key)}" autocomplete="off" spellcheck="false"><input data-in="pav" aria-label="New property value" placeholder="value" value="${esc(S.pa.val)}" autocomplete="off" spellcheck="false">${S.pa.err ? `<span class="perr" role="alert">${esc(S.pa.err)}</span>` : ''}<span class="row2">${abtn('paddsave', '', ic('check', 'sm') + ' Add', 'btn pri sm')}${abtn('pcancel', '', 'Cancel', 'btn sm')}</span></span></div>`
    : `<div class="padd">${abtn('padd', '', ic('plus', 'sm') + ' Add property', 'btn sm')}</div>`;
  const foot = ro ? '' : `<div class="pnote note"><span>${S.pnote ? esc(S.pnote) : 'Only the line you change is rewritten. Every other line stays exactly as written.'}</span>${S.pnote ? abtn('go', 'history', 'See History', 'btn sm') : ''}</div>`;
  return `<div class="props"><div class="head">${ic('doc', 'sm')} Properties</div>${rows}${add}${foot}</div>`;
}

function hl(code) {
  const re = /(\/\/.*$)|("(?:[^"\\\n]|\\.)*")|\b(func|return|if|for|range|var|const|type|struct|package|import)\b|\b(\d+)\b|\b([A-Za-z_]\w*)(?=\()/gm;
  let out = '', last = 0, m;
  while ((m = re.exec(code))) {
    out += esc(code.slice(last, m.index));
    const cls = m[1] ? 'c' : m[2] ? 's' : m[3] ? 'k' : m[4] ? 'n' : 'f';
    out += `<span class="${cls}">${esc(m[0])}</span>`;
    last = re.lastIndex;
  }
  return out + esc(code.slice(last));
}

function mermaidSVG(raw) {
  const lines = raw.split('\n').slice(1, -1);
  const edges = [], order = [];
  lines.slice(1).forEach((l) => {
    const m = /^\s*(\w[\w ]*?)\s*-->\s*(\w[\w ]*?)\s*$/.exec(l);
    if (m) { edges.push([m[1], m[2]]); [m[1], m[2]].forEach((n) => { if (!order.includes(n)) order.push(n); }); }
  });
  if (!order.length) return '<div class="mermaid"><p>Empty diagram</p></div>';
  const lvl = Object.fromEntries(order.map((n) => [n, 0]));
  edges.forEach(([a, b]) => { if (order.indexOf(b) > order.indexOf(a)) lvl[b] = Math.max(lvl[b], lvl[a] + 1); });
  const W = 120, H = 38, GX = 44;
  const pos = Object.fromEntries(order.map((n) => [n, { x: 12 + lvl[n] * (W + GX), y: 12 }]));
  const width = 24 + (Math.max(...Object.values(lvl)) + 1) * (W + GX) - GX;
  let g = '';
  edges.forEach(([a, b]) => {
    const A = pos[a], B = pos[b];
    if (order.indexOf(b) > order.indexOf(a)) {
      const x1 = A.x + W, x2 = B.x, y = A.y + H / 2;
      g += `<path d="M${x1} ${y}H${x2 - 6}"/><polygon points="${x2},${y} ${x2 - 7},${y - 4} ${x2 - 7},${y + 4}"/>`;
    } else {
      const x1 = A.x + W / 2, x2 = B.x + W / 2, y = A.y + H;
      g += `<path d="M${x1} ${y}C${x1} ${y + 44} ${x2} ${y + 44} ${x2} ${y + 6}"/><polygon points="${x2},${y} ${x2 - 4},${y + 7} ${x2 + 4},${y + 7}"/>`;
    }
  });
  order.forEach((n) => { const P = pos[n]; g += `<rect class="bx" x="${P.x}" y="${P.y}" width="${W}" height="${H}" rx="9"/><text x="${P.x + W / 2}" y="${P.y + H / 2 + 4.5}" text-anchor="middle">${esc(n)}</text>`; });
  return `<div class="mermaid"><svg viewBox="0 0 ${width} 100" role="img" aria-label="Diagram: ${esc(order.join(' to '))}">${g}</svg></div>`;
}

function mathHTML(raw) {
  const inner = raw.replace(/^\$\$\s*|\s*\$\$$/g, '');
  const m = esc(inner)
    .replace(/\\bar\{(\w+)\}/g, '<span class="bar">$1</span>')
    .replace(/\\frac\{([^}]*)\}\{([^}]*)\}/g, '<span class="fr"><span>$1</span><span>$2</span></span>')
    .replace(/\\sum_\{([^}]*)\}\^\{([^}]*)\}/g, '&Sigma;<sub>$1</sub><sup>$2</sup>')
    .replace(/(\w)_(\w)/g, '$1<sub>$2</sub>');
  return `<div class="mathblk">${m}</div>`;
}

function tableHTML(raw) {
  const rows = raw.split('\n').map((r) => r.replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
  const head = rows[0], body = rows.slice(2);
  return `<div class="tablewrap"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

function trailSVG() {
  return `<svg viewBox="0 0 600 190" role="img" aria-label="Synthetic contour sketch of a trail loop"><rect width="600" height="190" fill="#1a1612"/>
  <g fill="none" stroke="#3a3128" stroke-width="1.2"><path d="M0 150C90 120 150 160 240 130S420 90 600 120"/><path d="M0 120C80 90 160 130 250 100S430 60 600 90"/><path d="M0 90C70 60 170 100 260 70S440 30 600 60"/><path d="M0 60C60 36 180 70 270 42S450 6 600 32"/></g>
  <path d="M70 160C130 120 190 150 250 110S360 60 430 80S520 70 540 40" fill="none" stroke="#d9a066" stroke-width="2.4" stroke-dasharray="7 5" stroke-linecap="round"/>
  <circle cx="70" cy="160" r="5" fill="#d9a066"/><circle cx="540" cy="40" r="5" fill="#15120f" stroke="#d9a066" stroke-width="2"/></svg>`;
}


/* ---- widgets: a fenced block whose first line is the word widget and a name */
function openTasks() {
  const live = S.doc.filter((r) => /^- \[ \] /.test(r)).map((r) => [r.replace(/^- \[ \] /, ''), 'Slow software']);
  return live.concat([['Book the studio for January', 'Weekend workshop'], ['Refill the stove fuel', 'Packing list']]);
}
function widgetHTML(raw) {
  const ls = raw.split('\n');
  const name = (/^```widget\s+(\w+)/.exec(ls[0]) || [])[1] || 'unknown';
  const wrap = (icon, title, body, foot = '') => `<div class="widget"><div class="wt">${ic(icon, 'sm')}<b>${title}</b><span class="wn">widget ${esc(name)}</span></div>${body}${foot ? `<div class="wf">${foot}</div>` : ''}</div>`;
  if (name === 'tasks') {
    const t = openTasks();
    return wrap('checks', 'Open tasks', `<ul>${t.map(([x, from]) => `<li><span>${inline(x)}</span><span class="from">${esc(from)}</span></li>`).join('')}</ul>`, `${t.length} open across the vault`);
  }
  if (name === 'recent') {
    return wrap('clock', 'Recently edited', `<ul>${NOTES.filter((n) => n[1] !== 'Inbox').sort((a, b) => ageMin(a[5]) - ageMin(b[5])).slice(0, 4).map((n) => `<li><span class="wl" data-act="open" data-arg="${esc(n[0])}">${esc(n[0])}</span><span class="from">${n[5]}</span></li>`).join('')}</ul>`);
  }
  if (name === 'inbox') {
    return wrap('inbox', 'Slip box', `<ul>${inboxList().slice(0, 3).map((x) => `<li><span>${esc(x.title)}</span><span class="from">${x.age}</span></li>`).join('') || '<li><span>Nothing waiting</span></li>'}</ul>`, `<button class="wl" data-act="go" data-arg="inbox">${S.inbox.length} waiting. Process them</button>`);
  }
  if (name === 'bookmarks') {
    return wrap('bookmark', 'Bookmarks', `<ul>${S.bookmarks.map((b) => `<li><span>${esc(b.title)}</span><span class="from">${b.kind}</span></li>`).join('')}</ul>`);
  }
  return wrap('widget', 'Unknown widget', `<p class="note">No widget called "${esc(name)}". Known: tasks, recent, inbox, bookmarks.</p>`);
}

function renderBlock(raw, i) {
  switch (kind(raw)) {
    case 'fm': return fmHTML(raw);
    case 'h': { const m = /^(#{1,3}) (.*)$/.exec(raw); return `<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`; }
    case 'task': {
      const on = /^- \[x\]/.test(raw);
      const txt = raw.replace(/^- \[[ x]\] /, '');
      return `<div class="tasks"><button class="cb ${on ? 'on' : ''}" data-act="task" data-arg="${i}" aria-pressed="${on}" aria-label="${on ? 'Mark not done' : 'Mark done'}">${on ? ic('check', 'sm') : ''}</button><span class="${on ? 'done' : ''}">${inline(txt)}</span></div>`;
    }
    case 'li': return `<div class="li"><span>${inline(raw.slice(2))}</span></div>`;
    case 'quote': return `<blockquote class="quote">${inline(raw.replace(/^>\s?/gm, ''))}</blockquote>`;
    case 'callout': {
      const ls = raw.split('\n');
      const m = /^> \[!(\w+)\]\s*(.*)$/.exec(ls[0]);
      const type = m[1].toLowerCase();
      const body = ls.slice(1).map((l) => l.replace(/^>\s?/, '')).join(' ');
      return `<div class="callout ${type}"><div class="ct">${ic(type === 'warning' ? 'alert' : type === 'tip' ? 'tip' : 'info', 'sm')} ${esc(m[2] || type)}</div><div>${inline(body)}</div></div>`;
    }
    case 'vinedef': { const m = /^\[\^(\d+)\]:\s*([\s\S]*)$/.exec(raw); return `<div class="vine"><span class="vn">${m[1]}</span><span>${inline(m[2]) || '<em>Write the margin note</em>'}</span></div>`; }
    case 'widget': return widgetHTML(raw);
    case 'mermaid': return mermaidSVG(raw);
    case 'code': {
      const ls = raw.split('\n');
      const lang = ls[0].replace('```', '') || 'text';
      return `<div class="codeblk"><div class="lang">${esc(lang)}</div><pre>${hl(ls.slice(1, ls[ls.length - 1] === '```' ? -1 : undefined).join('\n'))}</pre></div>`;
    }
    case 'math': return mathHTML(raw);
    case 'table': return tableHTML(raw);
    case 'rimage': return rimageHTML(raw);
    case 'image': { const f = /!\[\[(.*)\]\]/.exec(raw)[1]; return `<figure class="imgfig">${trailSVG()}<figcaption>${esc(f)}</figcaption></figure>`; }
    case 'embed': {
      const t = /!\[\[([^\]|]*)/.exec(raw)[1];
      const n = NOTE_BY_TITLE[t];
      return `<div class="callout embed"><div class="ct">${ic('doc', 'sm')} ${esc(t)}<span class="emb">embedded note</span></div><div>${n ? esc(n[4]) : 'This note does not exist yet.'}</div></div>`;
    }
    case 'hr': return '<hr>';
    default: return raw.trim() ? `<p>${inline(raw)}</p>` : '<p>&nbsp;</p>';
  }
}

/* A remote image never loads on its own (G13): no request leaves the device until you tap Load. */
function rimageHTML(raw) {
  const m = /^!\[([^\]]*)\]\(https?:\/\/([^/)\s]+)[^)]*\)$/.exec(raw);
  const alt = m ? m[1] : 'Image', host = m ? m[2] : 'example.test';
  if (S.rimg) return `<figure class="imgfig">${trailSVG()}<figcaption><span>${esc(alt)}, from ${esc(host)}</span>${abtn('rimg', '', 'Block again', 'btn sm')}</figcaption></figure>`;
  return `<div class="rimg" role="group" aria-label="Image not loaded">${ic('image')}<div class="rtxt"><b>${esc(alt)}</b><span>Image from ${esc(host)}. It has not loaded, so that site cannot tell you opened this note.</span></div>${abtn('rimg', '', 'Load image from ' + esc(host), 'btn sm')}</div>`;
}

function blockInner(i, dev) {
  const raw = S.doc[i];
  if (S.active === i && S.activeDev === dev && S.screen !== 'reading') {
    return `<div class="raw" contenteditable="plaintext-only" spellcheck="false" data-i="${i}" aria-label="Markdown source of this block">${esc(raw)}</div><span class="rawhint">markdown</span>`;
  }
  return renderBlock(raw, i);
}

/* ------------------------------------------------------------ chrome pieces */
function chip(p) {
  const m = { synced: 'Synced', syncing: 'Syncing', offline: 'Offline, 3 changes waiting', conflict: '1 conflict to resolve', failed: 'Could not send 2 changes, will retry', stuck: 'A change has waited 2 days to send' }[S.sync];
  return `<button class="sdot ${syncDot()}" data-act="go" data-arg="${S.sync === 'conflict' ? 'conflict' : 'prefs'}" aria-label="Sync status: ${m}" title="${m}"><i></i></button>`;
}

function syncDot() { return { synced: '', syncing: 'sync', offline: 'off', conflict: 'conf', failed: 'conf', stuck: 'conf' }[S.sync]; }

function rail() {
  const cur = (ids) => (ids.includes(S.screen) && !S.sheet ? 'true' : 'false');
  const n = inboxList().length;
  return `<nav class="rail" aria-label="Main">
    ${abtn('go', 'editor', 'I', 'logo', 'Inky Letters, back to the note', `style="width:44px;height:36px" title="Inky Letters ${BUILD}"`)}
    <button class="rbtn" data-act="go" data-arg="notes" aria-label="Notes" aria-current="${cur(['notes'])}">${ic('notes')}</button>
    <button class="rbtn" data-act="go" data-arg="search" aria-label="Search" aria-current="${cur(['search'])}">${ic('search')}</button>
    <button class="rbtn" data-act="go" data-arg="daily" aria-label="Today" aria-current="${cur(['daily'])}">${ic('daily')}</button>
    <button class="rbtn" data-act="go" data-arg="inbox" aria-label="Slip box" aria-current="${cur(['inbox'])}">${ic('inbox')}${n ? '<span class="badge dot"></span>' : ''}</button>
    <button class="rbtn" data-act="go" data-arg="literature" aria-label="Literature" aria-current="${cur(['literature'])}">${ic('book')}</button>
    <button class="rbtn" data-act="go" data-arg="graph" aria-label="Graph" aria-current="${cur(['graph'])}">${ic('graph')}</button>
    <button class="rbtn cap" data-act="capnew" aria-label="New note. Hold for commands." title="Tap to capture, hold for commands">${ic('plus')}</button>
    <span class="spacer"></span>
    <button class="rbtn" data-act="go" data-arg="prefs" aria-label="Settings" aria-current="${cur(['prefs', 'trash', 'firstsync', 'conflict'])}">${ic('prefs')}<span class="dot ${syncDot()}"></span></button>
  </nav>`;
}

function tabbar() {
  const t = (id, icon, label, ids) => `<button class="tb" data-act="go" data-arg="${id}" aria-current="${ids.includes(S.screen) && !S.sheet}">${ic(icon)}<span>${label}</span></button>`;
  return `<nav class="tabbar" aria-label="Main">
    ${t('notes', 'notes', 'Notes', ['notes'])}
    ${t('search', 'search', 'Search', ['search'])}
    <button class="tb cap" data-act="capnew" aria-label="New note. Hold for commands." title="Tap to capture, hold for commands"><span class="circ">${ic('plus')}</span></button>
    ${t('daily', 'daily', 'Today', ['daily'])}
    ${t('more', 'dots', 'More', ['more', 'inbox', 'literature', 'graph', 'trash', 'prefs', 'conflict', 'firstsync'])}
  </nav>`;
}

/* ---- suggestions: people from the contact book, links to bookmark, related notes */
const SUGGESTED_FOR_CUR = [['Capture gestures', 0.74], ['Keyboard shortcuts I use', 0.55], ['Loose thought about doors', 0.48]];
const closeness = (x) => (x >= 0.7 ? 'Close match' : 'Related');
function smartItems() {
  if (!S.opt.suggest) return [];
  const out = [];
  if (S.opt.contacts && !S.smartGone.maya && S.doc.some((r) => /\bMaya\b(?! Chen)/.test(r) && !/\[\[Maya/.test(r))) out.push({ id: 'maya', icon: 'user', text: 'Maya is in your contacts', act: 'Link to Maya Chen' });
  if (S.opt.bookmarkHints && !S.smartGone.url && !S.bookmarks.some((b) => b.title === 'example.org/essays/slow-web') && S.doc.some((r) => /https?:\/\//.test(r))) out.push({ id: 'url', icon: 'bookmark', text: 'Pasted link in this note', act: 'Save as bookmark' });
  if (!S.smartGone.rel && !S.linked['Capture gestures']) out.push({ id: 'rel', icon: 'sparkles', text: 'Close match: Capture gestures', act: 'Link it' });
  if (!S.smartGone.fav && !S.bookmarks.some((b) => b.title === CUR && b.kind === 'note')) out.push({ id: 'fav', icon: 'bookmark', text: 'Opened 9 times this month', act: 'Bookmark this note' });
  return out;
}
function smartRow(p) {
  const it = smartItems().slice(0, p ? 2 : 3);
  if (!it.length) return '';
  return `<div class="smart" role="region" aria-label="Suggestions">${it.map((x) => `<span class="sg">${ic(x.icon, 'sm')}<span class="gt">${esc(x.text)}</span>${abtn('smart', x.id + ':apply', esc(x.act), 'sgo')}${abtn('smart', x.id + ':dismiss', ic('x', 'sm'), 'sgx', 'Dismiss')}</span>`).join('')}</div>`;
}
function applySmart(id, how) {
  if (how === 'dismiss') { S.smartGone[id] = true; render(); return; }
  S.smartGone[id] = true;
  if (id === 'maya') { const i = S.doc.findIndex((r) => /\bMaya\b(?! Chen)/.test(r) && !/\[\[Maya/.test(r)); S.doc[i] = S.doc[i].replace(/\bMaya\b(?! Chen)/, '[[Maya Chen|Maya]]'); toast('Linked Maya to her contact note'); }
  if (id === 'url') { S.bookmarks.push({ title: 'example.org/essays/slow-web', kind: 'url' }); toast('Saved as a bookmark'); }
  if (id === 'rel') linkSuggested('Capture gestures');
  if (id === 'fav') { S.bookmarks.unshift({ title: CUR, kind: 'note' }); toast('Bookmarked'); }
  render();
}
function linkSuggested(t) {
  S.linked[t] = true;
  const last = S.doc.length - 1;
  if (/^Related: /.test(S.doc[last])) S.doc[last] += ', [[' + t + ']]'; else S.doc.push('Related: [[' + t + ']]');
  toast('Linked "' + t + '". One new version for this note.');
}

/* ---- format bar, shared by the desktop editor, the quick capture sheet and the phone keyboard accessory */
const FMT = [
  ['bold', 'bold', 'Bold', 'Ctrl+B'], ['italic', 'italic', 'Italic', 'Ctrl+I'], ['mark', 'mark', 'Highlight', 'Ctrl+Shift+H'],
  ['link', 'link', 'Link a note', 'Ctrl+K'], ['tag', 'hash', 'Tag', ''], ['task', 'task', 'Task', 'Ctrl+Shift+T'],
  ['callout', 'info', 'Callout', 'Ctrl+Shift+C'], ['vine', 'sup', 'Margin note', 'Ctrl+Alt+M'], ['bookmark', 'bookmark', 'Bookmark', 'Ctrl+D'],
];
function fmtButtons(withKeys) {
  return FMT.map(([id, icon, label, key]) => abtn('fmt', id, ic(icon), 'fb', label + (key && withKeys ? ' (' + key + ')' : ''), `title="${esc(label + (key ? ', ' + key : ''))}"`)).join('');
}
function fmtbar() {
  return `<div class="fmtbar" role="toolbar" aria-label="Format">${fmtButtons(true)}<span class="grow"></span><span class="hintk">${ic('keyboard', 'sm')} Shortcuts work too</span></div>`;
}
function nextVine(text) { const ns = [...text.matchAll(/\[\^(\d+)\]:/g)].map((m) => +m[1]); return (ns.length ? Math.max(...ns) : 0) + 1; }
function applyFmt(id) {
  S.menu = false;
  const cap = S.sheet === 'capture';
  const ta = cap ? $('[data-in="cap"]') : null;
  const raw = cap ? null : $('.raw');
  if (id === 'bookmark') {
    if (cap) { S.capBookmark = !S.capBookmark; render(); toast(S.capBookmark ? 'Will be bookmarked when sent' : 'Bookmark removed'); return; }
    const has = S.bookmarks.findIndex((b) => b.title === CUR && b.kind === 'note');
    if (has >= 0) { S.bookmarks.splice(has, 1); toast('Bookmark removed'); } else { S.bookmarks.unshift({ title: CUR, kind: 'note' }); toast('Bookmarked "' + CUR + '"'); }
    render(); return;
  }
  if (!ta && !raw) { toast('Click a block first, then format it'); return; }
  const wrap = { bold: ['**', '**'], italic: ['*', '*'], mark: ['==', '=='], link: ['[[', ']]'], tag: ['#', ''], task: ['- [ ] ', ''], callout: ['> [!note] ', '\n> '] }[id];
  if (ta) {
    const a = ta.selectionStart, b = ta.selectionEnd, sel = ta.value.slice(a, b);
    if (id === 'vine') {
      const n = nextVine(ta.value);
      ta.setRangeText('[^' + n + ']', a, b, 'end');
      ta.value = ta.value.replace(/\s*$/, '') + '\n\n[^' + n + ']: ';
    } else ta.setRangeText(wrap[0] + sel + wrap[1], a, b, 'end');
    S.capText = ta.value; ta.focus();
    $$('[data-in="capbtn"]').forEach((x) => { x.disabled = !S.capText.trim(); });
    updateCapSuggest();
    return;
  }
  raw.focus();
  const sel = getSelection().toString();
  if (id === 'vine') {
    const n = nextVine(S.doc.join('\n'));
    document.execCommand('insertText', false, '[^' + n + ']');
    const i = +raw.dataset.i;
    S.doc[i] = raw.innerText.replace(/\n$/, '');
    S.doc.splice(i + 1, 0, '[^' + n + ']: ');
    S.vineOpen[n] = true;
    S.active = i + 1; S.focusNext = true; render();
    return;
  }
  document.execCommand('insertText', false, wrap[0] + sel + wrap[1]);
}

function strip(p) {
  const n = NOTE_BY_TITLE[CUR];
  return `<div class="strip">
    <button data-act="go" data-arg="links" aria-label="Open links panel">${ic('link', 'sm')} Linked from <b>${incoming(CUR).length}</b></button>
    ${p ? '' : `<button data-act="go" data-arg="links">${ic('sparkles', 'sm')} <b>${SUGGESTED_FOR_CUR.length}</b> suggested</button><button data-act="go" data-arg="links">${ic('chevR', 'sm')} <b>${n[3].length + 1}</b> links out</button>`}
    <span class="grow"></span>
    <span>${n[6].toLocaleString('en-US')} words</span>
  </div>`;
}

/* ------------------------------------------------------------ document view */
const markersIn = (raw) => (['p', 'li', 'task', 'quote'].includes(kind(raw)) ? [...raw.replace(/\$[^$]*\$/g, '').matchAll(/\[\^(\d+)\]/g)].map((m) => +m[1]) : []);
function docView(p, dev) {
  if (S.demo === 'first-run') return { top: pageTop('Inky Letters', p), body: `<div class="page empty"><h1>No notes yet</h1><p class="lead">Your vault is empty. Write a note and it is saved on this device first, then sent to your server. Markdown files you drop into the vault folder on the server show up here too.</p>${abtn('capnew', '', ic('plus', 'sm') + ' Write the first note', 'btn pri')}<p class="note">Bringing in an old folder of markdown comes later ${flag('S3b', 'Import, after the editor')}</p></div>` };
  const reading = S.screen === 'reading';
  const defOf = (n) => S.doc.findIndex((r) => new RegExp('^\\[\\^' + n + '\\]: ').test(r));
  const attached = new Set();
  if (S.opt.vines) S.doc.forEach((r) => markersIn(r).forEach((n) => { const j = defOf(n); if (j >= 0) attached.add(j); }));
  const blk = (i, extra = '', inner = null) => `<div class="blk${S.active === i && S.activeDev === dev && !reading ? ' active' : ''}${reading ? ' ro' : ''}${extra}" data-i="${i}">${inner === null ? blockInner(i, dev) : inner}</div>`;
  const blocks = S.doc.map((raw, i) => {
    if (attached.has(i)) return '';
    if (kind(raw) === 'vinedef') return blk(i, ' vd flow');
    const vs = S.opt.vines ? markersIn(raw).map((n) => [n, defOf(n)]).filter(([, j]) => j >= 0) : [];
    const kids = vs.map(([n, j]) => blk(j, ' vd' + (S.vineOpen[n] ? ' open' : ''))).join('');
    return blk(i, vs.length ? ' hasv' : '', blockInner(i, dev) + kids);
  }).join('');
  const modes = `<div class="modes" role="group" aria-label="Mode">
    <button data-act="go" data-arg="editor" aria-pressed="${!reading}" aria-label="Writing mode" title="Writing">${ic('pen', 'sm')}</button>
    <button data-act="go" data-arg="reading" aria-pressed="${reading}" aria-label="Viewing mode" title="Viewing">${ic('book', 'sm')}</button></div>`;
  const cluster = `${chip(p)}${abtn('copylink', '', ic('link'), 'ibtn', 'Copy link to this note', 'title="Copy link"')}${modes}${abtn('menu', '', ic('dots'), 'ibtn', 'More', `aria-expanded="${S.menu}" aria-haspopup="menu"`)}`;
  const top = p
    ? `${abtn('go', 'notes', ic('chevL'), 'ibtn', 'Notes')}<div class="ttlbox"><span class="pth">Projects /</span><span class="ttl3">${esc(DOC_TITLE)}${abtn('toast', 'Rename edits the title in place (mockup)', ic('pen', 'sm'), 'ibtn sm ttlpen', 'Rename note')}</span></div><div class="cluster">${cluster}</div>`
    : `<div class="ttlbox"><span class="pth">Projects /</span><span class="ttl3">${esc(DOC_TITLE)}${abtn('toast', 'Rename edits the title in place (mockup)', ic('pen', 'sm'), 'ibtn sm ttlpen', 'Rename note')}</span></div><div class="cluster">${cluster}</div>`;
  const bar = S.opt.editorBar && !p && !reading ? fmtbar() : '';
  const notice = S.sync === 'stuck'
    ? `<div class="notice">${ic('alert', 'sm')}<span>1 change has waited 2 days to reach your server.</span>${abtn('goset', 'sync', 'Details', 'btn sm')}</div>`
    : S.persist === false ? `<div class="notice">${ic('alert', 'sm')}<span>This browser may clear what is stored here.</span>${abtn('goset', 'device', 'Details', 'btn sm')}</div>` : '';
  return { top, body: `${notice}${S.listen ? player() : ''}${bar}<article class="doc${reading ? ' reading' : ''}${S.opt.vines ? ' vines' : ''}">${blocks}</article>`, foot: (reading ? '' : smartRow(p)) + strip(p), tall: true };
}

function menuHTML(p) {
  const bm = S.bookmarks.some((b) => b.title === CUR && b.kind === 'note');
  const it = (act, arg, icon, label, extra = '') => `<button role="menuitem" class="mi${extra}" data-act="${act}" data-arg="${esc(arg)}">${ic(icon, 'sm')}<span>${label}</span></button>`;
  return `<div class="scrim clear" data-act="menu"></div><div class="menu" role="menu" aria-label="More">
    ${it('toast', 'Rename edits the title in place (mockup)', 'pen', 'Rename')}${it('go', 'history', 'history', 'History')}${it('go', 'links', 'link', 'Links and outline')}
    ${it('fmt', 'bookmark', 'bookmark', bm ? 'Remove bookmark' : 'Bookmark this note')}${it('toast', 'Move to folder (mockup)', 'folder', 'Move to folder')}
    <hr>${it('optm', 'vines', 'sup', 'Margin notes: ' + (S.opt.vines ? 'on' : 'off'))}${it('optm', 'props', 'doc', 'Properties: ' + (S.opt.props ? 'shown' : 'hidden'))}
    ${it('toast', 'Moved back to the slip box (mockup)', 'inbox', 'Send to slip box')}${it('listen', '', 'play', S.listen ? 'Stop listening' : 'Listen to this note')}${it('toast', 'Markdown file exported (mockup)', 'download', 'Export this note')}<hr>${it('deldlg', '', 'trash', 'Delete note', ' danger')}</div>`;
}

function ovDelete() {
  return `<div class="scrim" data-act="delcancel"></div><section class="modal dlg" role="dialog" aria-label="Delete note">
    <h3>Delete ${esc(DOC_TITLE)}?</h3><p>It moves to the trash. You can undo right after.</p>
    <div class="dlg-actions">${abtn('delcancel', '', 'Cancel', 'btn sm')}${abtn('delconfirm', '', 'Delete', 'btn sm danger')}</div></section>`;
}

/* ------------------------------------------------------------ overlays */
function inboxList() { if (S.demo === 'empty-slip' || S.demo === 'first-run') return []; return S.inbox.filter((x) => !x.lit || S.opt.litTo === 'slip'); }
function allNotes() { return S.demo === 'first-run' ? [] : NOTES.concat(S.extra); }
function fcount(f) { return allNotes().filter((n) => inFolder(n, f)).length; }
const foldersNow = () => (S.demo === 'empty-folder' ? FOLDERS.concat('Notes/Reading queue') : FOLDERS);
function folderTree(parent = null) {
  if (S.demo === 'first-run') return '';
  const kids = foldersNow().filter((f) => (parent === null ? !f.includes('/') : f.startsWith(parent + '/') && depth(f) === depth(parent) + 1));
  return kids.map((f) => {
    const open = S.openFolders[f];
    const direct = allNotes().filter((n) => n[1] === f);
    const sub = foldersNow().some((g) => g.startsWith(f + '/'));
    const pad = `style="padding-left:${10 + depth(f) * 18}px"`;
    const row = `<div class="treef" ${pad}>${abtn('fold', f, `${ic(open ? 'chevD' : 'chevR', 'sm')}${ic(open ? 'folderopen' : 'folder', 'sm')}<span>${esc(f.split('/').pop())}</span><span class="n">${fcount(f)}</span>`, 'tfmain', open ? 'Collapse ' + f : 'Expand ' + f)}${abtn('newin', f, ic('plus', 'sm'), 'ibtn sm', 'New note in ' + f)}</div>`;
    const inner = open ? folderTree(f) + (!direct.length && !sub ? `<p class="note" style="padding:6px 10px 10px ${34 + depth(f) * 18}px">No notes here yet. The plus makes the first one. A folder with no notes stays on this device.</p>` : '') + direct.map((n) => `<button class="nrow cur0 ${n[0] === CUR ? 'cur' : ''}" style="padding-left:${34 + depth(f) * 18}px" data-act="open" data-arg="${esc(n[0])}"><span class="t">${esc(n[0])}</span><span class="m">${n[5]}</span></button>`).join('') : '';
    return row + inner;
  }).join('');
}

function ovNotes(p) {
  const tabs = ['notes', 'folders', 'tags'];
  const tabsH = `<div class="ptabs" role="tablist">${tabs.map((t) => abtn('ltab', t, t[0].toUpperCase() + t.slice(1), 'ptab', '', `role="tab" aria-current="${S.listTab === t}"`)).join('')}</div>`;
  let list = '';
  if (S.listTab === 'notes') {
    const bm = S.bookmarks.map((b) => `<button class="nrow bm" data-act="${b.kind === 'url' ? 'toast' : 'open'}" data-arg="${esc(b.kind === 'url' ? 'Opens ' + b.title + ' (mockup)' : b.kind === 'block' ? b.of : b.title)}"><span class="t">${ic(b.kind === 'url' ? 'ext' : 'bookmark', 'sm')} ${esc(b.title)}</span><span class="m">${b.kind === 'note' ? '' : b.kind}</span></button>`).join('');
    list = `<div class="slips"><button class="slipbtn" data-act="go" data-arg="literature">${ic('book')}<span><b>Literature</b><span>${S.lit.length} sources</span></span>${ic('chevR', 'sm')}</button></div><button class="slipbtn" data-act="go" data-arg="inbox">${ic('inbox')}<span><b>Slip box</b><span>${inboxList().length} waiting</span></span>${ic('chevR', 'sm')}</button>
      <div class="sect"><span>Bookmarks</span><span>${S.bookmarks.length}</span></div>${bm}
      <div class="sect"><span>Recent</span><span>Sorted by edit time</span></div>` +
      allNotes().slice().sort((a, b) => ageMin(a[5]) - ageMin(b[5])).map((n) =>
        `<button class="nrow ${n[0] === CUR ? 'cur' : ''}" data-act="open" data-arg="${esc(n[0])}"><span class="t">${esc(n[0])}</span><span class="m">${n[5]}</span><span class="p">${ic('folder', 'sm')} ${esc(pathShow(n[1]))}</span></button>`).join('');
  } else if (S.listTab === 'folders') {
    list = folderTree() + `<p class="note" style="padding:10px">Folders are real directories, nested as deep as you like. The plus makes a note in that folder. Empty folders do not sync.</p>`;
  } else {
    const counts = {};
    allNotes().forEach((n) => n[2].forEach((t) => { counts[t] = (counts[t] || 0) + 1; }));
    list = `<div class="tagrow">${Object.entries(counts).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([t, c]) => abtn('tagq', t, `#${esc(t)} <span>${c}</span>`, 'tagpill')).join('')}</div>
      <p class="note" style="padding:4px 10px 10px">Nested tags such as writing/essays are kept whole. Tap one to search it.</p>`;
  }
  if (S.demo === 'first-run') list = '<p class="note" style="padding:14px 12px">No notes yet. The plus makes the first one.</p>';
  const head = `<div class="ph"><h2>Notes</h2>${abtn('newnote', '', ic('plus', 'sm') + ' New note', 'btn sm', 'New note')}${abtn('close', '', ic('x'), 'ibtn', 'Close')}</div>`;
  const foot = `<div class="pfoot">${abtn('go', 'trash', ic('trash', 'sm') + ` Trash (${S.demo === 'first-run' ? 0 : S.trash.length})`, 'btn sm')}<span style="flex:1"></span><span>${allNotes().length} notes</span></div>`;
  const cls = p ? 'panel full' : 'panel left';
  return (p ? '' : '<div class="scrim" data-act="close"></div>') + `<aside class="${cls}" aria-label="Notes">${head}${tabsH}<div class="pbody">${list}</div>${foot}</aside>`;
}

function headings() {
  return S.doc.map((r, i) => [r, i]).filter(([r]) => kind(r) === 'h').map(([r, i]) => {
    const m = /^(#{1,3}) (.*)$/.exec(r);
    return { lvl: m[1].length, text: m[2], i };
  });
}

function ovPanel(p) {
  const tab = S.screen === 'history' ? 'history' : S.panelTab;
  const tabs = [['links', 'Links'], ['outline', 'Outline'], ['history', 'History']];
  const tabsH = `<div class="ptabs" role="tablist">${tabs.map(([id, l]) => abtn('ptab', id, l, 'ptab', '', `role="tab" aria-current="${tab === id}"`)).join('')}</div>`;
  let body = '';
  if (tab === 'links') {
    const inc = incoming(CUR);
    body = `<div class="sect"><span>Linked from (${inc.length})</span></div>` +
      inc.map((t) => `<button class="blrow" data-act="open" data-arg="${esc(t)}"><span class="t">${ic('doc', 'sm')}${esc(t)}</span><span class="c">${inline(BACKLINK_CTX[t] || '')}</span></button>`).join('') +
      `<div class="sect"><span>Suggested links (${SUGGESTED_FOR_CUR.filter(([t]) => !S.linked[t]).length})</span>${flag('R5', 'New in round 5: embeddings propose, you decide')}</div>` +
      SUGGESTED_FOR_CUR.map(([t, sc]) => `<div class="blrow"><span class="t">${ic('sparkles', 'sm')}${esc(t)}<span class="cl ${sc >= 0.7 ? 'hi' : ''}">${closeness(sc)}</span></span><span class="meter"><i style="width:${Math.round(sc * 100)}%"></i></span><span class="c">${esc(NOTE_BY_TITLE[t][4])}</span>${S.linked[t] ? '<span class="tag ok">Linked</span>' : abtn('sugglink', t, ic('link', 'sm') + ' Link it', 'btn sm', '', 'style="justify-self:start;margin-top:4px"')}</div>`).join('') +
      `<div class="sect"><span>Unlinked mentions (${UNLINKED.length})</span>${flag('G6', 'Not in the plan yet')}</div>` +
      UNLINKED.map(([t, c]) => `<div class="blrow"><span class="t">${ic('doc', 'sm')}${esc(t)}</span><span class="c">${esc(c)}</span>${S.linked[t] ? '<span class="tag ok">Linked</span>' : abtn('linkit', t, ic('link', 'sm') + ' Link it', 'btn sm', '', 'style="justify-self:start;margin-top:4px"')}</div>`).join('') +
      `<div class="sect"><span>Links out (${NOTE_BY_TITLE[CUR][3].length + 1})</span></div>` +
      NOTE_BY_TITLE[CUR][3].concat(['Tools I have not written yet']).map((t) => `<button class="nrow" data-act="open" data-arg="${esc(t)}"><span class="t">${esc(t)}</span><span class="m">${NOTE_BY_TITLE[t] ? '' : 'not written yet'}</span><span class="p">${NOTE_BY_TITLE[t] ? esc(NOTE_BY_TITLE[t][1]) : 'Tap to create it'}</span></button>`).join('');
  } else if (tab === 'outline') {
    body = `<div class="outl" style="padding-top:8px">${headings().map((h) => `<button class="${h.lvl > 1 ? 'l2' : ''}" data-act="scrollto" data-arg="${h.i}">${esc(h.text)}</button>`).join('')}</div>
      <p class="note" style="padding:10px">Properties, tasks and tags are also listed here in the real build: 1 of 3 tasks done.</p>`;
  } else {
    const sel = S.versions.find((v) => v.id === S.histSel) || S.versions[0];
    const diff = `<div class="diff">${sel.diff.map(([k, t]) => `<div class="${k === '+' ? 'add' : k === '-' ? 'del' : 'eq'}">${esc(t)}</div>`).join('')}</div>`;
    const ask = S.restoreAsk
      ? `<div class="banner accent" style="margin:8px 10px"><div class="grow"><b>Restore ${esc(sel.when)}?</b><span>This writes a new version on top of today. Nothing is removed from history.</span></div>${abtn('restore', '', 'Restore', 'btn pri sm')}${abtn('restorecancel', '', 'Cancel', 'btn sm')}</div>`
      : `<div style="padding:4px 10px">${sel.id === S.versions[0].id ? '<span class="note">This is the current version.</span>' : abtn('restoreask', '', ic('restore', 'sm') + ' Restore this version', 'btn')}</div>`;
    body = `<div class="sect"><span>Versions (${S.versions.length})</span>${flag('G3', 'No slice owns this screen yet')}</div>` +
      S.versions.map((v) => `<button class="vrow" data-act="vsel" data-arg="${v.id}" aria-current="${v.id === sel.id}"><span class="pt"></span><span><span class="w">${esc(v.when)}<span class="kd">${esc(v.kind)}</span></span><br><span class="d">${esc(v.dev)}: ${esc(v.sum)}</span></span></button>`).join('') +
      `<div class="sect"><span>Changes in this version</span></div>${diff}${ask}`;
  }
  const head = `<div class="ph"><h2>${esc(CUR)}</h2>${abtn('close', '', ic('x'), 'ibtn', 'Close')}</div>`;
  const cls = p ? 'panel sheet' : 'panel right';
  return '<div class="scrim" data-act="close"' + (p ? '' : ' style="left:60px"') + '></div>' + `<aside class="${cls}" aria-label="Note details">${p ? '<div class="grab"></div>' : ''}${head}${tabsH}<div class="pbody">${body}</div></aside>`;
}

/* ---- quick capture */
const STOP = new Set('that this with from have your about what when where which would there their them then than into just also more some like need want should could does whether before after over only very been were will'.split(' '));
function capSuggest() {
  const t = S.capText;
  const out = { people: [], related: [] };
  if (!t.trim() || !S.opt.suggest) return out;
  if (S.opt.contacts) PEOPLE.forEach((pp) => {
    const al = pp.aliases.find((a) => new RegExp('(^|[^\\[\\w])' + a + '(?![\\w\\]])').test(t));
    if (al && !t.includes('[[' + pp.title)) out.people.push({ title: pp.title, alias: al });
  });
  const words = new Set((t.toLowerCase().match(/[a-z]{4,}/g) || []).filter((w) => !STOP.has(w)));
  const skip = new Set(out.people.flatMap((x) => [x.alias.toLowerCase(), ...x.title.toLowerCase().split(' ')]));
  const scored = allNotes().filter((n) => !['People', 'Inbox', 'Journal', 'Journal/2026'].includes(n[1]) && !t.includes('[[' + n[0] + ']]')).map((n) => {
    const hay = new Set(((n[0] + ' ' + n[4] + ' ' + n[2].join(' ')).toLowerCase().match(/[a-z]{4,}/g) || []));
    let hits = 0; words.forEach((w) => { if (!skip.has(w) && hay.has(w)) hits++; });
    return [n[0], hits];
  }).filter(([, h]) => h >= 2).sort((a, b) => b[1] - a[1]).slice(0, 3);
  out.related = scored.map(([title, h]) => ({ title, close: h >= 3 }));
  return out;
}
function capSuggestHTML() {
  const sg = capSuggest();
  if (!S.capText.trim()) return '<span class="note">Suggestions appear as you type: people from your contacts, and notes that sound related.</span>';
  const chips = sg.people.map((x) => abtn('capins', 'p:' + x.title + ':' + x.alias, `${ic('user', 'sm')} Link ${esc(x.alias)} to ${esc(x.title)}`, 'sgchip')).concat(sg.related.map((x) => abtn('capins', 'r:' + x.title, `${ic('sparkles', 'sm')} ${esc(x.title)} <small>${x.close ? 'close match' : 'related'}</small>`, 'sgchip')));
  return chips.length ? chips.join('') : '<span class="note">Nothing close yet. It will still be saved on its own.</span>';
}
function updateCapSuggest() { $$('[data-slot="capsg"]').forEach((e) => { e.innerHTML = capSuggestHTML(); }); }
function capTitleOf() {
  if (S.capTitle.trim()) return S.capTitle.trim();
  const first = S.capText.trim().split('\n')[0].replace(/[#*>\[\]=^]/g, '').replace(/^- (\[ \] )?/, '');
  return first.split(/\s+/).slice(0, 6).join(' ') || 'Untitled';
}
function ovCapture(p) {
  const queued = S.sync === 'offline';
  const D = [['note', p ? 'Note' : 'New note', 'filenew'], ['fleeting', 'Fleeting', 'zap'], ['today', 'Today', 'daily']];
  const seg = `<div class="seg capseg" role="group" aria-label="Where it goes">${D.map(([id, l, ico]) => abtn('capdest', id, ic(ico, 'sm') + ' ' + l, '', '', `aria-pressed="${S.capDest === id}"`)).join('')}</div>`;
  const where = S.capDest === 'note'
    ? `<button class="fpick" data-act="fmenu" aria-haspopup="listbox" aria-expanded="${S.folderMenu}">${ic('folder', 'sm')}<span>${esc(pathShow(S.capFolder))}</span>${ic('chevD', 'sm')}</button>`
    : S.capDest === 'fleeting' ? `<span class="fpick static">${ic('inbox', 'sm')}<span>Inbox, waits in the slip box</span></span>` : `<span class="fpick static">${ic('daily', 'sm')}<span>${TODAY_PATH}</span></span>`;
  const menu = S.folderMenu && S.capDest === 'note' ? `<div class="fmenu" role="listbox" aria-label="Folder">${FOLDERS.map((f) => `<button role="option" aria-selected="${f === S.capFolder}" style="padding-left:${12 + depth(f) * 16}px" data-act="capfolder" data-arg="${esc(f)}">${ic(f === S.capFolder ? 'check' : 'folder', 'sm')}<span>${esc(f.split('/').pop())}</span></button>`).join('')}<p class="note" style="padding:6px 12px">New folders: type a path in the title, such as Ideas/Drafts/Name.</p></div>` : '';
  const logT = S.capDest === 'today' ? '' : `<div class="row2 logrow">${abtn('caplog', '', '', 'switch', 'Also log it in today\'s journal', `aria-pressed="${S.capLog}"`)}<span>Also log it in today's journal under the date</span></div>`;
  const dest = { note: 'a new note', fleeting: 'the slip box', today: "today's note" }[S.capDest];
  return '<div class="scrim" data-act="close"' + (p ? '' : ' style="left:60px"') + '></div>' + `<section class="modal cap" aria-label="Quick capture">
    ${p ? '<div class="grab"></div>' : ''}
    <div class="ph"><h2>Capture</h2>${seg}${abtn('close', '', ic('x'), 'ibtn', 'Close')}</div>
    <div class="capbody">
      ${S.capDest === 'note' ? `<input class="captitle" data-in="captitle" aria-label="Title" placeholder="Title, or leave empty to use the first line" value="${esc(S.capTitle)}" autocomplete="off">` : ''}
      <textarea data-in="cap" aria-label="What do you want to capture?" placeholder="Type a thought. It becomes ${dest}.">${esc(S.capText)}</textarea>
      <div class="fmtbar slim" role="toolbar" aria-label="Format">${fmtButtons(false)}</div>
      <div class="capsg" data-slot="capsg" aria-live="polite">${capSuggestHTML()}</div>
      <div class="capmeta"><span class="wrapf">${where}${menu}</span><span class="grow"></span>${queued ? `<span class="tag">${ic('cloudoff', 'sm')} Offline, will queue</span>` : ''}${S.capBookmark ? `<span class="tag ok">${ic('bookmark', 'sm')} Bookmark</span>` : ''}</div>
      ${logT}
      <div class="row2" style="justify-content:flex-end">${p ? '' : '<span class="note" style="flex:1">Cmd+Enter sends. The day comes from your home time zone, set in Settings.</span>'}${abtn('capsend', '', ic('send', 'sm') + ' Save', 'btn pri', '', `data-in="capbtn" ${S.capText.trim() ? '' : 'disabled'}`)}</div>
    </div></section>`;
}

const CMDS = [
  ['Capture', 'filenew', 'new', 'New note', 'N'], ['Capture', 'zap', 'fleeting', 'New fleeting note', ''], ['Capture', 'daily', 'capture-today', "Add to today's note", ''], ['Capture', 'inbox', 'inbox', 'Process the slip box', 'I'],
  ['This note', 'bookmark', 'bookmark', 'Bookmark this note', 'Ctrl+D'], ['This note', 'link', 'copylink', 'Copy link to this note', ''], ['This note', 'folder', 'move', 'Move to folder', ''], ['This note', 'info', 'callout', 'Insert a callout', 'Ctrl+Shift+C'], ['This note', 'sup', 'vine', 'Add a margin note', 'Ctrl+Alt+M'], ['This note', 'widget', 'widget', 'Insert widget: open tasks', ''], ['This note', 'play', 'listen', 'Listen to this note', ''], ['This note', 'history', 'history', 'Show history', ''], ['This note', 'download', 'export', 'Export this note', ''],
  ['Go to', 'daily', 'today', "Today's note", 'D'], ['Go to', 'graph', 'graph', 'Graph', 'G'], ['Go to', 'search', 'search', 'Search', ''], ['Go to', 'book', 'literature', 'Literature', ''], ['Go to', 'trash', 'trash', 'Trash', ''],
  ['View', 'book', 'reading', 'Toggle Reading mode', 'E'], ['View', 'sup', 'vines', 'Toggle margin notes', ''], ['View', 'sparkles', 'sugg', 'Graph: show suggested links', ''],
  ['Sync', 'sync', 'sync', 'Sync now', ''], ['Sync', 'alert', 'conflict', 'Review a conflict', ''],
  ['Settings', 'prefs', 'prefs', 'Open settings', ''], ['Settings', 'users', 'contacts', 'Edit contacts', ''], ['AI, planned', 'sparkles', 'ai-compose', 'Compose with AI: draft from this note', ''], ['AI, planned', 'sparkles', 'ai-tasks', 'Turn the selection into tasks', ''], ['AI, planned', 'sparkles', 'ai-sum', 'Summarize this note', ''], ['AI, planned', 'sparkles', 'ai-fleet', 'Draft a note from my fleeting notes', ''], ['AI, planned', 'brain', 'ask', 'Ask your notes', ''],
];
const isPal = () => S.swq.startsWith('>');
function swItems() {
  if (isPal()) {
    const q = S.swq.slice(1).trim().toLowerCase();
    const mk = ([group, icon, id, title, hint], g) => ({ type: 'cmd', group: g || group, icon, id, title, hint });
    const byId = (id) => CMDS.find((c) => c[2] === id);
    const top = q ? [] : S.pins.map((id) => mk(byId(id), 'Pinned')).concat(S.recents.filter((id) => !S.pins.includes(id)).slice(0, 3).map((id) => mk(byId(id), 'Recent')));
    return top.concat(CMDS.filter((c) => !q || c[3].toLowerCase().includes(q) || c[0].toLowerCase().includes(q)).map((c) => mk(c)));
  }
  const q = S.swq.trim().toLowerCase();
  const cmds = CMDS.filter((c) => ['new', 'today', 'reading', 'graph', 'capture-today', 'inbox', 'bookmark', 'sync'].includes(c[2])).map(([group, icon, id, title, hint]) => ({ type: 'cmd', icon, id, title, hint }));
  const sub = (s) => { let i = 0; for (const c of s.toLowerCase()) if (c === q[i]) i++; return i === q.length; };
  const notes = NOTES.slice().sort((a, b) => (q ? (b[0].toLowerCase().includes(q) - a[0].toLowerCase().includes(q)) : 0) || ageMin(a[5]) - ageMin(b[5])).filter((n) => !q || n[0].toLowerCase().includes(q) || sub(n[0])).map((n) => ({ type: 'note', title: n[0], path: n[1], hint: n[5] }));
  return (q ? notes.slice(0, 7).concat(cmds.filter((c) => c.title.toLowerCase().includes(q))) : notes.slice(0, 5).concat(cmds));
}
function swRefresh() { $$('[data-slot="sw"]').forEach((e) => { e.innerHTML = swHTML(); }); }
function swHTML() {
  const items = swItems();
  S.swi = Math.min(S.swi, Math.max(items.length - 1, 0));
  let last = null;
  const hint = isPal() && !S.swq.slice(1).trim() ? '<p class="note palhint">Hold a command, or right click it, to pin it.</p>' : '';
  return hint + items.map((it, i) => {
    const head = isPal() && it.group !== last ? `<div class="sect pg">${it.group === 'Pinned' ? ic('pin', 'sm') + ' ' : it.group === 'Recent' ? ic('clock', 'sm') + ' ' : ''}${esc(it.group)}</div>` : '';
    last = it.group;
    const pinned = it.type === 'cmd' && S.pins.includes(it.id);
    const ai = it.group && it.group.startsWith('AI');
    const menu = it.type === 'cmd' && S.palMenu === it.group + ':' + it.id ? `<div class="palact">${abtn('pin', it.id, ic('pin', 'sm') + (pinned ? ' Unpin' : ' Pin to the top'), 'btn sm')}${abtn('swrun', i, 'Run', 'btn sm')}${abtn('palclose', '', ic('x', 'sm'), 'ibtn sm', 'Close')}</div>` : '';
    return head + `<button class="palrow${ai ? ' ai' : ''}" role="option" aria-selected="${i === S.swi}" data-act="swrun" data-arg="${i}"${it.type === 'cmd' ? ` data-cmd="${esc(it.group + ':' + it.id)}"` : ''}>${ic(it.icon || (it.type === 'note' ? 'doc' : 'command'), 'sm')}<span>${esc(it.title)}</span>${it.path ? `<span class="pp">${esc(it.path)}</span>` : ''}${pinned && it.group !== 'Pinned' ? ic('pin', 'sm') : ''}<span class="hint">${esc(it.hint || '')}</span></button>` + menu;
  }).join('') || '<p class="note" style="padding:14px">No match. Press Enter to create a note with this name.</p>';
}
function ovSwitcher(p) {
  const pal = isPal();
  return `<div class="scrim" data-act="close"></div><section class="modal pal${pal ? ' cmdp' : ''}" aria-label="${pal ? 'Command palette' : 'Quick switcher'}">
    <div class="palin">${ic('command')}<input data-in="sw" aria-label="Jump to a note or run a command" placeholder="${pal ? 'Run a command' : 'Jump to a note, or type > for commands'}" value="${esc(S.swq)}" autocomplete="off">${p ? abtn('close', '', 'Cancel', 'btn sm') : '<kbd>Esc</kbd>'}</div>
    <div class="palres" data-slot="sw" role="listbox">${swHTML()}</div>
    ${p ? '<div class="grab bot"></div>' : `<div class="palfoot"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>Enter</kbd> run</span><span>${pal ? 'Hold a command to pin it. Delete the > to search notes' : 'Type > for commands'}</span></div>`}</section>`;
}

/* ------------------------------------------------------------ pages */
function pageTop(title, p, extra = '') {
  return `<div class="ttl">${esc(title)}</div><span class="grow"></span>${extra}${chip(p)}`;
}

function searchResults() {
  const toks = S.query.toLowerCase().split(/\s+/).filter(Boolean);
  return allNotes().filter((n) => {
    const hay = (n[0] + ' ' + n[4] + ' ' + n[2].join(' ') + ' ' + n[1]).toLowerCase();
    return toks.every((t) => hay.includes(t)) && (!S.qFolder || inFolder(n, S.qFolder)) && (!S.qTag || n[2].includes(S.qTag));
  }).sort((a, b) => (b[0].toLowerCase().includes(toks[0] || '') - a[0].toLowerCase().includes(toks[0] || '')) || ageMin(a[5]) - ageMin(b[5]));
}
function markq(text) {
  let h = esc(text);
  S.query.split(/\s+/).filter(Boolean).forEach((t) => { h = h.replace(new RegExp('(' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'ig'), '<mark>$1</mark>'); });
  return h;
}
function resultsHTML() {
  if (!allNotes().length) return '<p class="note">No notes to search yet. Write one and it shows up here.</p>';
  const r = searchResults();
  if (!S.query.trim() && !S.qFolder && !S.qTag) return '<p class="note">Type to search every note on this device.</p>';
  if (!r.length) return `<div class="nores"><p class="note">Nothing matches "${esc(S.query)}". Try fewer words or clear the filters.</p>${abtn('qclear', '', 'Clear search', 'btn sm')}</div>`;
  return `<p class="note" style="padding:2px 10px">${r.length} ${r.length === 1 ? 'result' : 'results'}</p>` + r.map((n) =>
    `<button class="nrow" data-act="open" data-arg="${esc(n[0])}"><span class="t">${markq(n[0])}</span><span class="m">${n[5]}</span><span class="p">${esc(pathShow(n[1]))}${n[2].length ? ' · ' + n[2].map((t) => '#' + esc(t)).join(' ') : ''}</span><span class="sn">${markq(n[4])}</span></button>`).join('') + relatedHTML(r);
}
function relatedHTML(r) {
  if (!S.opt.embeddings || !r.length || !S.query.trim()) return '';
  const hit = new Set(r.map((n) => n[0]));
  const a = r[0];
  const rel = NOTES.filter((n) => !hit.has(n[0]) && n[1] !== 'Journal/2026' && (a[3].includes(n[0]) || n[3].includes(a[0]) || n[2].some((t) => a[2].includes(t)))).slice(0, 3);
  if (!rel.length) return '';
  return `<div class="sect"><span>Related by meaning</span>${flag('R5', 'Embeddings, on the server, optional')}</div><p class="note" style="padding:0 10px 4px">These do not contain your words but sit close to "${esc(a[0])}".</p>` + rel.map((n) => `<button class="nrow" data-act="open" data-arg="${esc(n[0])}"><span class="t">${ic('sparkles', 'sm')} ${esc(n[0])}</span><span class="m">${n[5]}</span><span class="p">${esc(pathShow(n[1]))}</span></button>`).join('');
}
function searchView(p) {
  const cnt = {};
  allNotes().forEach((n) => n[2].forEach((t) => { cnt[t] = (cnt[t] || 0) + 1; }));
  const tags = Object.entries(cnt).filter(([t]) => !['daily', 'person'].includes(t)).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 7).map(([t]) => t);
  const fch = S.demo === 'first-run' ? '' : TOPS.map((f) => abtn('qfolder', f, esc(f), 'fchip', '', `aria-pressed="${S.qFolder === f}"`)).join('');
  const tch = tags.map((t) => abtn('qtag', t, '#' + esc(t), 'fchip', '', `aria-pressed="${S.qTag === t}"`)).join('');
  return {
    top: pageTop('Search', p),
    body: `<div class="page"><div class="searchbar">${ic('search')}<input data-in="q" aria-label="Search notes" placeholder="Search notes" value="${esc(S.query)}" autocomplete="off">${abtn('qclear', '', ic('x', 'sm'), 'ibtn', 'Clear')}</div>
      <div class="chips"><span class="cl2">${ic('folder', 'sm')} Folder</span>${fch}</div><div class="chips"><span class="cl2">${ic('tag', 'sm')} Tag</span>${tch}</div>
      <p class="note">Filters are built from your vault's folders and tags, most used first. They are not past searches.</p>
      <div class="results" data-slot="results">${resultsHTML()}</div>
      <p class="note">Searched on this device, so it works offline. ${flag('G1', 'Search must not depend on the server')}</p></div>`,
  };
}

/* ---- graph */
function shapePath(k, r) {
  if (k === 'circle') return `M${-r} 0a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
  if (k === 'square') return `M${-r} ${-r}h${2 * r}v${2 * r}h${-2 * r}z`;
  if (k === 'diamond') return `M0 ${-r * 1.3}L${r * 1.3} 0L0 ${r * 1.3}L${-r * 1.3} 0z`;
  if (k === 'tri') return `M0 ${-r * 1.25}L${r * 1.2} ${r * 0.9}L${-r * 1.2} ${r * 0.9}z`;
  if (k === 'pent') { const q = [0, 1, 2, 3, 4].map((i) => `${(Math.cos(Math.PI * 2 / 5 * i - Math.PI / 2) * r * 1.2).toFixed(1)} ${(Math.sin(Math.PI * 2 / 5 * i - Math.PI / 2) * r * 1.2).toFixed(1)}`); return `M${q.join('L')}z`; }
  if (k === 'cross') { const a = r * 1.2, b = r * 0.45; return `M${-b} ${-a}h${2 * b}v${a - b}h${a - b}v${2 * b}h${-(a - b)}v${a - b}h${-2 * b}v${-(a - b)}h${-(a - b)}v${-2 * b}h${a - b}z`; }
  const pts = [0, 1, 2, 3, 4, 5].map((i) => `${(Math.cos(Math.PI / 3 * i) * r * 1.15).toFixed(1)} ${(Math.sin(Math.PI / 3 * i) * r * 1.15).toFixed(1)}`);
  return `M${pts.join('L')}z`;
}
const GSTYLE = {
  'Projects': { color: '#d9a066', shape: 'circle' },
  'Notes': { color: '#9bb88f', shape: 'square' },
  'Ideas': { color: '#8fb4d4', shape: 'diamond' },
  'People': { color: '#e6a1a1', shape: 'pent' },
  'Inbox': { color: '#e3cf7a', shape: 'cross' },
  'Journal': { color: '#c9a3d0', shape: 'tri' },
  'Archive': { color: '#a39a8b', shape: 'hex' },
};

function forceLayout(N, E) {
  const P = N.map((_, i) => ({ x: Math.cos(i * 2.399) * (40 + 18 * Math.sqrt(i)), y: Math.sin(i * 2.399) * (40 + 18 * Math.sqrt(i)), vx: 0, vy: 0 }));
  const deg = N.map(() => 0);
  E.forEach((e) => { deg[e.s]++; deg[e.t]++; });
  for (let t = 0; t < 300; t++) {
    const a = Math.pow(1 - t / 300, 2) * 0.9 + 0.02;
    for (let i = 0; i < N.length; i++) {
      for (let j = i + 1; j < N.length; j++) {
        let dx = P[j].x - P[i].x, dy = P[j].y - P[i].y;
        const d = Math.max(Math.hypot(dx, dy), 1);
        const f = 90 * a / d;
        P[i].vx -= dx / d * f; P[i].vy -= dy / d * f; P[j].vx += dx / d * f; P[j].vy += dy / d * f;
        if (d < 52) { const c = (52 - d) / d * 0.5; P[i].vx -= dx * c; P[i].vy -= dy * c; P[j].vx += dx * c; P[j].vy += dy * c; }
      }
    }
    E.forEach((e) => {
      const A = P[e.s], B = P[e.t];
      const dx = B.x + B.vx - A.x - A.vx, dy = B.y + B.vy - A.y - A.vy;
      const l = Math.max(Math.hypot(dx, dy), 1);
      const k = e.x ? 0.15 : 0.6, L = e.x ? 170 : 70;
      const m = (l - L) / l * a * k;
      const bias = deg[e.s] / (deg[e.s] + deg[e.t]);
      B.vx -= dx * m * bias; B.vy -= dy * m * bias; A.vx += dx * m * (1 - bias); A.vy += dy * m * (1 - bias);
    });
    P.forEach((p, i) => { const c = deg[i] === 0 ? 0.12 : 0.02; p.vx -= p.x * c * a; p.vy -= p.y * c * a; p.x += p.vx; p.y += p.vy; p.vx *= 0.6; p.vy *= 0.6; });
  }
  const xs = P.map((p) => p.x), ys = P.map((p) => p.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const sc = Math.min(880 / (x1 - x0 || 1), 520 / (y1 - y0 || 1));
  return P.map((p) => ({ x: 500 + (p.x - (x0 + x1) / 2) * sc, y: 320 + (p.y - (y0 + y1) / 2) * sc }));
}

const GRAPH = (() => {
  const N = NOTES.map((n) => ({ id: n[0], folder: topOf(n[1]), tags: n[2], links: n[3] })).sort((a, b) => (a.id < b.id ? -1 : 1));
  const idx = new Map(N.map((n, i) => [n.id, i]));
  const E = [], seen = new Set();
  N.forEach((n) => n.links.forEach((t) => {
    if (!idx.has(t)) return;
    const k = [n.id, t].sort().join('|');
    if (seen.has(k)) return;
    seen.add(k);
    E.push({ s: idx.get(n.id), t: idx.get(t), x: n.folder !== N[idx.get(t)].folder });
  }));
  const deg = N.map(() => 0);
  E.forEach((e) => { deg[e.s]++; deg[e.t]++; });
  return { N, E, idx, deg, P: forceLayout(N, E) };
})();

function oneNoteGraph(p) {
  const none = S.demo === 'first-run';
  const lamp = none ? '' : `<svg class="g1" viewBox="0 0 320 130" role="img" aria-label="One note, no links yet"><circle cx="160" cy="46" r="26" fill="none" stroke="var(--accent-line)"/><circle cx="160" cy="46" r="8" fill="var(--accent)"/><text x="160" y="100" text-anchor="middle" fill="var(--ink-dim)" font-size="13">${esc(CUR)}</text></svg>`;
  return { top: pageTop('Graph', p), body: `<div class="page empty"><h1>Graph</h1>${lamp}<p class="lead">${none ? 'Nothing to draw yet.' : 'One note so far, and nothing links to it.'} Links between notes show up here. Type [[ in a note to link another.</p>${none ? abtn('capnew', '', ic('plus', 'sm') + ' Write the first note', 'btn pri') : abtn('go', 'editor', 'Back to the note', 'btn')}</div>` };
}
function graphView(p) {
  if (S.demo === 'one-note-graph' || S.demo === 'first-run') return oneNoteGraph(p);
  const { N, E, deg, idx } = GRAPH;
  const sel = S.gSel;
  let nodes = N.map((n, i) => i), edges = E, P = GRAPH.P;
  if (S.gScope === 'local') {
    const c = idx.get(sel || CUR);
    const keep = new Set([c]);
    E.forEach((e) => { if (e.s === c) keep.add(e.t); if (e.t === c) keep.add(e.s); });
    nodes = [...keep];
    const map = new Map(nodes.map((n, k) => [n, k]));
    edges = E.filter((e) => keep.has(e.s) && keep.has(e.t));
    const sub = forceLayout(nodes.map((n) => N[n]), edges.map((e) => ({ s: map.get(e.s), t: map.get(e.t), x: e.x })));
    P = []; nodes.forEach((n, k) => { P[n] = sub[k]; });
  }
  const vis = (i) => !S.gHidden[N[i].folder] && nodes.includes(i);
  const nb = (id) => { const s = new Set(); E.forEach((e) => { if (e.s === id) s.add(e.t); if (e.t === id) s.add(e.s); }); return s; };
  const z = S.gZoom * (p ? 1.2 : 1);
  const eH = edges.filter((e) => vis(e.s) && vis(e.t)).map((e) => `<line class="edge${e.x ? ' x' : ''}" data-s="${e.s}" data-t="${e.t}" x1="${P[e.s].x.toFixed(1)}" y1="${P[e.s].y.toFixed(1)}" x2="${P[e.t].x.toFixed(1)}" y2="${P[e.t].y.toFixed(1)}"/>`).join('');
  const sH = S.gSugg ? SUGG.map(([a, b, sc]) => [idx.get(a), idx.get(b), sc]).filter(([a, b]) => a !== undefined && b !== undefined && vis(a) && vis(b) && P[a] && P[b]).map(([a, b, sc]) => `<line class="edge sug" x1="${P[a].x.toFixed(1)}" y1="${P[a].y.toFixed(1)}" x2="${P[b].x.toFixed(1)}" y2="${P[b].y.toFixed(1)}"><title>Suggested link, ${Math.round(sc * 100)} percent close</title></line>`).join('') : '';
  const nH = nodes.filter(vis).map((i) => {
    const n = N[i], st = GSTYLE[n.folder], r = 6 + Math.sqrt(deg[i]) * 2.3;
    return `<path class="node${sel === n.id ? ' sel' : ''}${S.gOrph && deg[i] === 0 ? ' orph' : ''}" data-act="gsel" data-arg="${esc(n.id)}" data-i="${i}" tabindex="0" role="button" aria-label="${esc(n.id)}, ${esc(n.folder)}, ${deg[i]} links" d="${shapePath(st.shape, r)}" transform="translate(${P[i].x.toFixed(1)} ${P[i].y.toFixed(1)})" fill="${st.color}"/>`;
  }).join('');
  const lH = nodes.filter(vis).map((i) => {
    const show = S.gLabels && (deg[i] >= 4 || N[i].id === sel || S.gScope === 'local');
    return `<text class="lbl${show ? '' : ' off'}" data-i="${i}" x="${(P[i].x + 12).toFixed(1)}" y="${(P[i].y + 4).toFixed(1)}"${show ? '' : ' style="display:none"'}>${esc(N[i].id)}</text>`;
  }).join('');
  const legend = TOPS.map((f) => {
    const st = GSTYLE[f];
    return abtn('gfold', f, `<svg viewBox="-12 -12 24 24"><path d="${shapePath(st.shape, 7)}" fill="${st.color}"/></svg><span>${esc(f)}</span><span class="n">${N.filter((n) => n.folder === f).length}</span>`, 'lg', '', `aria-pressed="${!S.gHidden[f]}"`);
  }).join('');
  const selN = sel && N[idx.get(sel)];
  const sugOf = selN ? SUGG.filter(([a, b]) => a === selN.id || b === selN.id).map(([a, b, sc]) => [a === selN.id ? b : a, sc]) : [];
  const card = selN ? `<div class="gcard${S.gList ? ' inlist' : ''}"><h4>${esc(selN.id)}</h4><span class="note">${esc(selN.folder)}${selN.tags.length ? ' · ' + selN.tags.map((t) => '#' + esc(t)).join(' ') : ''}</span><span>${selN.links.filter((t) => idx.has(t)).length} links out · ${incoming(selN.id).length} linked from</span>${sugOf.length ? `<span class="sgl">${ic('sparkles', 'sm')} Could link to ${sugOf.slice(0, 2).map(([t, sc]) => `<b>${esc(t)}</b> (${Math.round(sc * 100)}%)`).join(', ')}</span>` : ''}<div class="row2">${abtn('open', selN.id, 'Open note', 'btn pri sm')}${abtn('gscope', 'local', 'Show 1 hop', 'btn sm')}${abtn('gsel', '', ic('x', 'sm'), 'ibtn', 'Close card')}</div></div>` : '';
  const orphans = deg.filter((d) => d === 0).length;
  const side = `<div class="gside"><div class="seg" role="group" aria-label="Scope">${abtn('gscope', 'vault', 'Whole vault', '', '', `aria-pressed="${S.gScope === 'vault'}"`)}${abtn('gscope', 'local', 'Around a note', '', '', `aria-pressed="${S.gScope === 'local'}"`)}</div>
    <div><h3>Folders</h3><div class="lgs">${legend}</div></div>
    <div><h3>Help me connect</h3><div class="gopts">${abtn('gsugg', '', ic('sparkles', 'sm') + ' Suggested links', 'fchip', '', `aria-pressed="${S.gSugg}"`)}${abtn('gorph', '', ic('zap', 'sm') + ' Orphans', 'fchip', '', `aria-pressed="${S.gOrph}"`)}</div></div>
    <div class="hide-phn"><h3>Display</h3><div class="row2" style="padding:6px 8px">${abtn('glabels', '', '', 'switch', 'Show labels', `aria-pressed="${S.gLabels}"`)}<span>Labels on hubs</span></div>
    <div class="row2" style="padding:0 8px">${abtn('glist', '', '', 'switch', 'List view', `aria-pressed="${S.gList}"`)}<span>List view</span></div></div>
    <p class="note hide-phn" style="padding:0 8px">${orphans} notes have no links at all. Dashed grey lines cross folders and pull more gently. Dashed amber lines are suggestions, and do not pull at all.</p></div>`;
  let canvas;
  if (S.gList) {
    canvas = `<div class="gcanvas" style="overflow:auto;padding:14px"><table class="gtable"><thead><tr><th>Note</th><th>Folder</th><th>Out</th><th>In</th></tr></thead><tbody>${N.map((n, i) => [n, i]).filter(([n, i]) => vis(i)).sort((a, b) => deg[b[1]] - deg[a[1]]).map(([n, i]) => `<tr${sel === n.id ? ' class="sel"' : ''}><td>${abtn('gsel', n.id, esc(n.id), 'wl')}</td><td>${esc(n.folder)}</td><td>${n.links.filter((t) => idx.has(t)).length}</td><td>${incoming(n.id).length}</td></tr>`).join('')}</tbody></table>${card}</div>`;
  } else {
    canvas = `<div class="gcanvas"><svg class="g" viewBox="0 0 1000 640" preserveAspectRatio="xMidYMid meet" role="group" aria-label="Note graph"><g transform="translate(500 320) scale(${z}) translate(-500 -320)">${eH}${sH}${nH}${lH}</g></svg>
      <div class="gtools">${abtn('gzoom', '1', ic('zoomin', 'sm'), 'ibtn', 'Zoom in')}${abtn('gzoom', '-1', ic('zoomout', 'sm'), 'ibtn', 'Zoom out')}${abtn('gzoom', '0', ic('search', 'sm'), 'ibtn', 'Reset zoom')}</div>${card}</div>`;
  }
  return { top: pageTop(S.gScope === 'local' ? 'Graph around a note' : 'Graph', p), body: `<div class="gwrap">${side}${canvas}</div>`, flush: true };
}

/* ---- daily */
function dailyView(p) {
  const d0 = new Date(2026, 11, 1), lead = (d0.getDay() + 6) % 7;
  const has = new Set([1, 2, 5, 8, 9, 12, 15, 16, 17, 18, 19]);
  const cells = ['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((x) => `<span class="dn">${x}</span>`).join('') + '<span class="blank"></span>'.repeat(lead) +
    Array.from({ length: 31 }, (_, i) => `<button class="${has.has(i + 1) ? 'has' : ''}${i + 1 === 19 ? ' today' : ''}" data-act="toast" data-arg="Opens ${i + 1} December (mockup)" aria-label="${i + 1} December">${i + 1}</button>`).join('');
  const entries = S.daily.map((e) => `<div class="e"><time>${e.t}</time>${inline(e.text)}</div>`).join('');
  const head = `<div class="daily-head">${abtn('toast', 'Yesterday (mockup)', ic('chevL'), 'ibtn', 'Previous day')}<h1>Saturday, 19 December</h1>${abtn('toast', 'No later day yet', ic('chevR'), 'ibtn', 'Next day')}</div>`;
  return {
    top: pageTop('Today', p),
    body: `<div class="page" style="max-width:980px">${head}<span class="note">${TODAY_PATH}</span>
    <div class="dgrid"><div style="display:grid;gap:18px"><div class="card"><h3>Captured today</h3><div class="tl">${entries}</div>${abtn('captoday', '', ic('plus', 'sm') + ' Add to today', 'btn pri', '', 'style="justify-self:start"')}</div>
      <div class="widgets2">${widgetHTML('```widget tasks\n```')}${widgetHTML('```widget inbox\n```')}</div>
      <div class="card"><h3>Body</h3><div class="doc" style="padding:0;font-size:16px"><p>Slow morning. The starter doubled, so bread tonight. Thinking about what <span class="wl" data-act="open" data-arg="Capture gestures">Capture gestures</span> should feel like on the lock screen.</p></div></div></div>
      <div class="card"><h3>December 2026</h3><div class="cal">${cells}</div><p class="note">A dot means a note exists. Today's file is created on the first write. The day starts at ${S.opt.dayStart === '0' ? 'midnight' : S.opt.dayStart + ' am'} in your home time zone.</p></div></div></div>`,
  };
}

/* ---- slip box */
function inboxView(p) {
  const cards = (S.demo === 'empty-slip' || S.demo === 'first-run' ? [] : S.inbox).map((x, i) => {
    if (x.lit && S.opt.litTo !== 'slip') return '';
    const note = allNotes().find((n) => n[0] === x.title);
    const text = note ? note[4] : x.title;
    const pers = x.person ? `<span class="sgchip static">${ic('user', 'sm')} Mentions <b>${esc(x.person)}</b>${abtn('ibx', i + ':person', 'Link', 'sgo')}</span>` : '';
    const src = x.lit ? `<span class="sgchip static">${ic('quote', 'sm')} Highlight from <b>${esc(x.lit)}</b></span>` : '';
    const best = x.best ? `<div class="match">${ic('sparkles', 'sm')}<span>Closest: <b class="wl" data-act="open" data-arg="${esc(x.best[0])}">${esc(x.best[0])}</b></span><span class="cl ${x.best[1] >= 0.7 ? 'hi' : ''}">${closeness(x.best[1])}</span><span class="meter"><i style="width:${Math.round(x.best[1] * 100)}%"></i></span></div>` : '';
    const prim = x.kind === 'append' && x.best
      ? abtn('ibx', i + ':append', ic('arrow', 'sm') + ' Add to ' + esc(x.best[0]), 'btn pri sm')
      : abtn('ibx', i + ':make', ic('filenew', 'sm') + ' Make note "' + esc(x.suggestTitle || x.title) + '"' + (x.suggestFolder ? ' in ' + esc(x.suggestFolder) : ''), 'btn pri sm');
    const sec = (x.kind === 'append' ? abtn('ibx', i + ':make', ic('filenew', 'sm') + ' Make its own note', 'btn sm') : '') + abtn('ibx', i + ':pick', ic('folder', 'sm') + ' Move to folder', 'btn sm', '', `aria-expanded="${S.movePick === i}"`);
    const picker = S.movePick === i ? `<div class="fpickl" role="menu" aria-label="Move to folder">${FOLDERS.filter((f) => f !== 'Inbox').map((f) => abtn('ibx', i + ':file:' + f, ic(depth(f) ? 'folder' : 'folder', 'sm') + '<span>' + esc(pathShow(f)) + '</span>', 'fpi', '', `role="menuitem" style="padding-left:${10 + depth(f) * 16}px"`)).join('')}</div>` : '';
    return `<article class="icard"><header><b>${esc(x.title)}</b><span class="m">${esc(x.age)}</span></header><p class="itext">${esc(text)}</p>${src}${pers}${best}<p class="note">${esc(x.why)}</p><div class="row2">${prim}${sec}${abtn('ibx', i + ':later', 'Later', 'btn sm')}${abtn('ibx', i + ':drop', ic('archive', 'sm') + ' Let it go', 'btn sm')}</div>${picker}</article>`;
  }).join('');
  return {
    top: pageTop('Slip box', p, abtn('capnew', '', ic('plus', 'sm') + (p ? '' : ' Capture'), 'btn sm')),
    body: `<div class="page"><h1>Slip box</h1><p class="lead">Quick thoughts wait here until you know what they are. Come when you like; nothing is due. Letting one go moves it to Archive, where search still finds it.</p>
      ${cards || `<p class="note empty-slip">Nothing waiting here.</p>`}
      ${cards ? '<p class="note">Suggestions are computed on the server from meaning and shown here. Without the server, a plain word match does the same job offline.</p>' : ''}</div>`,
  };
}
function runInbox(arg) {
  const [i, how, dest] = arg.split(':'); const x = S.inbox[+i];
  if (!x) return;
  if (how === 'pick') { S.movePick = S.movePick === +i ? null : +i; render(); return; }
  S.movePick = null;
  if (how === 'file') { S.inbox.splice(+i, 1); const ex = allNotes().find((n) => n[0] === x.title && n[1] === 'Inbox'); if (ex) ex[1] = dest; else S.extra.push([x.title, dest, [], [], x.title, 'now', 4]); toast('Moved "' + x.title + '" to ' + pathShow(dest) + '. Send it back from the note menu.'); render(); return; }
  if (how === 'person') { x.person = null; toast('Linked ' + 'the person into the note'); render(); return; }
  S.inbox.splice(+i, 1);
  if (how === 'append') toast('Added to "' + x.best[0] + '" as a quote. The fleeting note moved to Archive.');
  if (how === 'make') toast('Made "' + (x.suggestTitle || x.title) + '" in ' + (x.suggestFolder || 'Notes'));
  if (how === 'later') { S.inbox.push(x); toast('Moved to the bottom of the slip box'); }
  if (how === 'drop') { S.archived = (S.archived || 0) + 1; toast('Moved to Archive/. Still searchable, and it can come back.'); }
  render();
}

/* ---- more: the phone's way to every screen that has no tab */
function moreView(p) {
  const row = (id, icon, label, sub) => abtn('go', id, `<span class="si">${ic(icon, 'sm')}</span><span class="sl"><b>${label}</b><span>${esc(sub)}</span></span>${ic('chevR', 'sm')}`, 'srowl');
  return { top: pageTop('More', p), body: `<div class="page setpage">
    <div class="slist">${row('inbox', 'inbox', 'Slip box', 'Quick thoughts to sort when you like')}${row('literature', 'book', 'Literature', S.lit.length + ' sources from Harbor and Glimmer')}${row('graph', 'graph', 'Graph', 'How your notes connect')}</div>
    <div class="slist">${row('trash', 'trash', 'Trash', S.trash.length + ' deleted notes, kept 30 days')}${row('prefs', 'prefs', 'Settings', 'Sync, capture, editor, reading')}</div>
    <div class="slist">${row('palette', 'command', 'Command palette', 'Everything the app can do')}</div>
    <p class="note">Inky Letters ${BUILD} · API v1</p></div>` };
}
/* ---- literature and the Glimmer player */
function player() {
  const own = S.screen !== 'literature';
  const pi = S.doc.findIndex((r) => kind(r) === 'p' && /\. /.test(r));
  const s = own ? { title: DOC_TITLE, text: (S.doc[pi] || '').replace(/\[\[([^\]|]*)\|?([^\]]*)\]\]/g, (m, x, y) => y || x).replace(/[*=_^\[\]]/g, '').split('. ')[0] + '.' } : (S.lit.find((x) => x.id === S.litOpen) || S.lit[0]);
  const words = s.text.split(' ');
  const at = Math.min(words.length - 1, 4);
  const sent = words.map((w, i) => (i === at ? `<mark class="gw">${esc(w)}</mark>` : esc(w))).join(' ');
  return `<div class="gplayer" role="region" aria-label="Listening, Glimmer player">
    <div class="gp-top">${abtn('playpause', '', ic(S.playing ? 'pause' : 'play', 'sm'), 'ibtn', S.playing ? 'Pause' : 'Play')}<span class="gp-t"><b>${esc(s.title)}</b><span>Glimmer · voice Heart · 1.0x</span></span><span class="gp-tm">0:12 / 3:40</span>${abtn('hl', '', ic('mark', 'sm'), 'ibtn', 'Highlight this sentence')}${abtn('listen', '', ic('x', 'sm'), 'ibtn', 'Close player')}</div>
    <div class="gp-bar"><i style="width:6%"></i></div><p class="gp-line">${sent}</p></div>`;
}
function literatureView(p) {
  const s = S.lit.find((x) => x.id === S.litOpen);
  const where = S.opt.litTo === 'slip' ? 'New highlights go to the slip box.' : 'New highlights are only logged here.';
  if (!s) {
    const rows = S.lit.map((x) => `<button class="nrow" data-act="litopen" data-arg="${x.id}"><span class="t">${esc(x.title)}</span><span class="m">${esc(x.when)}</span><span class="p">${ic(x.src === 'Glimmer' ? 'book' : 'bookmark', 'sm')} ${x.src} · ${x.quotes.length} ${x.quotes.length === 1 ? 'highlight' : 'highlights'}</span></button>`).join('');
    return { top: pageTop('Literature', p), body: `<div class="page"><h1>Literature</h1><p class="lead">What you read and listened to, as plain notes in <code class="inl">Literature/</code>. Harbor and Glimmer send their highlights here on their own. ${where}</p><div class="card flush">${rows}</div>
      <p class="note">${abtn('setsec', 'reading', 'Change where highlights go', 'btn sm')}</p></div>` };
  }
  const qs = s.quotes.map((q, i) => `<blockquote class="lq"><p>${esc(q.q)}</p>${q.note ? `<p class="ln">${esc(q.note)}</p>` : ''}<div class="row2"><span class="sgchip static">${ic(q.sent ? 'check' : 'inbox', 'sm')} ${q.sent ? 'In the slip box' : 'Only logged'}</span>${q.sent ? '' : abtn('litsend', s.id + ':' + i, 'Send to slip box', 'btn sm')}</div></blockquote>`).join('');
  return { top: `${abtn('litopen', '', ic('chevL') + '<span class="bk">Literature</span>', 'backbtn', 'Back to Literature')}<div class="ttl">${esc(s.title)}</div><span class="grow"></span>${abtn('listen', '', ic('play', 'sm') + ' Listen', 'btn sm')}${chip(p)}`,
    body: `${S.listen ? player() : ''}<div class="page"><h1>${esc(s.title)}</h1><p class="note">${s.src} · ${esc(s.by)} · ${esc(s.when)} · saved as <code class="inl">Literature/${esc(s.title)}.md</code></p><p class="lead">${esc(s.text)}</p><div class="sect"><span>Highlights</span><span>${s.quotes.length}</span></div>${qs}</div>` };
}

/* ---- updates: only what the watcher's files can say (docs/UPDATE.md): available.json, result, heartbeat */
const UPD_STATES = [['uptodate', 'Up to date'], ['checking', 'Checking'], ['available', 'Update available'], ['updating', 'Updating'], ['ok', 'Updated'], ['failed', 'Failed'], ['skipped', 'Already newest'], ['nobeat', 'Not installed']];
function updatesHTML() {
  const u = S.upd;
  const H = {
    uptodate: ['check', '', 'Inky Letters is up to date', `This server runs ${BUILD}. Nothing newer was found.`],
    checking: ['sync', 'accent', 'Looking for a new version', 'Asking the image registry what is newest. This takes a few seconds.'],
    available: ['download', 'accent', `Version ${NEXT_BUILD} is available`, `This server runs ${BUILD}. Updating restarts the server for a moment. Your notes are not touched.`],
    updating: ['sync', 'accent', 'Update requested', 'The server finishes any writes in progress, saves a snapshot, then starts the new version. This page may not answer for a moment.'],
    ok: ['check', '', `Now running ${NEXT_BUILD}`, 'The new version started and reported healthy.'],
    failed: ['alert', 'alert', 'The update did not finish', `The server is still on ${BUILD}. The new version started but never reported healthy, so the server went back by itself and restored the snapshot taken just before.`],
    skipped: ['check', '', 'Already on the newest version', 'Nothing to install.'],
    nobeat: ['alert', 'alert', 'The updater is not installed', 'The server has not heard from the updater, so this page cannot check or start an update. The install notes say how to add it.'],
  }[u];
  const act = {
    uptodate: abtn('upd', 'checking', 'Check now', 'btn sm'),
    available: abtn('upd', 'updating', ic('download', 'sm') + ' Update now', 'btn pri sm'),
    ok: abtn('upd', 'checking', 'Check again', 'btn sm'),
    failed: abtn('upd', 'updating', 'Try again', 'btn pri sm') + abtn('upd', 'checking', 'Check now', 'btn sm'),
    skipped: abtn('upd', 'checking', 'Check again', 'btn sm'),
  }[u] || '';
  const running = u === 'ok' ? NEXT_BUILD : BUILD;
  const newest = ['available', 'updating', 'failed', 'ok'].includes(u) ? NEXT_BUILD : u === 'nobeat' ? 'Not known' : BUILD;
  const checked = { uptodate: '2 minutes ago', checking: 'Now', available: '1 minute ago', updating: '1 minute ago', ok: '3 minutes ago', failed: '6 minutes ago', skipped: '4 minutes ago', nobeat: 'Never' }[u];
  const last = { ok: 'Succeeded, ' + NEXT_BUILD, failed: 'Failed, rolled back to ' + BUILD, nobeat: 'None' }[u] || 'Skipped, already newest';
  const beat = u === 'nobeat' ? 'No signal yet' : '2 minutes ago, every 10 minutes';
  const detail = u === 'failed' ? `<div class="card"><h3>From the updater</h3><pre class="detail">the new version started but never reported healthy\nrolled back to ${BUILD}\ndatabase snapshot restored</pre><p class="note">The updater's own message, shown as written.</p></div>` : '';
  const win = u === 'ok'
    ? `<span>Build</span><b>${BUILD} · API v1</b><span>Reload</span><b class="rl">This window is older than the server. ${abtn('toast', 'Reloading (mockup)', 'Reload to use ' + NEXT_BUILD, 'btn sm')}</b>`
    : `<span>Build</span><b>${BUILD} · API v1</b><span>Reload</span><b>Not needed, this window matches the server.</b>`;
  return `<div class="mockctl" role="group" aria-label="Mockup control, not part of the app"><span>Show</span><div class="seg">${UPD_STATES.map(([id, l]) => abtn('upd', id, l, '', '', `aria-pressed="${u === id}"`)).join('')}</div></div>
    <div class="banner ${H[1]}">${ic(H[0])}<div class="grow"><b>${H[2]}</b><span>${H[3]} ${flag('S4', 'Reads available.json, result and heartbeat; writes requested or check')}</span></div></div>
    ${act ? `<div class="row2">${act}</div>` : ''}${detail}
    <div class="card"><h3>This server</h3><div class="kv"><span>Running</span><b>${running}</b><span>Newest</span><b>${newest}</b><span>Last checked</span><b>${checked}</b><span>Updater heartbeat</span><b>${beat}</b><span>Last result</span><b>${last}</b></div></div>
    <div class="card"><h3>This window</h3><div class="kv">${win}</div></div>`;
}

/* ---- settings */
const SECS = [['sync', 'Sync', 'sync'], ['device', 'This device', 'phone'], ['capture', 'Capture', 'plus'], ['editor', 'Editor', 'pen'], ['vines', 'Margin notes', 'sup'], ['suggest', 'Suggestions', 'sparkles'], ['contacts', 'Contacts', 'users'], ['widgets', 'Widgets', 'widget'], ['bookmarks', 'Bookmarks', 'bookmark'], ['reading', 'Reading', 'book'], ['daily', 'Daily notes', 'daily'], ['look', 'Appearance', 'eye'], ['updates', 'Updates', 'download'], ['local', 'Local copy', 'laptop'], ['data', 'Your data', 'download']];
function prefsView(p) {
  const st = {
    synced: { cls: '', t: 'Everything is on this device and on the server.', d: 'Last synced 12 seconds ago. Nothing is waiting.' },
    syncing: { cls: 'accent', t: 'Sending 2 of 5 changes.', d: 'You can keep writing. The cursor never waits for the network.' },
    offline: { cls: '', t: 'You are offline. Writing still works.', d: '3 changes are saved on this device and will send when the connection returns.' },
    conflict: { cls: 'alert', t: 'One note needs you.', d: 'Weekend workshop changed on two devices. Nothing was overwritten.' },
    failed: { cls: 'alert', t: '2 changes could not be sent.', d: 'The server did not take them yet. Your words are safe on this device. Trying again in 30 seconds.' },
    stuck: { cls: 'alert', t: 'A change has waited 2 days to reach your server.', d: 'Slow software exists only on this device until it sends. Connect to your server soon, or export the note now.' },
  }[S.sync];
  const persistBanner = S.persist === false ? `<div class="banner accent">${ic('alert')}<div class="grow"><b>This browser has not agreed to keep your notes here</b><span>Notes on your server are safe. A change not yet sent could be lost if the browser clears its storage. Adding Inky Letters to the Home Screen usually makes it agree. ${flag('G4', 'navigator.storage.persist() was denied')}</span></div>${abtn('toast', 'Asked again, the browser said no (mockup)', 'Ask again', 'btn sm')}</div>` : '';
  const sw = (key, label, desc = '') => `<div class="srow">${abtn('opt', key, '', 'switch', label, `aria-pressed="${!!S.opt[key]}"`)}<span class="sl"><b>${label}</b>${desc ? `<span>${desc}</span>` : ''}</span></div>`;
  const pick = (key, label, opts, desc = '') => `<div class="srow col"><span class="sl"><b>${label}</b>${desc ? `<span>${desc}</span>` : ''}</span><div class="seg" role="group" aria-label="${label}">${opts.map(([v, l]) => abtn('optv', key + ':' + v, l, '', '', `aria-pressed="${S.opt[key] === v}"`)).join('')}</div></div>`;
  const code = (t) => `<code class="inl">${esc(t)}</code>`;
  const sec = S.setSec;
  let c = '';
  if (sec === 'sync') {
    const base = [['Slow software, edited 09:41'], ['Journal/2026/2026-12-19, capture 09:44'], ['Weekend workshop, edited 09:52']];
    const ob = { offline: base, syncing: base, failed: [['Slow software, edited 09:41', 'Trying again in 30 s'], ['Sourdough starter log, edited 09:52', 'Too large for the server (413). Kept on this device.']], stuck: [['Slow software, edited Dec 19', 'Waiting 2 days']] }[S.sync];
    const outbox = ob ? `<div class="card"><h3>Waiting to send</h3>${ob.map(([t, n]) => `<div class="row2">${ic('doc', 'sm')}<span>${t}</span>${n ? `<span class="note" style="flex-basis:100%;padding-left:26px">${n}</span>` : ''}</div>`).join('')}</div>` : '';
    const syncBtn = { conflict: abtn('go', 'conflict', 'Review', 'btn pri sm'), failed: abtn('retry', '', 'Try again now', 'btn pri sm'), stuck: abtn('toast', 'Markdown file exported (mockup)', 'Export note', 'btn sm') + abtn('retry', '', 'Sync now', 'btn pri sm') }[S.sync] || abtn('toast', 'Sync started (mockup)', 'Sync now', 'btn sm');
    c = `<div class="banner ${st.cls}">${ic(S.sync === 'offline' ? 'cloudoff' : ['conflict', 'failed', 'stuck'].includes(S.sync) ? 'alert' : 'sync')}<div class="grow"><b>${st.t}</b><span>${st.d}</span></div>${syncBtn}</div>${outbox}
    <div class="banner accent">${ic('download')}<div class="grow"><b>A new version is ready</b><span>Reload to use it. Your open note stays as it is. ${flag('G10', 'Client and server version skew')}</span></div>${abtn('toast', 'Reloading (mockup)', 'Reload', 'btn sm')}</div>
    <div class="card"><h3>Devices</h3>${DEVICES.map((d) => `<div class="row2">${ic(d.kind, 'sm')}<b style="font-weight:500">${esc(d.name)}</b><span class="note">${esc(d.seen)}</span></div>`).join('')}</div>`;
  } else if (sec === 'device') {
    c = `<div class="card"><h3>This device</h3><div class="kv"><span>Name</span><b>Autumn's iPhone</b><span>Notes on this device</span><b>${allNotes().length} of ${allNotes().length}</b><span>Attachments</span><b>Load when opened</b><span>Storage is kept</span><b style="display:flex;gap:8px;align-items:center">${S.persist === false ? ic('alert', 'sm') + ' Not kept' : ic('check', 'sm') + ' Persistent'} ${flag('G4', 'Ask the browser not to evict the replica')}</b></div>
      ${persistBanner}
      <p class="note">Notes live on this device first. If the browser ever clears its storage, unsent changes would be lost, so this app asks it not to and warns you when something has waited too long.</p></div>`;
  } else if (sec === 'capture') {
    c = `<div class="card"><h3>Quick capture ${flag('R5')}</h3>
      ${pick('defDest', 'The + button starts', [['note', 'A new note'], ['fleeting', 'A fleeting note'], ['today', 'A journal line']], 'It always starts a note unless you change this.')}
      ${pick('folderMode', 'New notes go to', [['inbox', 'Inbox'], ['current', 'The folder I am in'], ['ask', 'Ask each time']], 'You can still change the folder in the sheet with the folder button.')}
      ${sw('capLog', "Also log new notes in today's journal under the date", 'Off by default. When on, each capture adds a line such as 09:57 Captured [[note]] to today.')}
      ${sw('suggest', 'Suggest people and related notes while typing')}
      ${sw('editorBar', 'Show the format bar in the capture sheet')}</div>`;
  } else if (sec === 'reading') {
    c = `<div class="card"><h3>Highlights from Harbor and Glimmer</h3>${pick('litTo', 'New highlights go to', [['slip', 'The slip box'], ['log', 'Only logged']], 'Either way they are saved as notes in Literature. The slip box also asks nothing of you.')}</div>
    <div class="card"><h3>Listening</h3><p class="note">The player is Glimmer's own, shown pinned above the note. It reaches Glimmer over Tailscale with its own token. Nothing it plays is stored in your notes.</p></div>
    <div class="card"><h3>Markdown in, markdown out</h3><p class="note">Each app writes its highlights as plain markdown through a write-only door. Notebook keeps the files; the apps keep nothing of yours in a second place.</p></div>`;
  } else if (sec === 'editor') {
    c = `<div class="card"><h3>Editor ${flag('R5')}</h3>${sw('editorBar', 'Format bar', 'Above the text on desktop, above the keyboard on a phone.')}${sw('props', 'Show properties')}${sw('readFirst', 'Open notes in Viewing mode')}</div>
      <div class="card"><h3>Shortcuts</h3><div class="kv"><span>Bold, italic</span><b><kbd>Ctrl+B</kbd> <kbd>Ctrl+I</kbd></b><span>Link a note</span><b><kbd>Ctrl+K</kbd> or type <kbd>[[</kbd></b><span>Callout</span><b><kbd>Ctrl+Shift+C</kbd></b><span>Margin note</span><b><kbd>Ctrl+Alt+M</kbd></b><span>Bookmark</span><b><kbd>Ctrl+D</kbd></b><span>Switcher</span><b><kbd>Ctrl+Shift+K</kbd></b></div></div>`;
  } else if (sec === 'vines') {
    c = `<div class="card"><h3>Margin notes ${flag('R5', 'Like vines in the Grove blog engine')}</h3>${sw('vines', 'Show margin notes', 'On desktop they sit beside the line. On a phone they open under the paragraph.')}
      <p class="note">Write ${code('[^1]')} after the words, and a line ${code('[^1]: your note')} anywhere in the file. This is the standard footnote form, so any markdown tool reads it. You will rarely type it: the Margin note button writes both. Off, they show as small numbers with the notes in a list. The file never changes.</p></div>`;
  } else if (sec === 'suggest') {
    c = `<div class="card"><h3>Suggestions ${flag('R5')}</h3>${sw('suggest', 'Show suggestions', 'The chips above the footer, in capture, and in the slip box.')}${sw('contacts', 'Link people from Contacts')}${sw('bookmarkHints', 'Offer to bookmark pasted links and busy notes')}${sw('embeddings', 'Related by meaning, from the server index', 'Without it, a plain word match works offline.')}</div>
      <div class="card"><h3>How a suggestion is made</h3><div class="kv"><span>Names</span><b>Exact match against Contacts</b><span>Meaning</span><b>Closeness over the whole vault</b><span>Choosing</span><b>A small model picks among the ten closest</b></div><p class="note">The model never sees the whole vault, so the size of your vault does not limit it. You always decide.</p></div>`;
  } else if (sec === 'contacts') {
    c = `<div class="card"><h3>Contacts ${flag('R5')}</h3><p class="note">Each person is a note in the People folder. Aliases are what gets matched in your text.</p>${PEOPLE.map((x) => `<div class="row2">${ic('user', 'sm')}<b style="font-weight:500">${esc(x.title)}</b><span class="note">${x.aliases.map(esc).join(', ')}</span></div>`).join('')}${abtn('toast', 'Adds a note in People (mockup)', ic('plus', 'sm') + ' Add a person', 'btn sm', '', 'style="justify-self:start"')}</div>`;
  } else if (sec === 'widgets') {
    c = `<div class="card"><h3>Widgets ${flag('R5')}</h3>${sw('widgets', 'Render widget blocks')}<p class="note">A widget is a fenced block. The first line is the word widget and a name.</p>
      <div class="codeblk"><div class="lang">markdown</div><pre>${esc('```widget tasks\nscope: Projects\n```')}</pre></div>
      <div class="kv"><span>tasks</span><b>Open tasks across the vault</b><span>recent</span><b>Recently edited notes</b><span>inbox</span><b>The slip box</b><span>bookmarks</span><b>Your bookmarks</b></div>${widgetHTML('```widget recent\n```')}</div>`;
  } else if (sec === 'bookmarks') {
    c = `<div class="card"><h3>Bookmarks ${flag('R5')}</h3><p class="note">Stored as a plain file, ${code('_ink/bookmarks.md')}, so they sync like everything else.</p>${S.bookmarks.map((b, i) => `<div class="row2">${ic(b.kind === 'url' ? 'ext' : 'bookmark', 'sm')}<b style="font-weight:500">${esc(b.title)}</b><span class="note">${b.kind}</span><span class="grow" style="flex:1"></span>${abtn('bmdel', i, ic('x', 'sm'), 'ibtn sm', 'Remove ' + b.title)}</div>`).join('')}</div>`;
  } else if (sec === 'daily') {
    const zoneName = { 'America/New_York': 'Eastern (Atlanta)', 'America/Chicago': 'Central', 'America/Denver': 'Mountain', 'America/Los_Angeles': 'Pacific', UTC: 'UTC' }[S.opt.tz];
    c = `<div class="card"><h3>Daily notes</h3><div class="kv"><span>Folder</span><b>Journal/YYYY</b><span>File name</span><b>YYYY-MM-DD.md</b><span>Template</span><b>Blank, templates come later</b></div></div>
    <div class="card"><h3>Which day is today</h3>${pick('dayStart', 'New day starts at', [['0', 'Midnight'], ['3', '3 am'], ['4', '4 am']], 'Before this hour, Today opens the previous day.')}
    ${pick('tz', 'Home time zone', [['America/New_York', 'Eastern'], ['America/Chicago', 'Central'], ['America/Denver', 'Mountain'], ['America/Los_Angeles', 'Pacific'], ['UTC', 'UTC']], 'One zone for every device, so a day is the same note everywhere. Change it here if you move; daylight saving is followed automatically.')}
    <p class="note">Now: ${esc(zoneName)}. Saved in ${code('_ink/settings.md')} in your vault, so it syncs and survives a restore.</p></div>`;
  } else if (sec === 'look') {
    c = `<div class="card"><h3>Appearance</h3><div class="kv"><span>Theme</span><b>Estate, dark</b><span>Accent</span><b>Amber (try others under Tweaks)</b><span>Icons</span><b>Lucide, bundled</b></div></div>`;
  } else if (sec === 'updates') {
    c = updatesHTML();
  } else if (sec === 'local') {
    c = `<div class="card"><h3>Local copy on this Mac ${flag('D15', 'A later item, not a build slice')}</h3><div class="srow">${abtn('toast', 'Later, with the desktop app (mockup)', '', 'switch', 'Keep a copy of the vault on this Mac', 'aria-pressed="false"')}<span class="sl"><b>Keep a copy of the vault on this Mac</b><span>A desktop app would keep real files on the MacBooks and the Mac mini, so reads are instant. Still one writer: the server.</span></span></div><p class="note">Not built yet. Shown so the settings have room for it.</p></div>`;
  } else {
    c = `<div class="card"><h3>Your data</h3><div class="row2">${abtn('toast', 'Zip made from this device (mockup)', ic('download', 'sm') + ' Export all notes', 'btn')}${flag('G8', 'Works even if the server is down')}${abtn('go', 'trash', ic('trash', 'sm') + ` Trash (${S.trash.length})`, 'btn')}${abtn('go', 'firstsync', 'See first sync', 'btn')}</div><p class="note">The vault is plain markdown on the server. This export is a second copy from what is on this device.</p></div><p class="note">Inky Letters ${BUILD} · API v1</p>`;
  }
  if (!sec) {
    const sum = { sync: st.t, device: "Autumn's iPhone, storage kept", capture: S.opt.defDest === 'note' ? 'Starts a new note' : S.opt.defDest === 'fleeting' ? 'Starts a fleeting note' : 'Starts a journal line', editor: 'Format bar ' + (S.opt.editorBar ? 'on' : 'off'), vines: S.opt.vines ? 'On' : 'Off', suggest: S.opt.suggest ? 'On' : 'Off', contacts: PEOPLE.length + ' people', widgets: S.opt.widgets ? 'On' : 'Off', bookmarks: S.bookmarks.length + ' saved', daily: 'Journal/YYYY, day starts ' + (S.opt.dayStart === '0' ? 'at midnight' : 'at ' + S.opt.dayStart + ' am'), look: 'Estate, dark, amber', updates: { uptodate: 'Up to date', checking: 'Checking now', available: 'A newer version is available', updating: 'Updating', ok: 'Updated to ' + NEXT_BUILD, failed: 'The last update did not finish', skipped: 'Already the newest', nobeat: 'The updater is not installed' }[S.upd], local: 'Not built yet', data: 'Export, trash, first sync' };
    const G = [['Sync', ['sync', 'device']], ['Writing', ['capture', 'editor', 'vines']], ['Smart help', ['suggest', 'contacts', 'widgets', 'bookmarks']], ['Reading', ['reading']], ['Notes', ['daily']], ['App', ['updates', 'look', 'local', 'data']]];
    const row = (id) => { const [, l, ico] = SECS.find((x) => x[0] === id); return abtn('setsec', id, `<span class="si">${ic(ico, 'sm')}</span><span class="sl"><b>${l}</b><span>${esc(sum[id])}</span></span>${ic('chevR', 'sm')}`, 'srowl'); };
    return { top: pageTop('Settings', p), body: `<div class="page setpage">${G.map(([g, ids]) => `<div><div class="sect" style="padding-left:4px">${g}</div><div class="slist">${ids.map(row).join('')}</div></div>`).join('')}<p class="note">Inky Letters ${BUILD} · API v1</p></div>` };
  }
  const title = SECS.find((x) => x[0] === sec)[1];
  return { top: `${abtn('setback', '', ic('chevL') + '<span class="bk">Settings</span>', 'backbtn', 'Back to settings')}<div class="ttl">${esc(title)}</div><span class="grow"></span>${chip(p)}`, body: `<div class="page setpage">${c}</div>` };
}

function firstSyncView(p) {
  const pct = S.firstPct, n = Math.round(NOTES.length * pct / 100);
  const intr = S.demo === 'first-sync-interrupted' && pct < 100;
  return {
    top: pageTop('Setting up this device', p),
    body: `<div class="page"><h1>Bringing your notes here</h1><p class="lead">Notes arrive first. You can open one and start writing now. Attachments load the first time you open a note that uses them.</p>
    ${intr ? `<div class="banner alert">${ic('cloudoff')}<div class="grow"><b>Stopped at ${n} of ${NOTES.length} notes</b><span>The connection dropped. What arrived is already here and nothing was lost. It picks up where it stopped once the connection is back.</span></div>${abtn('firstretry', '', 'Try again', 'btn pri sm')}</div>` : ''}
    <div class="card progress"><div class="big">${n} <span style="color:var(--ink-faint);font-size:20px">of ${NOTES.length} notes</span></div><div class="bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><i style="width:${pct}%"></i></div>
    <ul class="checks"><li>${ic('check')} List of notes</li><li class="${pct > 50 ? '' : 'wait'}">${ic('check')} Note text</li><li class="${pct >= 100 ? '' : 'wait'}">${ic('check')} Links and tags</li><li class="${pct >= 100 ? '' : 'wait'}">${ic('check')} Search index on this device ${flag('G1')}</li></ul>
    <div class="row2">${intr ? '' : abtn('adv', '', pct >= 100 ? 'Start over' : 'Simulate more progress', 'btn')}${abtn('go', 'editor', 'Open a note now', 'btn pri')}</div></div>
    <p class="note">Stored on this device only. It asks the browser to keep it. ${flag('G4')}</p></div>`,
  };
}

function trashView(p) {
  const rows = S.trash.length ? S.trash.map((t, i) => `<div class="trow"><span class="t">${esc(t.title)}</span>${abtn('untrash', i, ic('restore', 'sm') + ' Restore', 'btn sm')}<span class="m">${esc(t.folder)} · deleted ${esc(t.when)} on ${esc(t.dev)}</span></div>`).join('') : '<p class="note">Nothing here. Deleted notes show up here and can always come back.</p>';
  return { top: pageTop('Trash', p, abtn('go', 'notes', 'Notes', 'btn sm')), body: `<div class="page"><h1>Trash</h1><p class="lead">A deleted note is a marker in the log, not a lost file. Every version is still in its history. ${flag('G3')}</p>${rows}</div>` };
}

/* ---- conflict */
function merged() {
  const h1 = { mine: ['Room: upstairs studio'], theirs: ['Room: garden room'], both: ['Room: upstairs studio', 'Room: garden room'] }[S.cfH1];
  return ['# Weekend workshop', 'Date: Saturday 9 January'].concat(h1 || ['(choose a room above)'], ['Bring:', '- apron', '- tape', '- notebook', 'Ends at 3 pm']);
}
function conflictView(p) {
  const C = CONFLICT;
  if (S.cfDone) {
    return { top: pageTop('Conflict', p), body: `<div class="page"><div class="banner">${ic('check')}<div class="grow"><b>Saved as a new version</b><span>Your version and theirs both stay in history for Weekend workshop.</span></div></div>${abtn('cfreset', '', 'Start over (mockup)', 'btn', '', 'style="justify-self:start"')}</div>` };
  }
  const col = (id, title, sub, lines, marks, act) => `<section class="cfcol${act && S.cfPick === act ? ' pick' : ''}"${p && S.cfTab !== id ? ' hidden' : ''}><header><b>${title}</b><span>${sub}</span></header><pre>${lines.map((l, i) => `<div class="${marks[i] || ''}">${esc(l)}</div>`).join('')}</pre>${act ? `<footer>${abtn('cfpick', act, act === 'mine' ? 'Keep mine' : 'Keep theirs', 'btn sm', '', 'style="width:100%"')}</footer>` : ''}</section>`;
  const seg = p ? `<div class="seg" role="group" aria-label="Version">${[['base', 'Base'], ['ours', 'Yours'], ['theirs', 'Theirs']].map(([id, l]) => abtn('cftab', id, l, '', '', `aria-pressed="${S.cfTab === id}"`)).join('')}</div>` : '';
  const cols = `${seg}<div class="cfx">${col('base', 'Base', 'Where both started, Thursday 18:02', C.base, {}, null)}${col('ours', 'Yours', 'This iPhone, offline 20:41', C.ours, C.oursMarks, 'mine')}${col('theirs', 'Theirs', 'MacBook Air, 21:10', C.theirs, C.theirsMarks, 'theirs')}</div>`;
  const hunks = S.cfPick === 'merge' ? `<div style="display:grid;gap:10px">
    <div class="hunk clash"><div class="hh">Room <span class="tag clash">Both changed this</span></div><div class="row2">${abtn('cfh1', 'mine', 'Use mine: upstairs studio', 'btn sm', '', `aria-pressed="${S.cfH1 === 'mine'}" style="${S.cfH1 === 'mine' ? 'border-color:var(--accent);color:var(--accent)' : ''}"`)}${abtn('cfh1', 'theirs', 'Use theirs: garden room', 'btn sm', '', `style="${S.cfH1 === 'theirs' ? 'border-color:var(--accent);color:var(--accent)' : ''}"`)}${abtn('cfh1', 'both', 'Keep both lines', 'btn sm', '', `style="${S.cfH1 === 'both' ? 'border-color:var(--accent);color:var(--accent)' : ''}"`)}</div></div>
    <div class="hunk"><div class="hh">Bring <span class="tag ok">Only you changed this</span></div><span class="note">Adds "- tape". Applied.</span></div>
    <div class="hunk"><div class="hh">Ends at <span class="tag ok">Only they changed this</span></div><span class="note">4 pm becomes 3 pm. Applied.</span></div>
    <div class="result"><div class="sect"><span>Result</span></div><pre>${merged().map((l) => `<div class="${l.startsWith('(') ? 'unset' : ''}">${esc(l)}</div>`).join('')}</pre></div></div>` : '';
  const ready = S.cfPick === 'mine' || S.cfPick === 'theirs' || (S.cfPick === 'merge' && S.cfH1);
  const warn = S.cfPick === 'theirs' ? 'Your version stays in history and can be restored.' : S.cfPick === 'mine' ? "Their version stays in history and can be restored." : S.cfPick === 'merge' ? 'The merged text is saved as a new version. Both originals stay in history.' : 'Nothing is saved until you press the button.';
  const actions = `<div class="row2">${abtn('cfpick', 'merge', 'Merge', 'btn' + (S.cfPick === 'merge' ? ' pri' : ''))}<span class="note" style="flex:1">${warn}</span>${abtn('cfsave', '', ic('check', 'sm') + ' Save and sync', 'btn pri', '', ready ? '' : 'disabled')}</div>`;
  return {
    top: pageTop('Conflict', p),
    body: `<div class="page" style="max-width:1100px"><div class="banner alert">${ic('alert')}<div class="grow"><b>Two devices changed Weekend workshop</b><span>${C.path}. Yours was written offline. Nothing has been overwritten. ${flag('G7', 'Clean merges could be one tap')}</span></div></div>${cols}${hunks}${actions}</div>`,
  };
}

/* ------------------------------------------------------------ shell */
const DOC_PANELS = ['notes', 'links', 'history'];
function viewFor(p, dev) {
  const sc = S.screen;
  if (['editor', 'reading', 'notes', 'links', 'history'].includes(sc)) return docView(p, dev);
  return { search: searchView, graph: graphView, daily: dailyView, more: moreView, inbox: inboxView, literature: literatureView, prefs: prefsView, firstsync: firstSyncView, trash: trashView, conflict: conflictView }[sc](p, dev);
}
function overlayFor(p) {
  if (S.sheet === 'linkpick') return ovLinkPick(p);
  if (S.sheet === 'capture') return ovCapture(p);
  if (S.sheet === 'switcher') return ovSwitcher(p);
  if (S.screen === 'notes') return ovNotes(p);
  if (S.screen === 'links' || S.screen === 'history') return ovPanel(p);
  if (S.delDialog) return ovDelete();
  return '';
}

function keyboard() {
  const rows = [[10, 'k'], [9, 'k'], [9, 'k']].map(([n]) => `<div class="kr">${'<i></i>'.repeat(n)}</div>`).join('');
  return `<div class="acc" role="toolbar" aria-label="Format">${abtn('fmt', 'bold', ic('bold'), '', 'Bold')}${abtn('fmt', 'italic', ic('italic'), '', 'Italic')}${abtn('fmt', 'mark', ic('mark'), '', 'Highlight')}<span class="sep"></span>${abtn('fmt', 'link', ic('link'), '', 'Link a note')}${abtn('fmt', 'tag', ic('hash'), '', 'Tag')}${abtn('fmt', 'task', ic('task'), '', 'Task')}${abtn('fmt', 'callout', ic('info'), '', 'Callout')}<span class="sep"></span>${abtn('fmt', 'vine', ic('sup'), '', 'Margin note')}${abtn('fmt', 'bookmark', ic('bookmark'), '', 'Bookmark')}${abtn('toast', 'Image picker (mockup)', ic('image'), '', 'Image')}${abtn('toast', 'Undo', ic('undo'), '', 'Undo')}${abtn('kb', '', ic('chevD'), '', 'Hide keyboard')}</div><div class="kb">${rows}<div class="kr"><i class="w"></i><i class="sp"></i><i class="w"></i></div></div>`;
}

function appHTML(dev) {
  const p = dev === 'phone';
  const v = viewFor(p, dev);
  const isDoc = ['editor', 'reading', 'notes', 'links', 'history'].includes(S.screen);
  let foot = v.foot || '';
  if (p) foot = (S.kb && isDoc) ? keyboard() : foot + tabbar();
  const body = `<div class="body"${v.flush ? ' style="overflow:hidden"' : ''}>${v.body}</div>`;
  return `<div class="app ${p ? 'phn' : 'dsk'}${p && S.kb && isDoc ? ' kbup' : ''}">
    ${p ? '' : rail()}
    <section class="main">${p && !S.sheet ? '<button class="pullh" data-act="palette" aria-label="Command palette. Pull down from the top, or tap."><i></i></button>' : ''}<header class="top${v.tall ? ' tall' : ''}">${v.top}</header>${body}${foot}</section>
    ${overlayFor(p)}${S.menu && isDoc ? menuHTML(p) : ''}</div>`;
}

/* ------------------------------------------------------------ viewer */
function devices() { return S.device === 'both' ? ['desktop', 'phone'] : [S.device]; }

function render() {
  const stage = $('#stage');
  const devs = devices();
  if (stage.dataset.devs !== devs.join()) {
    stage.dataset.devs = devs.join();
    stage.innerHTML = devs.map((d) => `<div class="fw" data-dev="${d}"><div class="frame-label">${d === 'phone' ? 'Phone 390 x 844' : 'Desktop 1280 x 800'}</div><div class="frame ${d}"><div class="app-host" style="width:100%;height:100%"></div></div></div>`).join('');
  }
  devs.forEach((d) => {
    const host = $(`.fw[data-dev="${d}"] .app-host`, stage);
    const keep = {};
    ['.body', '.pbody'].forEach((s) => { const e = $(s, host); if (e) keep[s] = e.scrollTop; });
    host.innerHTML = appHTML(d);
    Object.entries(keep).forEach(([s, v]) => { const e = $(s, host); if (e) e.scrollTop = v; });
  });
  chrome();
  fit();
  if (S.focusNext) { S.focusNext = false; focusRaw(); }
  if (S.focusProp) { S.focusProp = false; const f = $('[data-in="pv"], [data-in="pak"]'); if (f) { f.focus(); const n = f.value.length; try { f.setSelectionRange(n, n); } catch (e) { /* ok */ } } }
}

function chrome() {
  const groups = [];
  SCREENS.forEach((s) => { let g = groups.find((x) => x.name === s.group); if (!g) { g = { name: s.group, items: [] }; groups.push(g); } g.items.push(s); });
  const curId = here();
  $('#tabs').innerHTML = groups.map((g) => `<div class="grp"><span class="gl">${g.name}</span>${g.items.map((s) => `<button class="tab" data-act="go" data-arg="${s.id}" aria-current="${curId === s.id ? 'page' : 'false'}">${s.label}</button>`).join('')}</div>`).join('');
  const sc = SCREENS.find((s) => s.id === curId) || SCREENS[0];
  const stl = (sc.states || []).map((id) => (DEMOS.find((d) => d[0] === id) || [id, id])[1]);
  const done = sc.done || [];
  $('#caption').innerHTML = `<div><h2>What you are looking at</h2><p>${esc(sc.what)}</p>${stl.length ? `<p class="stl">Named states on this screen, under Show state: ${stl.map(esc).join(', ')}.</p>` : ''}</div><div><h2>Worth deciding</h2>${sc.ask.length ? `<ul>${sc.ask.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>` : '<p>Nothing open on this screen.</p>'}${done.length ? `<h2 class="done">Already settled</h2><ul class="done">${done.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>` : ''}</div>`;
  $$('[data-dev-btn]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.devBtn === S.device)));
  $('#syncsel').value = S.sync;
  $('#demosel').value = S.demo;
  $('#flagbtn').setAttribute('aria-pressed', String(S.flags));
  $('#kbbtn').setAttribute('aria-pressed', String(S.kb));
  $('#kbbtn').hidden = S.device === 'desktop';
  document.body.classList.toggle('flags', S.flags);
  document.title = 'Inky Letters mockups: ' + sc.label;
}

function fit() {
  const stage = $('#stage');
  const fws = $$('.fw', stage);
  const dims = fws.map((f) => (f.dataset.dev === 'phone' ? [410, 864] : [1280, 800]));
  const gap = 28, avail = stage.clientWidth - 32;
  const total = dims.reduce((a, d) => a + d[0], 0) + gap * (dims.length - 1);
  const k = Math.min(1, avail / total);
  fws.forEach((f, i) => {
    f.style.width = dims[i][0] * k + 'px';
    f.style.height = dims[i][1] * k + 'px';
    $('.frame', f).style.transform = `scale(${k})`;
  });
}

function applyTweaks() {
  const t = S.tweaks, r = document.documentElement.style;
  r.setProperty('--accent', t.accent);
  r.setProperty('--col', t.col + 'px');
  r.setProperty('--fs', t.fs + 'px');
  r.setProperty('--lh', t.lh);
  r.setProperty('--font-prose', { serif: 'var(--font-serif)', sans: 'var(--font-ui)', mono: 'var(--font-mono)' }[t.prose]);
  try { localStorage.setItem('ink-tweaks', JSON.stringify(t)); } catch (e) { /* ignore */ }
  $$('.swatch').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.arg === t.accent)));
  $$('[data-prose]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.prose === t.prose)));
  $('#tw-col').value = t.col; $('#tw-fs').value = t.fs; $('#tw-lh').value = t.lh;
  $('#tw-col-v').textContent = t.col + ' px'; $('#tw-fs-v').textContent = t.fs + ' px'; $('#tw-lh-v').textContent = t.lh;
}

/* ------------------------------------------------------------ actions */
function toast(msg, undoAct) {
  $$('.app').forEach((a) => {
    $$('.toast', a).forEach((t) => t.remove());
    const t = document.createElement('div');
    t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
    if (undoAct) { const u = document.createElement('button'); u.className = 'tundo'; u.dataset.act = undoAct; u.textContent = 'Undo'; t.appendChild(u); }
    a.appendChild(t);
    setTimeout(() => t.remove(), undoAct ? 6000 : 2200);
  });
}

function here() { return S.sheet === 'switcher' && isPal() ? 'palette' : (S.sheet || (S.screen === 'prefs' && S.setSec === 'updates' ? 'updates' : S.screen)); }
function go(id) {
  const sec = id === 'updates' ? 'updates' : null;
  if (sec) id = 'prefs';
  S.active = null; S.menu = false; S.folderMenu = false;
  if (id === 'capture' || id === 'switcher' || id === 'palette') {
    S.sheet = id === 'capture' ? 'capture' : 'switcher';
    if (id !== 'capture') S.swq = id === 'palette' ? '>' : '';
    S.swi = 0;
    S.focusNext = false;
  } else {
    if (id === 'prefs' && (S.screen !== 'prefs' || sec)) S.setSec = sec;
    S.sheet = null; S.screen = id; S.restoreAsk = false;
    if (id === 'links') S.panelTab = S.panelTab === 'outline' ? 'outline' : 'links';
  }
  try { history.replaceState(null, '', '#' + here()); } catch (e) { /* sandboxed */ }
  render();
  const input = $('[data-in="sw"], [data-in="cap"]');
  if (input && S.sheet) { input.focus(); const n = input.value.length; try { input.setSelectionRange(n, n); } catch (e) { /* textarea ok */ } }
}

function close() {
  if (S.sheet) S.sheet = null;
  else if (DOC_PANELS.includes(S.screen)) S.screen = 'editor';
  S.restoreAsk = false;
  go2();
}
function go2() { try { history.replaceState(null, '', '#' + here()); } catch (e) { /* ignore */ } render(); }

function updateResults() {
  $$('[data-slot="results"]').forEach((e) => { e.innerHTML = resultsHTML(); });
  $$('.fchip').forEach((b) => { const a = b.dataset.act, v = b.dataset.arg; b.setAttribute('aria-pressed', String(a === 'qfolder' ? S.qFolder === v : S.qTag === v)); });
}

function swRun(i) {
  const it = swItems()[i];
  S.sheet = null;
  if (!it) { go2(); toast('Would create "' + S.swq + '"'); return; }
  if (it.type === 'note') { S.screen = 'editor'; go2(); toast('Opens "' + it.title + '" (mockup shows one note)'); return; }
  const R = (scr) => () => { S.screen = scr; go2(); };
  const m = {
    new: () => { S.capDest = 'note'; S.sheet = 'capture'; go2(); }, fleeting: () => { S.capDest = 'fleeting'; S.sheet = 'capture'; go2(); }, 'capture-today': () => { S.capDest = 'today'; S.sheet = 'capture'; go2(); },
    listen: () => { S.listen = true; S.screen = 'editor'; go2(); }, literature: R('literature'), inbox: R('inbox'), today: R('daily'), graph: R('graph'), search: R('search'), trash: R('trash'), history: R('history'), prefs: R('prefs'), conflict: () => { S.sync = 'conflict'; S.screen = 'conflict'; go2(); },
    reading: () => { S.screen = S.screen === 'reading' ? 'editor' : 'reading'; go2(); },
    bookmark: () => { applyFmt('bookmark'); }, callout: () => { go2(); toast('Inserts a callout at the cursor (open a block first)'); }, vine: () => { go2(); toast('Adds the next [^n] and its note line (open a block first)'); },
    copylink: () => { go2(); toast('Link copied. Opens this note over Tailscale.'); }, move: () => { go2(); toast('Pick a folder (mockup)'); }, export: () => { go2(); toast('Markdown file exported (mockup)'); },
    widget: () => { S.doc.push('```widget tasks\nscope: Projects\n```'); S.screen = 'editor'; go2(); toast('Inserted a tasks widget at the end'); },
    vines: () => { S.opt.vines = !S.opt.vines; go2(); toast('Margin notes ' + (S.opt.vines ? 'on' : 'off')); }, sugg: () => { S.gSugg = true; S.screen = 'graph'; go2(); },
    contacts: () => { S.setSec = 'contacts'; S.screen = 'prefs'; go2(); }, ask: () => { go2(); toast('Not built yet. Planned with the AI slice.'); },
    sync: () => { go2(); toast('Sync started (mockup)'); },
  };
  S.recents = [it.id].concat(S.recents.filter((x) => x !== it.id)).slice(0, 6);
  (m[it.id] || (() => { go2(); toast(it.group && it.group.startsWith('AI') ? 'Not built yet. Planned with the AI slice (S11).' : 'Done (mockup)'); }))();
}

function sendCapture() {
  const t = S.capText.trim();
  if (!t) return;
  const at = '09:57', q = S.sync === 'offline';
  let msg;
  if (S.capDest === 'today') {
    S.daily.push({ t: at, text: t });
    msg = "Added to today's note";
  } else {
    const title = capTitleOf();
    const folder = S.capDest === 'fleeting' ? 'Inbox' : S.capFolder;
    S.extra.push([title, folder, S.capDest === 'fleeting' ? ['fleeting'] : [], [], t.slice(0, 110), 'now', t.split(/\s+/).length]);
    if (S.capDest === 'fleeting') {
      const sg = capSuggest();
      S.inbox.unshift({ title, age: 'now', person: (sg.people[0] || {}).title, best: sg.related[0] ? [sg.related[0].title, sg.related[0].close ? 0.78 : 0.52] : null, more: null, kind: sg.related[0] ? 'append' : 'new', suggestTitle: title, suggestFolder: 'Notes', why: sg.related[0] ? 'Sounds close to an existing note.' : 'Nothing close enough. Looks like a new idea.' });
    }
    if (S.capLog) S.daily.push({ t: at, text: 'Captured [[' + title + ']]' });
    msg = S.capDest === 'fleeting' ? 'Saved to the slip box' : 'Created "' + title + '" in ' + pathShow(folder) + (S.capLog ? ', and logged in today\'s journal' : '');
  }
  if (S.capBookmark) { S.bookmarks.unshift({ title: capTitleOf(), kind: 'note' }); S.capBookmark = false; }
  S.capText = ''; S.capTitle = ''; S.folderMenu = false;
  S.sheet = null;
  go2();
  toast(q ? 'Saved on this device, will send when online' : msg);
}

const ACT = {
  go: (a) => go(a),
  close: () => close(),
  open: (a) => {
    S.sheet = null;
    if (!NOTE_BY_TITLE[a]) { go('editor'); toast('Would create "' + a + '" and open it'); return; }
    S.screen = 'editor'; go2();
    toast(a === CUR ? 'Already open' : 'Opens "' + a + '" (mockup shows one note)');
  },
  toast: (a) => toast(a),
  task: (a) => { const i = +a; S.doc[i] = /^- \[x\]/.test(S.doc[i]) ? S.doc[i].replace('- [x]', '- [ ]') : S.doc[i].replace('- [ ]', '- [x]'); render(); },
  ltab: (a) => { S.listTab = a; render(); },
  fold: (a) => { S.openFolders[a] = !S.openFolders[a]; render(); },
  tagq: (a) => { S.qTag = a; S.query = ''; S.qFolder = null; go('search'); },
  newnote: () => { S.capDest = 'note'; S.capFolder = topOf(NOTE_BY_TITLE[CUR][1]); S.screen = 'editor'; S.sheet = 'capture'; go2(); const t = $('[data-in="cap"]'); if (t) t.focus(); },
  newin: (a) => { S.capDest = 'note'; S.capFolder = a; S.screen = 'editor'; S.sheet = 'capture'; go2(); },
  palette: () => { go('palette'); },
  pin: (a) => { S.pins = S.pins.includes(a) ? S.pins.filter((x) => x !== a) : S.pins.concat(a); S.palMenu = null; swRefresh(); toast(S.pins.includes(a) ? 'Pinned' : 'Unpinned'); },
  palclose: () => { S.palMenu = null; swRefresh(); },
  capnew: () => { S.capDest = S.opt.defDest; S.capFolder = S.opt.folderMode === 'current' ? NOTE_BY_TITLE[CUR][1] : 'Inbox'; S.folderMenu = false; go('capture'); },
  captoday: () => { S.capDest = 'today'; go('capture'); },
  capdest: (a) => { S.capDest = a; S.folderMenu = false; render(); const t = $('[data-in="cap"]'); if (t) t.focus(); },
  fmenu: () => { S.folderMenu = !S.folderMenu; render(); },
  capfolder: (a) => { S.capFolder = a; S.folderMenu = false; render(); },
  caplog: () => { S.capLog = !S.capLog; render(); },
  capins: (a) => {
    const [k, ...r] = a.split(':');
    if (k === 'p') { const [title, alias] = r; S.capText = S.capText.replace(new RegExp('(^|[^\\[\\w])' + alias + '(?![\\w\\]])'), '$1[[' + title + '|' + alias + ']]'); }
    else S.capText = S.capText.replace(/\s*$/, '') + ' [[' + r[0] + ']]';
    render(); const t = $('[data-in="cap"]'); if (t) t.focus();
  },
  fmt: (a) => applyFmt(a),
  menu: () => { S.menu = !S.menu; S.delDialog = false; render(); },
  deldlg: () => { S.menu = false; S.delDialog = true; S.delTitle = DOC_TITLE; render(); },
  delcancel: () => { S.delDialog = false; render(); },
  delconfirm: () => { S.delDialog = false; render(); toast('Deleted ' + (S.delTitle || DOC_TITLE) + ', Undo in the toast (mockup)'); },
  copylink: () => toast('Link copied. Opens this note over Tailscale.'),
  smart: (a) => { const [id, how] = a.split(':'); applySmart(id, how); },
  sugglink: (a) => { linkSuggested(a); render(); },
  vine: (a) => { S.vineOpen[a] = !S.vineOpen[a]; render(); },
  ibx: (a) => runInbox(a),
  hl: () => {
    if (S.screen === 'literature') {
      const s = S.lit.find((x) => x.id === S.litOpen); if (!s) return;
      const q = { q: s.text.split('. ')[0] + '.', note: '', col: 'amber', sent: S.opt.litTo === 'slip', fromListen: true };
      s.quotes.push(q);
      if (q.sent) S.inbox.push({ title: q.q.slice(0, 40), age: 'now', lit: s.src, kind: 'new', why: 'A highlight you made while listening.' });
      S.lastHl = { lit: s.id, q };
      render(); toast('Saved to Literature' + (q.sent ? ' and the slip box' : ''), 'undohl'); return;
    }
    const i = S.doc.findIndex((r) => kind(r) === 'p' && /\. /.test(r)); if (i < 0) return;
    const before = S.doc[i]; const sentence = before.replace(/==/g, '').split('. ')[0] + '.';
    if (before.includes('==' + sentence + '==')) { render(); toast('Already highlighted'); return; }
    if (!before.includes(sentence)) { render(); toast('Could not find a plain sentence to mark'); return; }
    S.doc[i] = before.replace(sentence, '==' + sentence + '==');
    S.lastHl = { doc: i, before };
    render(); toast('Highlighted in the note', 'undohl');
  },
  undohl: () => {
    const h = S.lastHl; if (!h) return;
    if (h.doc !== undefined) S.doc[h.doc] = h.before;
    else { const s = S.lit.find((x) => x.id === h.lit); s.quotes = s.quotes.filter((x) => x !== h.q); S.inbox = S.inbox.filter((x) => !(x.lit && x.title === h.q.q.slice(0, 40))); }
    S.lastHl = null; render(); toast('Undone');
  },
  listen: () => { S.listen = !S.listen; S.playing = S.listen; S.menu = false; render(); },
  playpause: () => { S.playing = !S.playing; render(); },
  litopen: (a) => { S.litOpen = a || null; render(); },
  litsend: (a) => { const [id, i] = a.split(':'); const q = S.lit.find((x) => x.id === id).quotes[+i]; q.sent = true; S.inbox.push({ title: q.q.slice(0, 40), age: 'now', lit: S.lit.find((x) => x.id === id).src, kind: 'new', why: 'A highlight you sent.' }); toast('Sent to the slip box'); render(); },
  setsec: (a) => { S.setSec = a; go2(); },
  setback: () => { S.setSec = null; go2(); },
  opt: (a) => { S.opt[a] = !S.opt[a]; if (a === 'capLog') S.capLog = S.opt.capLog; render(); },
  optm: (a) => { S.opt[a] = !S.opt[a]; S.menu = false; render(); },
  optv: (a) => { const [k, v] = a.split(':'); S.opt[k] = v; render(); },
  bmdel: (a) => { S.bookmarks.splice(+a, 1); render(); },
  gsugg0: () => {},
  ptab: (a) => { if (a === 'history') go('history'); else { S.panelTab = a; S.screen = 'links'; go2(); } },
  linkit: (a) => { S.linked[a] = true; render(); toast('Linked "' + a + '". One new version for that note.'); },
  scrollto: (a) => { $$(`.blk[data-i="${a}"]`).forEach((b) => b.scrollIntoView({ block: 'start' })); S.screen = 'editor'; go2(); $$(`.blk[data-i="${a}"]`).forEach((b) => b.scrollIntoView({ block: 'start' })); },
  vsel: (a) => { S.histSel = +a; S.restoreAsk = false; render(); },
  restoreask: () => { S.restoreAsk = true; render(); },
  restorecancel: () => { S.restoreAsk = false; render(); },
  restore: () => { const v = S.versions.find((x) => x.id === S.histSel); const id = S.versions[0].id + 1; S.versions.unshift({ id, when: 'Just now', dev: 'This device', kind: 'restore', sum: 'Restored from ' + v.when, diff: [['+', '(whole note replaced by the ' + v.when + ' version)']] }); S.histSel = id; S.restoreAsk = false; render(); toast('Restored as a new version'); },
  qfolder: (a) => { S.qFolder = S.qFolder === a ? null : a; updateResults(); },
  qtag: (a) => { S.qTag = S.qTag === a ? null : a; updateResults(); },
  qclear: () => { S.query = ''; S.qFolder = null; S.qTag = null; $$('[data-in="q"]').forEach((i) => { i.value = ''; }); updateResults(); },
  swrun: (a) => { if (S.suppress) { S.suppress = false; return; } swRun(+a); },
  capsend: () => sendCapture(),
  gsel: (a) => { S.gSel = a || null; render(); },
  gfold: (a) => { S.gHidden[a] = !S.gHidden[a]; render(); },
  gscope: (a) => { S.gScope = a; render(); },
  gsugg: () => { S.gSugg = !S.gSugg; render(); },
  gorph: () => { S.gOrph = !S.gOrph; render(); },
  glabels: () => { S.gLabels = !S.gLabels; render(); },
  glist: () => { S.gList = !S.gList; render(); },
  gzoom: (a) => { S.gZoom = a === '0' ? 1 : Math.max(0.6, Math.min(2.4, S.gZoom + (a === '1' ? 0.3 : -0.3))); render(); },
  cfpick: (a) => { S.cfPick = a; if (a !== 'merge') S.cfH1 = null; render(); },
  cfh1: (a) => { S.cfH1 = a; render(); },
  cftab: (a) => { S.cfTab = a; render(); },
  cfsave: () => { S.cfDone = true; S.sync = 'synced'; render(); toast('Saved. Both earlier versions stay in history.'); },
  cfreset: () => { S.cfDone = false; S.cfPick = null; S.cfH1 = null; S.sync = 'conflict'; render(); },
  untrash: (a) => { const [t] = S.trash.splice(+a, 1); render(); toast('Restored "' + t.title + '"'); },
  adv: () => { S.firstPct = S.firstPct >= 100 ? 12 : Math.min(100, S.firstPct + 21); render(); },
  kb: () => { S.kb = !S.kb; render(); },
  retry: () => { S.sync = 'syncing'; render(); toast('Trying again. The cursor never waits for the network.'); },
  goset: (a) => { go('prefs'); S.setSec = a; render(); },
  upd: (a) => { S.upd = a; render(); },
  firstretry: () => { S.demo = 'none'; S.firstPct = Math.min(100, S.firstPct + 21); render(); toast('Picked up where it stopped'); },
  rimg: () => { S.rimg = !S.rimg; render(); toast(S.rimg ? 'Loaded one image from example.test' : 'Blocked again'); },
  padd: () => { S.pa = { key: '', val: '', err: '' }; S.pe = null; S.focusProp = true; render(); },
  pcancel: () => { S.pe = null; S.pa = null; render(); },
  pedit: (a) => {
    const i = +a, f = fmLine(S.doc[0].split('\n')[i]);
    if (!f) return;
    const val = f.list ? f.items.join(', ') : f.raw;
    S.pe = { i, key: f.key, list: f.list, val, orig: val }; S.pa = null; S.focusProp = true; render();
  },
  psave: () => {
    const e = S.pe; if (!e) return;
    const val = e.list ? e.val.split(',').map((x) => x.trim()).filter(Boolean).join(', ') : e.val.trim();
    if (val !== e.orig) {
      const ls = S.doc[0].split('\n');
      ls[e.i] = `${e.key}: ${e.list ? '[' + val + ']' : val}`;
      S.doc[0] = ls.join('\n');
      S.pnote = 'Saved ' + e.key + '. This rewrite is a version you can restore.';
    }
    S.pe = null; render();
  },
  pdel: (a) => {
    const ls = S.doc[0].split('\n'), i = +a, f = fmLine(ls[i]);
    if (!f) return;
    S.pundo = S.doc[0]; ls.splice(i, 1); S.doc[0] = ls.join('\n'); S.pe = null; S.pa = null;
    S.pnote = 'Removed ' + f.key + '. This rewrite is a version you can restore.';
    render(); toast('Removed "' + f.key + '"', 'pundo');
  },
  pundo: () => { if (!S.pundo) return; S.doc[0] = S.pundo; S.pundo = null; S.pnote = ''; render(); toast('Undone'); },
  paddsave: () => {
    const a = S.pa; if (!a) return;
    const key = a.key.trim(), ls = S.doc[0].split('\n');
    if (!/^[\w-]+$/.test(key)) a.err = 'Use letters, numbers, - or _ for the name.';
    else if (ls.some((l) => l.startsWith(key + ':'))) a.err = '"' + key + '" is already there. Edit it instead.';
    if (a.err) { S.focusProp = true; render(); return; }
    ls.splice(ls.length - 1, 0, `${key}: ${a.val.trim()}`);
    S.doc[0] = ls.join('\n'); S.pa = null; S.pnote = 'Added ' + key + '. This rewrite is a version you can restore.'; render();
  },
};

/* "Show state": jump to a named state (each id is an S4 Playwright state). */
function showState(id) {
  const d = DEMOS.find((x) => x[0] === id) || DEMOS[0];
  if (S.query === 'zzq') S.query = 'slow';
  S.demo = d[0]; S.persist = d[0] !== 'storage-not-kept';
  S.sheet = null; S.menu = false; S.active = null; S.focusNext = false;
  if (d[0] === 'none') { go2(); return; }
  if (d[0] === 'no-results') { S.query = 'zzq'; S.qFolder = null; S.qTag = null; }
  if (d[0] === 'empty-folder') { S.listTab = 'folders'; S.openFolders['Notes/Reading queue'] = true; }
  if (d[0] === 'first-sync-interrupted') S.firstPct = 57;
  if (d[0] === 'update-failed') S.upd = 'failed';
  if (d[0] === 'storage-not-kept') { S.screen = 'prefs'; S.setSec = 'device'; go2(); return; }
  if (d[0] === 'link-picker') { S.screen = 'editor'; S.sheet = 'linkpick'; go2(); return; }
  go(d[2]);
}

/* ---- block editing */
function focusRaw() {
  const el = $(`.fw[data-dev="${S.activeDev}"] .raw`);
  if (!el) return;
  el.focus();
  const r = document.createRange(); r.selectNodeContents(el); r.collapse(false);
  const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
}
function activate(i, dev) { S.active = i; S.activeDev = dev; S.focusNext = true; render(); }
function deactivate(el) {
  const i = +el.dataset.i;
  if (S.active !== i) return;
  S.active = null;
  $$(`.blk[data-i="${i}"]`).forEach((b) => { b.classList.remove('active'); b.innerHTML = renderBlock(S.doc[i], i); });
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const fn = ACT[el.dataset.act];
  if (fn) fn(el.dataset.arg, el, e);
});

document.addEventListener('mousedown', (e) => {
  if (e.target.closest('[data-act="fmt"]')) { e.preventDefault(); return; }
  const b = e.target.closest('.blk');
  if (!b || e.target.closest('[data-act], input') || S.screen === 'reading' || S.sheet) return;
  const dev = b.closest('.app').classList.contains('phn') ? 'phone' : 'desktop';
  const i = +b.dataset.i;
  if (S.active === i && S.activeDev === dev) return;
  e.preventDefault();
  activate(i, dev);
});

let holdT = null;
function startHold(e) {
  S.suppress = false;
  const row = e.target.closest && e.target.closest('.palrow[data-cmd]');
  const plus = e.target.closest && e.target.closest('[data-act="capnew"]');
  if (!row && !plus) return;
  clearTimeout(holdT);
  holdT = setTimeout(() => {
    S.suppress = true;
    if (row) { S.palMenu = row.dataset.cmd; swRefresh(); } else { go('palette'); }
  }, 450);
}
document.addEventListener('pointerdown', startHold);
['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => document.addEventListener(ev, () => clearTimeout(holdT), true));
document.addEventListener('contextmenu', (e) => {
  const row = e.target.closest('.palrow[data-cmd]'), plus = e.target.closest('[data-act="capnew"]');
  if (!row && !plus) return;
  e.preventDefault(); S.suppress = true;
  if (row) { S.palMenu = row.dataset.cmd; swRefresh(); } else go('palette');
});

document.addEventListener('focusout', (e) => { if (e.target.classList && e.target.classList.contains('raw')) deactivate(e.target); });

document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.classList.contains('raw')) { S.doc[+t.dataset.i] = t.innerText.replace(/\n$/, ''); return; }
  const k = t.dataset.in;
  if (k === 'q') { S.query = t.value; $$('[data-in="q"]').forEach((i) => { if (i !== t) i.value = S.query; }); updateResults(); }
  if (k === 'sw') { S.palMenu = null; S.swq = t.value; S.swi = 0; $$('[data-slot="sw"]').forEach((e2) => { e2.innerHTML = swHTML(); }); $$('[data-in="sw"]').forEach((i) => { if (i !== t) i.value = S.swq; }); }
  if (k === 'captitle') { S.capTitle = t.value; }
  if (['pv', 'pak', 'pav'].includes(k)) {
    if (k === 'pv' && S.pe) S.pe.val = t.value;
    if (k === 'pak' && S.pa) { S.pa.key = t.value; S.pa.err = ''; }
    if (k === 'pav' && S.pa) S.pa.val = t.value;
    $$(`[data-in="${k}"]`).forEach((i) => { if (i !== t) i.value = t.value; });
  }
  if (k === 'cap') { S.capText = t.value; updateCapSuggest(); $$('[data-in="cap"]').forEach((i) => { if (i !== t) i.value = S.capText; }); $$('[data-in="capbtn"]').forEach((b) => { b.disabled = !S.capText.trim(); }); }
});

document.addEventListener('keydown', (e) => {
  const t = e.target;
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'p') { e.preventDefault(); go(S.sheet === 'switcher' ? S.screen : 'palette'); return; }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); go(S.sheet === 'switcher' ? S.screen : 'switcher'); return; }
  if (t.dataset && ['pv', 'pak', 'pav'].includes(t.dataset.in)) {
    if (e.key === 'Enter') { e.preventDefault(); (S.pe ? ACT.psave : ACT.paddsave)(); return; }
    if (e.key === 'Escape') { e.preventDefault(); ACT.pcancel(); return; }
  }
  if (e.key === 'Escape') {
    if (S.menu) { S.menu = false; render(); return; }
    if (S.folderMenu) { S.folderMenu = false; render(); return; }
    if (t.classList && t.classList.contains('raw')) { t.blur(); return; }
    if (S.sheet || DOC_PANELS.includes(S.screen)) { close(); return; }
  }
  if (S.sheet === 'switcher' && ['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) {
    e.preventDefault();
    const n = swItems().length;
    if (e.key === 'Enter') swRun(S.swi);
    else { S.swi = (S.swi + (e.key === 'ArrowDown' ? 1 : n - 1)) % Math.max(n, 1); $$('[data-slot="sw"]').forEach((e2) => { e2.innerHTML = swHTML(); }); }
    return;
  }
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && ['b', 'i'].includes(e.key.toLowerCase()) && ((t.classList && t.classList.contains('raw')) || (t.dataset && t.dataset.in === 'cap'))) { e.preventDefault(); applyFmt(e.key.toLowerCase() === 'b' ? 'bold' : 'italic'); return; }
  if (S.sheet === 'capture' && (e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); sendCapture(); return; }
  if (t.classList && t.classList.contains('raw')) {
    const i = +t.dataset.i, k = kind(S.doc[i]);
    if (e.key === 'Enter' && !e.shiftKey && ['h', 'p', 'task', 'li'].includes(k)) {
      e.preventDefault();
      const next = k === 'task' ? '- [ ] ' : k === 'li' ? '- ' : '';
      S.doc[i] = t.innerText.replace(/\n$/, '');
      S.doc.splice(i + 1, 0, next);
      S.active = i + 1; S.focusNext = true; render();
    } else if (e.key === 'Backspace' && !t.innerText.replace(/\n$/, '') && S.doc.length > 1) {
      e.preventDefault();
      S.doc.splice(i, 1); S.active = Math.max(0, i - 1); S.focusNext = true; render();
    }
  }
});

/* graph hover highlight, done in the DOM so it never rebuilds the frame */
function ghover(el, on) {
  const svg = el.closest('svg.g');
  if (!svg) return;
  const id = +el.dataset.i;
  const nodes = $$('.node', svg), edges = $$('.edge', svg), lbls = $$('.lbl', svg);
  if (!on) {
    [...nodes, ...edges, ...lbls].forEach((n) => n.classList.remove('dim', 'hot'));
    lbls.forEach((l) => { const keep = S.gLabels && (GRAPH.deg[+l.dataset.i] >= 4 || S.gScope === 'local' || GRAPH.N[+l.dataset.i].id === S.gSel); l.style.display = keep ? '' : 'none'; });
    return;
  }
  const nb = new Set([id]);
  edges.forEach((e) => { const s = +e.dataset.s, t = +e.dataset.t; if (s === id || t === id) { nb.add(s); nb.add(t); e.classList.add('hot'); } else e.classList.add('dim'); });
  nodes.forEach((n) => { if (!nb.has(+n.dataset.i)) n.classList.add('dim'); });
  lbls.forEach((l) => { if (nb.has(+l.dataset.i)) l.style.display = ''; else { l.classList.add('dim'); l.style.display = 'none'; } });
}
document.addEventListener('mouseover', (e) => { const n = e.target.closest && e.target.closest('.node'); if (n) ghover(n, true); });
document.addEventListener('mouseout', (e) => { const n = e.target.closest && e.target.closest('.node'); if (n) ghover(n, false); });

/* ------------------------------------------------------------ viewer controls */
document.addEventListener('click', (e) => {
  const d = e.target.closest('[data-dev-btn]');
  if (d) { S.device = d.dataset.devBtn; if (S.device === 'phone' && S.screen === 'editor' && !S.touched) { /* stays on the note */ } render(); }
  if (e.target.closest('#flagbtn')) { S.flags = !S.flags; chrome(); }
  if (e.target.closest('#kbbtn')) { S.kb = !S.kb; render(); }
  if (e.target.closest('#twbtn')) { const t = $('#tweaks'); t.hidden = !t.hidden; $('#twbtn').setAttribute('aria-pressed', String(!t.hidden)); }
  if (e.target.closest('#twclose')) { $('#tweaks').hidden = true; $('#twbtn').setAttribute('aria-pressed', 'false'); }
  const sw = e.target.closest('.swatch');
  if (sw) { S.tweaks.accent = sw.dataset.arg; applyTweaks(); }
  const pr = e.target.closest('[data-prose]');
  if (pr) { S.tweaks.prose = pr.dataset.prose; applyTweaks(); }
  if (e.target.closest('#twreset')) { S.tweaks = { accent: '#d9a066', prose: 'serif', col: 680, fs: 17, lh: 1.7 }; applyTweaks(); }
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'syncsel') { S.sync = e.target.value; render(); }
  if (e.target.id === 'demosel') showState(e.target.value);
});
document.addEventListener('input', (e) => {
  const id = e.target.id;
  if (id === 'tw-col') S.tweaks.col = +e.target.value;
  else if (id === 'tw-fs') S.tweaks.fs = +e.target.value;
  else if (id === 'tw-lh') S.tweaks.lh = +e.target.value;
  else return;
  applyTweaks();
});
window.addEventListener('resize', fit);
window.addEventListener('hashchange', () => {
  const h = location.hash.slice(1);
  if (SCREENS.some((x) => x.id === h) && h !== here()) go(h);
});

(function boot() {
  const h = location.hash.slice(1);
  const known = SCREENS.map((s) => s.id);
  if (known.includes(h)) { if (h === 'capture') S.sheet = h; else if (h === 'switcher' || h === 'palette') { S.sheet = 'switcher'; S.swq = h === 'palette' ? '>' : ''; } else if (h === 'updates') { S.screen = 'prefs'; S.setSec = 'updates'; } else S.screen = h; }
  $('#demosel').innerHTML = DEMOS.map(([id, l]) => `<option value="${id}">${l}</option>`).join('');
  if (window.innerWidth < 820) S.device = 'phone';
  if (S.device === 'phone' && !h) S.sheet = 'capture';
  applyTweaks();
  render();
})();
