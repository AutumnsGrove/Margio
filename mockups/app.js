/* Margio mockups: view layer. Plain script, no dependencies. Everything here is synthetic. */
'use strict';

/* ------------------------------------------------------------ helpers */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const ICONS = {
  notes: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
  daily: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>',
  graph: '<circle cx="6" cy="7" r="2.2"/><circle cx="18" cy="6" r="2.2"/><circle cx="12" cy="18" r="2.2"/><path d="M8 8l8-1.5M7.2 9l3.8 7M16.8 8l-3.8 8"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  prefs: '<path d="M5 7h9M18 7h1M5 17h1M10 17h9"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
  history: '<path d="M4 12a8 8 0 1 0 2.5-5.8"/><path d="M4 4v4h4M12 8v4l3 2"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  outline: '<path d="M5 6h14M8 12h11M11 18h8"/>',
  chevL: '<path d="M15 5l-7 7 7 7"/>',
  chevR: '<path d="M9 5l7 7-7 7"/>',
  chevD: '<path d="M5 9l7 7 7-7"/>',
  dots: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  sync: '<path d="M20 11a8 8 0 0 0-14-4M4 4v4h4M4 13a8 8 0 0 0 14 4M20 20v-4h-4"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  trash: '<path d="M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  tag: '<path d="M4 4h8l8 8-8 8-8-8z"/><circle cx="8.5" cy="8.5" r="1"/>',
  command: '<path d="M9 9h6v6H9zM9 9V7a2 2 0 1 0-2 2h2M15 9h2a2 2 0 1 0-2-2v2M9 15H7a2 2 0 1 0 2 2v-2M15 15v2a2 2 0 1 0 2-2h-2"/>',
  book: '<path d="M4 5h6a2 2 0 0 1 2 2v12a2 2 0 0 0-2-2H4zM20 5h-6a2 2 0 0 0-2 2v12a2 2 0 0 1 2-2h6z"/>',
  pen: '<path d="M5 19l1-4L16 5l3 3L9 18z"/>',
  send: '<path d="M12 19V6M6 12l6-6 6 6"/>',
  image: '<rect x="4" y="5" width="16" height="14" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="M5 18l5-5 4 4 2-2 3 3"/>',
  task: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 12l3 3 5-6"/>',
  undo: '<path d="M9 7L4 12l5 5"/><path d="M4 12h10a5 5 0 0 1 0 8h-3"/>',
  download: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
  phone: '<rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 18h2"/>',
  laptop: '<rect x="5" y="5" width="14" height="10" rx="1.5"/><path d="M3 19h18"/>',
  alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17v.5"/>',
  cloudoff: '<path d="M3 3l18 18"/><path d="M7.5 7.8A5 5 0 0 0 7 18h10.5M10 6.2A5 5 0 0 1 17 9a4 4 0 0 1 3.4 5.3"/>',
  doc: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>',
  zoomin: '<path d="M12 5v14M5 12h14"/>',
  zoomout: '<path d="M5 12h14"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
  restore: '<path d="M4 12a8 8 0 1 1 2.5 5.8"/><path d="M4 20v-4h4"/>',
};
const ic = (n, c = '') => `<svg class="i ${c}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[n] || ''}</svg>`;

const abtn = (act, arg, inner, cls = '', label = '', extra = '') =>
  `<button class="${cls}" data-act="${act}" data-arg="${esc(arg ?? '')}"${label ? ` aria-label="${esc(label)}"` : ''} ${extra}>${inner}</button>`;

const NOTE_BY_TITLE = Object.fromEntries(NOTES.map((n) => [n[0], n]));
const FOLDERS = ['Projects', 'Notes', 'Ideas', 'Journal/2026', 'Archive'];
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
  openFolders: { Projects: true },
  panelTab: 'links',
  query: 'slow',
  qFolder: null,
  qTag: null,
  swq: '',
  swi: 0,
  capText: '',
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
};
try { Object.assign(S.tweaks, JSON.parse(localStorage.getItem('margio-tweaks') || '{}')); } catch (e) { /* storage may be blocked */ }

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
  if (/^```mermaid/.test(raw)) return 'mermaid';
  if (/^```/.test(raw)) return 'code';
  if (/^\$\$/.test(raw)) return 'math';
  if (/^\|/.test(raw)) return 'table';
  if (/^!\[\[.*\.(png|jpe?g|webp|gif)\]\]$/i.test(raw)) return 'image';
  if (/^!\[\[/.test(raw)) return 'embed';
  if (/^---$/.test(raw)) return 'hr';
  return 'p';
}

function fmHTML(raw) {
  const rows = raw.split('\n').slice(1, -1).map((l) => {
    const m = /^([\w-]+):\s*(.*)$/.exec(l);
    if (!m) return '';
    const list = /^\[(.*)\]$/.exec(m[2]);
    const vals = list ? list[1].split(',').map((x) => x.trim()).filter(Boolean) : [m[2]];
    const html = list
      ? vals.map((v) => `<span class="tg">${m[1] === 'tags' ? '#' : ''}${esc(v)}</span>`).join('')
      : `<span>${esc(vals[0])}</span>`;
    return `<div class="row"><span class="k">${esc(m[1])}</span><span class="vals">${html}</span></div>`;
  }).join('');
  return `<div class="props"><div class="head">${ic('doc', 'sm')} Properties</div>${rows}</div>`;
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
      return `<div class="callout ${type}"><div class="ct">${ic(type === 'warning' ? 'alert' : 'doc', 'sm')} ${esc(m[2] || type)}</div><div>${inline(body)}</div></div>`;
    }
    case 'mermaid': return mermaidSVG(raw);
    case 'code': {
      const ls = raw.split('\n');
      const lang = ls[0].replace('```', '') || 'text';
      return `<div class="codeblk"><div class="lang">${esc(lang)}</div><pre>${hl(ls.slice(1, ls[ls.length - 1] === '```' ? -1 : undefined).join('\n'))}</pre></div>`;
    }
    case 'math': return mathHTML(raw);
    case 'table': return tableHTML(raw);
    case 'image': { const f = /!\[\[(.*)\]\]/.exec(raw)[1]; return `<figure class="imgfig">${trailSVG()}<figcaption>${esc(f)}</figcaption></figure>`; }
    case 'embed': {
      const t = /!\[\[([^\]|]*)/.exec(raw)[1];
      const n = NOTE_BY_TITLE[t];
      return `<div class="embed"><div class="et">${ic('doc', 'sm')} ${esc(t)}</div><p>${n ? esc(n[4]) : 'This note does not exist yet.'}</p></div>`;
    }
    case 'hr': return '<hr>';
    default: return raw.trim() ? `<p>${inline(raw)}</p>` : '<p>&nbsp;</p>';
  }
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
  const m = {
    synced: ['Synced', ''],
    syncing: ['Syncing', 'syncing'],
    offline: [p ? 'Offline, 3' : 'Offline, 3 waiting', 'offline'],
    conflict: [p ? '1 conflict' : '1 conflict to resolve', 'conflict'],
  }[S.sync];
  return `<button class="chip ${m[1]}" data-act="go" data-arg="${S.sync === 'conflict' ? 'conflict' : 'prefs'}" aria-label="Sync status: ${m[0]}"><i></i>${m[0]}</button>`;
}

function syncDot() { return { synced: '', syncing: 'sync', offline: 'off', conflict: 'conf' }[S.sync]; }

const baseOf = () => (['editor', 'reading', 'notes', 'links', 'history'].includes(S.screen) ? 'editor' : S.screen);

function rail() {
  const cur = (ids) => (ids.includes(S.screen) && !S.sheet ? 'true' : 'false');
  return `<nav class="rail" aria-label="Main">
    ${abtn('go', 'editor', 'M', 'logo', 'Margio, back to the note', 'style="width:44px;height:36px"')}
    <button class="rbtn" data-act="go" data-arg="notes" aria-label="Notes" aria-current="${cur(['notes'])}">${ic('notes')}</button>
    <button class="rbtn" data-act="go" data-arg="search" aria-label="Search" aria-current="${cur(['search'])}">${ic('search')}</button>
    <button class="rbtn" data-act="go" data-arg="daily" aria-label="Daily note" aria-current="${cur(['daily'])}">${ic('daily')}</button>
    <button class="rbtn" data-act="go" data-arg="graph" aria-label="Graph" aria-current="${cur(['graph'])}">${ic('graph')}</button>
    <button class="rbtn cap" data-act="go" data-arg="capture" aria-label="Quick capture">${ic('plus')}</button>
    <span class="spacer"></span>
    <button class="rbtn" data-act="go" data-arg="prefs" aria-label="Sync and settings" aria-current="${cur(['prefs', 'trash', 'firstsync', 'conflict'])}">${ic('sync')}<span class="dot ${syncDot()}"></span></button>
  </nav>`;
}

function tabbar() {
  const t = (id, icon, label, ids) => `<button class="tb" data-act="go" data-arg="${id}" aria-current="${ids.includes(S.screen) && !S.sheet}">${ic(icon)}<span>${label}</span></button>`;
  return `<nav class="tabbar" aria-label="Main">
    ${t('notes', 'notes', 'Notes', ['notes'])}
    ${t('search', 'search', 'Search', ['search'])}
    <button class="tb cap" data-act="go" data-arg="capture" aria-label="Quick capture"><span class="circ">${ic('plus')}</span></button>
    ${t('daily', 'daily', 'Today', ['daily'])}
    ${t('graph', 'graph', 'Graph', ['graph'])}
  </nav>`;
}

function strip(p) {
  const n = NOTE_BY_TITLE[CUR];
  return `<div class="strip">
    <button data-act="go" data-arg="links" aria-label="Open links panel">${ic('link', 'sm')} Linked from <b>${incoming(CUR).length}</b></button>
    ${p ? '' : `<button data-act="go" data-arg="links">${ic('search', 'sm')} <b>2</b> unlinked</button><button data-act="go" data-arg="links">${ic('chevR', 'sm')} <b>${n[3].length + 1}</b> links out</button>`}
    <span class="grow"></span>
    <span>${n[6].toLocaleString('en-US')} words</span>
  </div>`;
}

/* ------------------------------------------------------------ document view */
function docView(p, dev) {
  const reading = S.screen === 'reading';
  const blocks = S.doc.map((raw, i) => `<div class="blk${S.active === i && S.activeDev === dev && !reading ? ' active' : ''}${reading ? ' ro' : ''}" data-i="${i}">${blockInner(i, dev)}</div>`).join('');
  const modes = `<div class="modes" role="group" aria-label="Mode">
    <button data-act="go" data-arg="editor" aria-pressed="${!reading}">${ic('pen', 'sm')}${p ? '' : ' Live'}</button>
    <button data-act="go" data-arg="reading" aria-pressed="${reading}">${ic('book', 'sm')}${p ? '' : ' Reading'}</button></div>`;
  const top = p
    ? `${abtn('go', 'notes', ic('chevL'), 'ibtn', 'Notes')}<div class="crumb" style="flex:1"><b>${CUR}</b></div>${modes}${abtn('go', 'links', ic('link'), 'ibtn', 'Links and history')}${chip(true)}`
    : `<div class="crumb"><b>Projects</b> / ${CUR}</div><span class="grow"></span>${modes}${abtn('go', 'history', ic('history'), 'ibtn', 'History')}${abtn('go', 'links', ic('link'), 'ibtn', 'Links and outline')}${chip(false)}`;
  return { top, body: `<article class="doc${reading ? ' reading' : ''}">${blocks}</article>`, foot: strip(p) };
}

/* ------------------------------------------------------------ overlays */
function ovNotes(p) {
  const tabs = ['notes', 'folders', 'tags'];
  const tabsH = `<div class="ptabs" role="tablist">${tabs.map((t) => abtn('ltab', t, t[0].toUpperCase() + t.slice(1), 'ptab', '', `role="tab" aria-current="${S.listTab === t}"`)).join('')}</div>`;
  let list = '';
  if (S.listTab === 'notes') {
    list = `<div class="sect"><span>Recent</span><span>Sorted by edit time</span></div>` +
      NOTES.slice().sort((a, b) => ageMin(a[5]) - ageMin(b[5])).map((n) =>
        `<button class="nrow ${n[0] === CUR ? 'cur' : ''}" data-act="open" data-arg="${esc(n[0])}"><span class="t">${esc(n[0])}</span><span class="m">${n[5]}</span><span class="p">${esc(n[1])}</span></button>`).join('');
  } else if (S.listTab === 'folders') {
    list = FOLDERS.map((f) => {
      const items = NOTES.filter((n) => n[1] === f);
      const open = S.openFolders[f];
      return abtn('fold', f, `${ic(open ? 'chevD' : 'chevR', 'sm')}${ic('folder', 'sm')}<span>${esc(f)}</span><span class="n">${items.length}</span>`, 'treef') +
        (open ? items.map((n) => `<button class="treef child nrow ${n[0] === CUR ? 'cur' : ''}" data-act="open" data-arg="${esc(n[0])}">${esc(n[0])}</button>`).join('') : '');
    }).join('') + `<p class="note" style="padding:10px">Folders are real directories. Empty folders do not sync.</p>`;
  } else {
    const counts = {};
    NOTES.forEach((n) => n[2].forEach((t) => { counts[t] = (counts[t] || 0) + 1; }));
    list = `<div class="tagrow">${Object.entries(counts).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([t, c]) => abtn('tagq', t, `#${esc(t)} <span>${c}</span>`, 'tagpill')).join('')}</div>
      <p class="note" style="padding:4px 10px 10px">Nested tags such as writing/essays are kept whole. Tap one to search it.</p>`;
  }
  const head = `<div class="ph"><h2>Notes</h2>${abtn('newnote', '', ic('plus', 'sm') + ' New note', 'btn sm', 'New note')}${abtn('close', '', ic('x'), 'ibtn', 'Close')}</div>`;
  const foot = `<div class="pfoot">${abtn('go', 'trash', ic('trash', 'sm') + ` Trash (${S.trash.length})`, 'btn sm')}<span style="flex:1"></span><span>${NOTES.length} notes</span></div>`;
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

function ovCapture(p) {
  const queued = S.sync === 'offline';
  const recent = S.daily.slice(-2).map((e) => `<div><time>${e.t}</time><span>${inline(e.text)}</span></div>`).join('');
  return '<div class="scrim" data-act="close"' + (p ? '' : ' style="left:60px"') + '></div>' + `<section class="modal cap" aria-label="Quick capture">
    ${p ? '<div class="grab"></div>' : ''}
    <div class="ph"><h2>Add to today</h2>${abtn('close', '', ic('x'), 'ibtn', 'Close')}</div>
    <div class="capbody">
      <textarea data-in="cap" aria-label="What do you want to capture?" placeholder="Type a thought. It goes to the end of today's note.">${esc(S.capText)}</textarea>
      <div class="capmeta">${ic('daily', 'sm')}<span>Appends to ${TODAY_PATH}</span><span class="grow"></span>${queued ? `<span class="tag">${ic('cloudoff', 'sm')} Offline, will queue</span>` : ''}</div>
      <div class="row2"><span class="recent" style="flex:1"><span class="sect" style="padding:0">Earlier today</span>${recent}</span>${abtn('capsend', '', ic('send', 'sm') + ' Send', 'btn pri', '', `data-in="capbtn" ${S.capText.trim() ? '' : 'disabled'}`)}</div>
      <p class="note">${p ? '' : 'Cmd+Enter sends. '}Stamped with this device's clock. ${flag('G9', 'Which day counts after midnight?')}</p>
    </div></section>`;
}

function swItems() {
  const q = S.swq.trim().toLowerCase();
  const cmds = [
    { type: 'cmd', id: 'new', title: 'New note', hint: 'N' },
    { type: 'cmd', id: 'today', title: "Open today's note", hint: 'D' },
    { type: 'cmd', id: 'reading', title: 'Toggle Reading mode', hint: 'E' },
    { type: 'cmd', id: 'graph', title: 'Open the graph', hint: 'G' },
    { type: 'cmd', id: 'capture', title: 'Capture to today', hint: 'C' },
    { type: 'cmd', id: 'sync', title: 'Sync now', hint: '' },
  ];
  const sub = (s) => { let i = 0; for (const c of s.toLowerCase()) if (c === q[i]) i++; return i === q.length; };
  const notes = NOTES.slice().sort((a, b) => ageMin(a[5]) - ageMin(b[5])).filter((n) => !q || n[0].toLowerCase().includes(q) || sub(n[0])).map((n) => ({ type: 'note', title: n[0], path: n[1], hint: n[5] }));
  return (q ? notes.slice(0, 7).concat(cmds.filter((c) => c.title.toLowerCase().includes(q))) : notes.slice(0, 5).concat(cmds));
}
function swHTML() {
  const items = swItems();
  S.swi = Math.min(S.swi, Math.max(items.length - 1, 0));
  return items.map((it, i) => `<button class="palrow" role="option" aria-selected="${i === S.swi}" data-act="swrun" data-arg="${i}">${ic(it.type === 'note' ? 'doc' : 'command', 'sm')}<span>${esc(it.title)}</span>${it.path ? `<span class="pp">${esc(it.path)}</span>` : ''}<span class="hint">${esc(it.hint || '')}</span></button>`).join('') || '<p class="note" style="padding:14px">No match. Press Enter to create a note with this name.</p>';
}
function ovSwitcher(p) {
  return `<div class="scrim" data-act="close"></div><section class="modal pal" aria-label="Quick switcher">
    <div class="palin">${ic('command')}<input data-in="sw" aria-label="Jump to a note or run a command" placeholder="Jump to a note or run a command" value="${esc(S.swq)}" autocomplete="off">${p ? abtn('close', '', 'Cancel', 'btn sm') : '<kbd>Esc</kbd>'}</div>
    <div class="palres" data-slot="sw" role="listbox">${swHTML()}</div></section>`;
}

/* ------------------------------------------------------------ pages */
function pageTop(title, p, extra = '') {
  return `<div class="ttl">${esc(title)}</div><span class="grow"></span>${extra}${chip(p)}`;
}

function searchResults() {
  const toks = S.query.toLowerCase().split(/\s+/).filter(Boolean);
  return NOTES.filter((n) => {
    const hay = (n[0] + ' ' + n[4] + ' ' + n[2].join(' ') + ' ' + n[1]).toLowerCase();
    return toks.every((t) => hay.includes(t)) && (!S.qFolder || n[1] === S.qFolder) && (!S.qTag || n[2].includes(S.qTag));
  }).sort((a, b) => (b[0].toLowerCase().includes(toks[0] || '') - a[0].toLowerCase().includes(toks[0] || '')) || ageMin(a[5]) - ageMin(b[5]));
}
function markq(text) {
  let h = esc(text);
  S.query.split(/\s+/).filter(Boolean).forEach((t) => { h = h.replace(new RegExp('(' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'ig'), '<mark>$1</mark>'); });
  return h;
}
function resultsHTML() {
  const r = searchResults();
  if (!S.query.trim() && !S.qFolder && !S.qTag) return '<p class="note">Type to search every note on this device.</p>';
  if (!r.length) return `<p class="note">Nothing matches "${esc(S.query)}". Try fewer words or clear the filters.</p>`;
  return `<p class="note" style="padding:2px 10px">${r.length} ${r.length === 1 ? 'result' : 'results'}</p>` + r.map((n) =>
    `<button class="nrow" data-act="open" data-arg="${esc(n[0])}"><span class="t">${markq(n[0])}</span><span class="m">${n[5]}</span><span class="p">${esc(n[1])}${n[2].length ? ' · ' + n[2].map((t) => '#' + esc(t)).join(' ') : ''}</span><span class="sn">${markq(n[4])}</span></button>`).join('');
}
function searchView(p) {
  const tags = ['tools', 'reading', 'kitchen', 'writing/essays'];
  const fch = FOLDERS.map((f) => abtn('qfolder', f, esc(f), 'fchip', '', `aria-pressed="${S.qFolder === f}"`)).join('');
  const tch = tags.map((t) => abtn('qtag', t, '#' + esc(t), 'fchip', '', `aria-pressed="${S.qTag === t}"`)).join('');
  return {
    top: pageTop('Search', p),
    body: `<div class="page"><div class="searchbar">${ic('search')}<input data-in="q" aria-label="Search notes" placeholder="Search notes" value="${esc(S.query)}" autocomplete="off">${abtn('qclear', '', ic('x', 'sm'), 'ibtn', 'Clear')}</div>
      <div class="chips">${fch}</div><div class="chips">${tch}</div>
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
  const pts = [0, 1, 2, 3, 4, 5].map((i) => `${(Math.cos(Math.PI / 3 * i) * r * 1.15).toFixed(1)} ${(Math.sin(Math.PI / 3 * i) * r * 1.15).toFixed(1)}`);
  return `M${pts.join('L')}z`;
}
const GSTYLE = {
  'Projects': { color: '#d9a066', shape: 'circle' },
  'Notes': { color: '#9bb88f', shape: 'square' },
  'Ideas': { color: '#8fb4d4', shape: 'diamond' },
  'Journal/2026': { color: '#c9a3d0', shape: 'tri' },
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
  const N = NOTES.map((n) => ({ id: n[0], folder: n[1], tags: n[2], links: n[3] })).sort((a, b) => (a.id < b.id ? -1 : 1));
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

function graphView(p) {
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
  const nH = nodes.filter(vis).map((i) => {
    const n = N[i], st = GSTYLE[n.folder], r = 6 + Math.sqrt(deg[i]) * 2.3;
    return `<path class="node${sel === n.id ? ' sel' : ''}" data-act="gsel" data-arg="${esc(n.id)}" data-i="${i}" tabindex="0" role="button" aria-label="${esc(n.id)}, ${esc(n.folder)}, ${deg[i]} links" d="${shapePath(st.shape, r)}" transform="translate(${P[i].x.toFixed(1)} ${P[i].y.toFixed(1)})" fill="${st.color}"/>`;
  }).join('');
  const lH = nodes.filter(vis).map((i) => {
    const show = S.gLabels && (deg[i] >= 4 || N[i].id === sel || S.gScope === 'local');
    return `<text class="lbl${show ? '' : ' off'}" data-i="${i}" x="${(P[i].x + 12).toFixed(1)}" y="${(P[i].y + 4).toFixed(1)}"${show ? '' : ' style="display:none"'}>${esc(N[i].id)}</text>`;
  }).join('');
  const legend = FOLDERS.map((f) => {
    const st = GSTYLE[f];
    return abtn('gfold', f, `<svg viewBox="-12 -12 24 24"><path d="${shapePath(st.shape, 7)}" fill="${st.color}"/></svg><span>${esc(f)}</span><span class="n">${N.filter((n) => n.folder === f).length}</span>`, 'lg', '', `aria-pressed="${!S.gHidden[f]}"`);
  }).join('');
  const selN = sel && N[idx.get(sel)];
  const card = selN ? `<div class="gcard"><h4>${esc(selN.id)}</h4><span class="note">${esc(selN.folder)}${selN.tags.length ? ' · ' + selN.tags.map((t) => '#' + esc(t)).join(' ') : ''}</span><span>${selN.links.filter((t) => idx.has(t)).length} links out · ${incoming(selN.id).length} linked from</span><div class="row2">${abtn('open', selN.id, 'Open note', 'btn pri sm')}${abtn('gscope', 'local', 'Show 1 hop', 'btn sm')}${abtn('gsel', '', ic('x', 'sm'), 'ibtn', 'Close card')}</div></div>` : '';
  const orphans = deg.filter((d) => d === 0).length;
  const side = `<div class="gside"><div class="seg" role="group" aria-label="Scope">${abtn('gscope', 'vault', 'Whole vault', '', '', `aria-pressed="${S.gScope === 'vault'}"`)}${abtn('gscope', 'local', 'Around a note', '', '', `aria-pressed="${S.gScope === 'local'}"`)}</div>
    <div><h3>Folders</h3><div class="lgs">${legend}</div></div>
    <div class="hide-phn"><h3>Display</h3><div class="row2" style="padding:6px 8px">${abtn('glabels', '', '', 'switch', 'Show labels', `aria-pressed="${S.gLabels}"`)}<span>Labels on hubs</span></div>
    <div class="row2" style="padding:0 8px">${abtn('glist', '', '', 'switch', 'List view', `aria-pressed="${S.gList}"`)}<span>List view</span></div></div>
    <p class="note hide-phn" style="padding:0 8px">${orphans} notes have no links. Dashed lines cross folders and pull more gently.</p></div>`;
  let canvas;
  if (S.gList) {
    canvas = `<div class="gcanvas" style="overflow:auto;padding:14px"><table class="gtable"><thead><tr><th>Note</th><th>Folder</th><th>Out</th><th>In</th></tr></thead><tbody>${N.map((n, i) => [n, i]).filter(([n, i]) => vis(i)).sort((a, b) => deg[b[1]] - deg[a[1]]).map(([n, i]) => `<tr><td>${abtn('gsel', n.id, esc(n.id), 'wl')}</td><td>${esc(n.folder)}</td><td>${n.links.filter((t) => idx.has(t)).length}</td><td>${incoming(n.id).length}</td></tr>`).join('')}</tbody></table></div>`;
  } else {
    canvas = `<div class="gcanvas"><svg class="g" viewBox="0 0 1000 640" preserveAspectRatio="xMidYMid meet" role="group" aria-label="Note graph"><g transform="translate(500 320) scale(${z}) translate(-500 -320)">${eH}${nH}${lH}</g></svg>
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
    <div class="dgrid"><div style="display:grid;gap:18px"><div class="card"><h3>Captured today</h3><div class="tl">${entries}</div>${abtn('go', 'capture', ic('plus', 'sm') + ' Add to today', 'btn pri', '', 'style="justify-self:start"')}</div>
      <div class="card"><h3>Body</h3><div class="doc" style="padding:0;font-size:16px"><p>Slow morning. The starter doubled, so bread tonight. Thinking about what <span class="wl" data-act="open" data-arg="Capture gestures">Capture gestures</span> should feel like on the lock screen.</p></div></div></div>
      <div class="card"><h3>December 2026 ${flag('G9', 'Day boundary and templates are open questions')}</h3><div class="cal">${cells}</div><p class="note">A dot means a note exists. Today's file is created on the first write.</p></div></div></div>`,
  };
}

/* ---- prefs */
function prefsView(p) {
  const st = {
    synced: { cls: '', t: 'Everything is on this device and on the server.', d: 'Last synced 12 seconds ago. Nothing is waiting.' },
    syncing: { cls: 'accent', t: 'Sending 2 of 5 changes.', d: 'You can keep writing. The cursor never waits for the network.' },
    offline: { cls: '', t: 'You are offline. Writing still works.', d: '3 changes are saved on this device and will send when the connection returns.' },
    conflict: { cls: 'alert', t: 'One note needs you.', d: 'Weekend workshop changed on two devices. Nothing was overwritten.' },
  }[S.sync];
  const outbox = S.sync === 'offline' || S.sync === 'syncing'
    ? `<div class="card"><h3>Waiting to send</h3>${['Slow software, edited 09:41', 'Journal/2026/2026-12-19, capture 09:44', 'Weekend workshop, edited 09:52'].map((t) => `<div class="row2">${ic('doc', 'sm')}<span>${t}</span></div>`).join('')}</div>` : '';
  const sw = (id, on, label) => `<div class="row2">${abtn('toast', label + ' (mockup)', '', 'switch', label, `aria-pressed="${on}"`)}<span>${label}</span></div>`;
  return {
    top: pageTop('Sync and settings', p),
    body: `<div class="page">
    <div class="banner ${st.cls}">${ic(S.sync === 'offline' ? 'cloudoff' : S.sync === 'conflict' ? 'alert' : 'sync')}<div class="grow"><b>${st.t}</b><span>${st.d}</span></div>${S.sync === 'conflict' ? abtn('go', 'conflict', 'Review', 'btn pri sm') : abtn('toast', 'Sync started (mockup)', 'Sync now', 'btn sm')}</div>
    ${outbox}
    <div class="banner accent">${ic('download')}<div class="grow"><b>A new version is ready</b><span>Reload to use it. Your open note stays as it is. ${flag('G10', 'Client and server version skew')}</span></div>${abtn('toast', 'Reloading (mockup)', 'Reload', 'btn sm')}</div>
    <div class="card"><h3>This device</h3><div class="kv"><span>Name</span><b>Autumn's iPhone</b><span>Notes on this device</span><b>${NOTES.length} of ${NOTES.length}</b><span>Attachments</span><b>Load when opened</b><span>Storage is kept</span><b style="display:flex;gap:8px;align-items:center">${ic('check', 'sm')} Persistent ${flag('G4', 'Ask the browser not to evict the replica')}</b></div>
      <p class="note">Notes live on this device first. If the browser ever clears its storage, unsent changes would be lost, so this app asks it not to and warns you when something has waited too long.</p></div>
    <div class="card"><h3>Devices</h3>${DEVICES.map((d) => `<div class="row2">${ic(d.kind, 'sm')}<b style="font-weight:500">${esc(d.name)}</b><span class="note">${esc(d.seen)}</span></div>`).join('')}</div>
    <div class="card"><h3>Daily notes</h3><div class="kv"><span>Folder</span><b>Journal/YYYY</b><span>File name</span><b>YYYY-MM-DD.md</b><span>New day starts at</span><b>4:00 am ${flag('G9')}</b><span>Template</span><b>Blank ${flag('G9')}</b></div></div>
    <div class="card"><h3>Writing</h3>${sw('m', false, 'Open notes in Reading mode')}${sw('s', true, 'Show properties')}</div>
    <div class="card"><h3>Your data</h3><div class="row2">${abtn('toast', 'Zip made from this device (mockup)', ic('download', 'sm') + ' Export all notes', 'btn')}${flag('G8', 'Works even if the server is down')}${abtn('go', 'trash', ic('trash', 'sm') + ` Trash (${S.trash.length})`, 'btn')}${abtn('go', 'firstsync', 'See first sync', 'btn')}</div><p class="note">The vault is plain markdown on the server. This export is a second copy from what is on this device.</p></div>
    <p class="note">Margio v0.1.0 · build 46c7171 · API v1</p></div>`,
  };
}

function firstSyncView(p) {
  const pct = S.firstPct, n = Math.round(NOTES.length * pct / 100);
  return {
    top: pageTop('Setting up this device', p),
    body: `<div class="page"><h1>Bringing your notes here</h1><p class="lead">Notes arrive first. You can open one and start writing now. Attachments load the first time you open a note that uses them.</p>
    <div class="card progress"><div class="big">${n} <span style="color:var(--ink-faint);font-size:20px">of ${NOTES.length} notes</span></div><div class="bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><i style="width:${pct}%"></i></div>
    <ul class="checks"><li>${ic('check')} List of notes</li><li class="${pct > 50 ? '' : 'wait'}">${ic('check')} Note text</li><li class="${pct >= 100 ? '' : 'wait'}">${ic('check')} Links and tags</li><li class="${pct >= 100 ? '' : 'wait'}">${ic('check')} Search index on this device ${flag('G1')}</li></ul>
    <div class="row2">${abtn('adv', '', pct >= 100 ? 'Start over' : 'Simulate more progress', 'btn')}${abtn('go', 'editor', 'Open a note now', 'btn pri')}</div></div>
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
  return { search: searchView, graph: graphView, daily: dailyView, prefs: prefsView, firstsync: firstSyncView, trash: trashView, conflict: conflictView }[sc](p, dev);
}
function overlayFor(p) {
  if (S.sheet === 'capture') return ovCapture(p);
  if (S.sheet === 'switcher') return ovSwitcher(p);
  if (S.screen === 'notes') return ovNotes(p);
  if (S.screen === 'links' || S.screen === 'history') return ovPanel(p);
  return '';
}

function keyboard() {
  const rows = [[10, 'k'], [9, 'k'], [9, 'k']].map(([n]) => `<div class="kr">${'<i></i>'.repeat(n)}</div>`).join('');
  return `<div class="acc" role="toolbar" aria-label="Formatting">${abtn('toast', 'Heading', 'H', '', 'Heading')}${abtn('toast', 'Bold', '<b>B</b>', '', 'Bold')}${abtn('toast', 'Italic', '<i>I</i>', '', 'Italic')}<span class="sep"></span>${abtn('toast', 'Link note', '[[ ]]', '', 'Link a note')}${abtn('toast', 'Tag', '#', '', 'Tag')}${abtn('toast', 'Task', ic('task'), '', 'Task')}${abtn('toast', 'Image', ic('image'), '', 'Image')}<span class="sep"></span>${abtn('toast', 'Undo', ic('undo'), '', 'Undo')}${abtn('kb', '', ic('chevD'), '', 'Hide keyboard')}</div><div class="kb">${rows}<div class="kr"><i class="w"></i><i class="sp"></i><i class="w"></i></div></div>`;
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
    <section class="main"><header class="top">${v.top}</header>${body}${foot}</section>
    ${overlayFor(p)}</div>`;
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
}

function chrome() {
  const groups = [];
  SCREENS.forEach((s) => { let g = groups.find((x) => x.name === s.group); if (!g) { g = { name: s.group, items: [] }; groups.push(g); } g.items.push(s); });
  const curId = S.sheet || S.screen;
  $('#tabs').innerHTML = groups.map((g) => `<div class="grp"><span class="gl">${g.name}</span>${g.items.map((s) => `<button class="tab" data-act="go" data-arg="${s.id}" aria-current="${curId === s.id ? 'page' : 'false'}">${s.label}</button>`).join('')}</div>`).join('');
  const sc = SCREENS.find((s) => s.id === curId) || SCREENS[0];
  $('#caption').innerHTML = `<div><h2>What you are looking at</h2><p>${esc(sc.what)}</p></div><div><h2>Worth deciding</h2><ul>${sc.ask.map((a) => `<li>${esc(a)}</li>`).join('')}</ul></div>`;
  $$('[data-dev-btn]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.devBtn === S.device)));
  $('#syncsel').value = S.sync;
  $('#flagbtn').setAttribute('aria-pressed', String(S.flags));
  $('#kbbtn').setAttribute('aria-pressed', String(S.kb));
  $('#kbbtn').hidden = S.device === 'desktop';
  document.body.classList.toggle('flags', S.flags);
  document.title = 'Margio mockups: ' + sc.label;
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
  try { localStorage.setItem('margio-tweaks', JSON.stringify(t)); } catch (e) { /* ignore */ }
  $$('.swatch').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.arg === t.accent)));
  $$('[data-prose]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.prose === t.prose)));
  $('#tw-col').value = t.col; $('#tw-fs').value = t.fs; $('#tw-lh').value = t.lh;
  $('#tw-col-v').textContent = t.col + ' px'; $('#tw-fs-v').textContent = t.fs + ' px'; $('#tw-lh-v').textContent = t.lh;
}

/* ------------------------------------------------------------ actions */
function toast(msg) {
  $$('.app').forEach((a) => {
    $$('.toast', a).forEach((t) => t.remove());
    const t = document.createElement('div');
    t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg;
    a.appendChild(t);
    setTimeout(() => t.remove(), 2200);
  });
}

function go(id) {
  S.active = null;
  if (id === 'capture' || id === 'switcher') {
    S.sheet = id;
    if (!['editor', 'reading', 'daily'].includes(S.screen)) S.screen = 'editor';
    if (id === 'switcher') S.swq = '';
    S.swi = 0;
    S.focusNext = false;
  } else {
    S.sheet = null; S.screen = id; S.restoreAsk = false;
    if (id === 'links') S.panelTab = S.panelTab === 'outline' ? 'outline' : 'links';
  }
  try { history.replaceState(null, '', '#' + (S.sheet || S.screen)); } catch (e) { /* sandboxed */ }
  render();
  const input = $('[data-in="sw"], [data-in="cap"]');
  if (input && S.sheet) input.focus();
}

function close() {
  if (S.sheet) S.sheet = null;
  else if (DOC_PANELS.includes(S.screen)) S.screen = 'editor';
  S.restoreAsk = false;
  go2();
}
function go2() { try { history.replaceState(null, '', '#' + (S.sheet || S.screen)); } catch (e) { /* ignore */ } render(); }

function updateResults() {
  $$('[data-slot="results"]').forEach((e) => { e.innerHTML = resultsHTML(); });
  $$('.fchip').forEach((b) => { const a = b.dataset.act, v = b.dataset.arg; b.setAttribute('aria-pressed', String(a === 'qfolder' ? S.qFolder === v : S.qTag === v)); });
}

function swRun(i) {
  const it = swItems()[i];
  S.sheet = null;
  if (!it) { toast('Would create "' + S.swq + '"'); go2(); return; }
  if (it.type === 'note') { S.screen = 'editor'; go2(); toast('Opens "' + it.title + '" (mockup shows one note)'); return; }
  const m = { new: () => { go2(); toast('New note created at the vault root (mockup)'); }, today: () => { S.screen = 'daily'; go2(); }, reading: () => { S.screen = S.screen === 'reading' ? 'editor' : 'reading'; go2(); }, graph: () => { S.screen = 'graph'; go2(); }, capture: () => { S.sheet = 'capture'; go2(); }, sync: () => { go2(); toast('Sync started (mockup)'); } };
  m[it.id]();
}

function sendCapture() {
  const t = S.capText.trim();
  if (!t) return;
  S.daily.push({ t: '09:57', text: t });
  S.capText = '';
  S.sheet = null;
  go2();
  toast(S.sync === 'offline' ? 'Saved on this device, will send when online' : 'Added to today\'s note');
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
  newnote: () => { S.screen = 'editor'; go2(); toast('New note created at the vault root (mockup)'); },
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
  swrun: (a) => swRun(+a),
  capsend: () => sendCapture(),
  gsel: (a) => { S.gSel = a || null; render(); },
  gfold: (a) => { S.gHidden[a] = !S.gHidden[a]; render(); },
  gscope: (a) => { S.gScope = a; render(); },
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
};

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
  const b = e.target.closest('.blk');
  if (!b || e.target.closest('[data-act]') || S.screen === 'reading' || S.sheet) return;
  const dev = b.closest('.app').classList.contains('phn') ? 'phone' : 'desktop';
  const i = +b.dataset.i;
  if (S.active === i && S.activeDev === dev) return;
  e.preventDefault();
  activate(i, dev);
});

document.addEventListener('focusout', (e) => { if (e.target.classList && e.target.classList.contains('raw')) deactivate(e.target); });

document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.classList.contains('raw')) { S.doc[+t.dataset.i] = t.innerText.replace(/\n$/, ''); return; }
  const k = t.dataset.in;
  if (k === 'q') { S.query = t.value; $$('[data-in="q"]').forEach((i) => { if (i !== t) i.value = S.query; }); updateResults(); }
  if (k === 'sw') { S.swq = t.value; S.swi = 0; $$('[data-slot="sw"]').forEach((e2) => { e2.innerHTML = swHTML(); }); $$('[data-in="sw"]').forEach((i) => { if (i !== t) i.value = S.swq; }); }
  if (k === 'cap') { S.capText = t.value; $$('[data-in="cap"]').forEach((i) => { if (i !== t) i.value = S.capText; }); $$('[data-in="capbtn"]').forEach((b) => { b.disabled = !S.capText.trim(); }); }
});

document.addEventListener('keydown', (e) => {
  const t = e.target;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); go(S.sheet === 'switcher' ? S.screen : 'switcher'); return; }
  if (e.key === 'Escape') {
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
  if (SCREENS.some((x) => x.id === h) && h !== (S.sheet || S.screen)) go(h);
});

(function boot() {
  const h = location.hash.slice(1);
  const known = SCREENS.map((s) => s.id);
  if (known.includes(h)) { if (h === 'capture' || h === 'switcher') { S.sheet = h; } else S.screen = h; }
  if (window.innerWidth < 820) S.device = 'phone';
  if (S.device === 'phone' && !h) S.sheet = 'capture';
  applyTweaks();
  render();
})();
