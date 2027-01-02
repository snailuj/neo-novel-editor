'use strict';

/* ================================================================== */
/*  SYNC MARK                                                          */
/* ================================================================== */

// Are my words safe, and where are they? One quiet mark answers, last in the
// bottom bar, last in the shelf header and at the foot of the Notes screen's
// list, and a click opens a popover with the detail
// (port-plan/plans/sync-state-design.md). All three share this
// one controller and the one popover. The rules for what they say are in
// app/sync-face.js; this file draws them and wires the actions. The mark
// never opens by itself, never takes the focus and never moves.
//
// A snapshot can come in while the writer types, and the mark must not end
// the engine's undo run (core.js setText, #241): swapping a text node does,
// and so does giving a <use> a new href, which builds its copy of the symbol
// again. So the mark's words and the live region change only their text
// node's data, and each mark holds one icon per face, which CSS picks by
// data-face: a redraw writes attributes and text data, never nodes.

const syncUi = {
  state: null, // the last SyncViewState from the main process
  marks: [], // the bar's mark, the shelf's and the Notes screen's
  pop: null,
  opener: null, // the mark the popover opened from
  trying: false,
  uploading: false,
  faceTimer: 0,
  drawn: '', // the popover's last drawn model, so a snapshot that changes nothing redraws nothing
  earlierOpen: false,
  missing: new Set(), // rows whose kept copy turned out to be gone from this computer
  markAllIds: [], // the unseen rows as last drawn: Mark all as seen acts on exactly these
  announceTimer: 0,
  announceItems: [],
  keptBusy: false,
  bar: null,
  live: null, // the polite status beside the page, for new rows
  status: null, // the popover's result lines: status for success, alert for failure
  alert: null
};

const syncOpen = () => !!(syncUi.pop && !syncUi.pop.hidden);

// A library path in the writer's words, from the open book or the shelf's cache
function syncNameOf(p) {
  return syncPathName(p, {
    chapterName: (bookId, chId) => {
      if (!book || book.id !== bookId || !book.chapterOrder.includes(chId)) return null;
      const name = chapterName(chId);
      const title = ((book.chapterTitles || {})[chId] || '').trim();
      return title && chapterKind(chId) !== 'unnumbered' ? t('{name}: {title}', { name, title }) : name;
    },
    bookTitle: (bookId) => {
      const meta = book && book.id === bookId ? book : bookMetaCache.get(bookId);
      return meta && meta.title ? meta.title : null;
    }
  });
}
// a chapter of the open book: the one thing a row can open in place
function syncChapterOf(p) {
  const m = /^([^/]+)\/chapters\/([^/]+)\.html$/.exec(p);
  return m && book && book.id === m[1] && book.chapterOrder.includes(m[2]) ? m[2] : null;
}

/* ---- the marks ---- */

function syncMarkDraw() {
  const s = syncUi.state;
  if (!s) return;
  const now = Date.now();
  const face = syncFaceOf(s, now);
  const unseen = syncUnseenCount(s);
  for (const mark of syncUi.marks) {
    mark.dataset.face = face; // picks the icon (styles.css)
    setText(mark.querySelector('.sm-word'), t(SYNC_FACES[face].word));
    const badge = mark.querySelector('.sm-badge');
    // drawn by CSS from data-n: the count is a status beside the label, and the
    // mark's name (which says it in words) must still contain all its visible text
    badge.dataset.n = unseen ? fmtNum(unseen) : '';
    badge.hidden = !unseen;
    mark.setAttribute('aria-label', syncMarkName(face, s, unseen));
  }
  syncUi.bar.classList.toggle('sync-awake', syncMarkAwake(face, unseen));
  // the 10 seconds after a save are the window's to time
  clearTimeout(syncUi.faceTimer);
  const due = syncFaceDueIn(s, now);
  if (due !== null) syncUi.faceTimer = setTimeout(syncMarkDraw, due + 50);
  if (syncOpen()) syncPopDraw();
}

// Each snapshot: new rows are announced (or toasted, for the open chapter),
// then everything is drawn again.
function syncMarkTake(s) {
  if (!s) return;
  const fresh = syncNewItems(syncUi.state, s);
  syncUi.state = s;
  const quiet = [];
  for (const item of fresh) {
    const chId = syncChapterOf(item.path);
    const toastText = chId && chId === currentChapterId ? syncOpenChapterToast(item, chapterName(chId)) : null;
    if (toastText) toast(toastText, 8000);
    else quiet.push(item);
  }
  if (quiet.length) syncAnnounce(quiet);
  syncMarkDraw();
}

// One polite message for the rows that arrive within 10 seconds
function syncAnnounce(items) {
  syncUi.announceItems.push(...items);
  if (syncUi.announceTimer) return;
  syncUi.announceTimer = setTimeout(() => {
    const batch = syncUi.announceItems;
    syncUi.announceItems = [];
    syncUi.announceTimer = 0;
    setText(syncUi.live, syncAnnouncement(batch, syncNameOf));
  }, SYNC_WAIT_MS);
}

/* ---- the popover ---- */

function syncEl(tag, props, text) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'className') el.className = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  if (text !== undefined) el.textContent = text;
  return el;
}

function syncPopBuild() {
  const pop = syncEl('section', { id: 'sync-pop', role: 'dialog', 'aria-labelledby': 'syp-title', hidden: true });
  const head = syncEl('div', { className: 'syp-head' });
  head.innerHTML = '<svg class="sm-icon" aria-hidden="true" focusable="false"><use href="#sm-i-offline"/></svg>';
  head.appendChild(syncEl('h2', { className: 'syp-title', id: 'syp-title', tabindex: '-1' }));
  pop.appendChild(head);
  pop.appendChild(syncEl('div', { className: 'syp-top' }));
  // the results stay in place between draws, so their words are announced
  syncUi.status = pop.appendChild(syncEl('p', { className: 'syp-result', role: 'status' }));
  syncUi.alert = pop.appendChild(syncEl('p', { className: 'syp-result', role: 'alert' }));
  pop.appendChild(syncEl('div', { className: 'syp-rest' }));
  pop.addEventListener('click', syncPopClick);
  pop.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    syncPopClose(true);
  });
  // the keyboard leaving closes it; a modal it opened (the kept copy) does not count as leaving
  pop.addEventListener('focusout', (e) => {
    const to = e.relatedTarget;
    if (!to || pop.contains(to) || syncUi.marks.includes(to) || to.closest('.modal-backdrop')) return;
    syncPopClose(false);
  });
  pop.addEventListener('toggle', (e) => {
    if (e.target.classList.contains('syp-earlier')) syncUi.earlierOpen = e.target.open;
  }, true);
  document.body.appendChild(pop);
  return pop;
}

// The popover's contents as a plain model: drawn again only when it changes
function syncPopModel() {
  const s = syncUi.state;
  const now = Date.now();
  const face = syncFaceOf(s, now);
  const groups = syncRowGroups(s);
  const ctx = { now, nameOf: syncNameOf, canOpen: (p) => !!syncChapterOf(p), missing: syncUi.missing, uploading: syncUi.uploading };
  const row = (item) => ({ id: item.id, seen: item.seen, ...syncRowView(item, ctx) });
  return {
    face,
    header: syncHeader(face, s),
    trying: syncUi.trying,
    waiting: ['local', 'waiting', 'offline', 'catchup', 'stuck'].includes(face) ? syncWaitingLines(s, syncNameOf) : [],
    unseen: groups.unseen.map(row),
    earlier: groups.earlier.map(row),
    server: face === 'local' || !s.server ? null : syncServerName(s.server)
  };
}

function syncRowEl(r) {
  const li = syncEl('li', { className: 'syp-item' + (r.seen ? ' seen' : '') });
  li.appendChild(syncEl('div', { className: 'syp-item-title' }, r.title));
  if (r.sentence) li.appendChild(syncEl('p', {}, r.sentence));
  if (r.lines.length) {
    const ul = syncEl('ul', { className: 'syp-list' });
    for (const line of r.lines) ul.appendChild(syncEl('li', {}, line));
    li.appendChild(ul);
  }
  const foot = syncEl('div', { className: 'syp-item-foot' });
  foot.appendChild(syncEl('span', {}, r.when));
  const act = r.action && syncEl('button', { type: 'button', className: 'syp-link', 'data-act': r.action.kind, 'data-id': r.id, 'data-key': 'act:' + r.id, 'aria-label': r.action.aria, 'aria-disabled': r.action.busy ? 'true' : null }, r.action.label);
  const more = r.more && syncEl('button', { type: 'button', className: 'syp-link', 'data-act': 'list', 'data-id': r.id, 'data-key': 'list:' + r.id, 'aria-label': r.more.aria }, r.more.label);
  if (more) foot.firstChild.replaceWith(more);
  if (r.seen) {
    const pair = syncEl('span', { className: 'syp-pair' });
    if (act) pair.appendChild(act);
    pair.appendChild(syncEl('button', { type: 'button', className: 'syp-link', 'data-act': 'new', 'data-id': r.id, 'data-key': 'new:' + r.id, 'aria-label': t('Mark {name} as new', { name: r.title }) }, t('Mark as new')));
    foot.appendChild(pair);
  } else if (act) foot.appendChild(act);
  li.appendChild(foot);
  return li;
}

function syncPopAction(header, trying) {
  if (!header.action) return null;
  const act = syncEl('div', { className: 'syp-act' });
  act.appendChild(header.action === 'try'
    ? syncEl('button', { type: 'button', className: 'syp-btn', 'data-act': 'try', 'data-key': 'try', 'aria-disabled': trying ? 'true' : null }, trying ? t('Trying…') : t('Try now'))
    : syncEl('button', { type: 'button', className: 'syp-btn primary', 'data-act': 'connect', 'data-key': 'connect' }, t('Connect to a server…')));
  return act;
}

// the header's lines under the title: what it means, when, how far, and its one button
function syncPopTop(m) {
  const top = syncEl('div', { className: 'syp-top' });
  top.appendChild(syncEl('p', { className: 'syp-detail' }, m.header.detail));
  if (m.header.times) top.appendChild(syncEl('p', { className: 'syp-times' }, m.header.times));
  const p = m.header.progress;
  if (p) top.appendChild(syncEl('p', { className: 'syp-progress', id: 'syp-progress' }, p.label));
  if (p && p.total) {
    const bar = syncEl('div', { className: 'syp-bar', role: 'progressbar', 'aria-labelledby': 'syp-progress', 'aria-valuemin': '0', 'aria-valuemax': String(p.total), 'aria-valuenow': String(p.value) });
    const fill = syncEl('span');
    fill.style.inlineSize = Math.min(100, (100 * p.value) / p.total) + '%';
    bar.appendChild(fill);
    top.appendChild(bar);
  }
  const act = syncPopAction(m.header, m.trying);
  if (act) top.appendChild(act);
  return top;
}

function syncPopWaiting(lines) {
  const sec = syncEl('section', { className: 'syp-sec', 'aria-labelledby': 'syp-wait-h' });
  sec.appendChild(syncEl('h3', { className: 'syp-h', id: 'syp-wait-h' }, t('Waiting to send')));
  const ul = syncEl('ul', { className: 'syp-list' });
  for (const line of lines) ul.appendChild(syncEl('li', {}, line));
  sec.appendChild(ul);
  return sec;
}

function syncPopLook(m) {
  const sec = syncEl('section', { className: 'syp-sec', 'aria-labelledby': 'syp-look-h' });
  const head = syncEl('div', { className: 'syp-sec-head' });
  head.appendChild(syncEl('h3', { className: 'syp-h', id: 'syp-look-h' }, t('Needs a look')));
  if (m.unseen.length) head.appendChild(syncEl('button', { type: 'button', className: 'syp-link', 'data-act': 'markall', 'data-key': 'markall' }, t('Mark all as seen')));
  sec.appendChild(head);
  if (m.unseen.length) {
    const ul = syncEl('ul', { className: 'syp-items' });
    for (const r of m.unseen) ul.appendChild(syncRowEl(r));
    sec.appendChild(ul);
  }
  if (m.earlier.length) {
    const det = syncEl('details', { className: 'syp-earlier', open: syncUi.earlierOpen });
    det.appendChild(syncEl('summary', { 'data-key': 'earlier' }, t('Earlier ({n})', { n: m.earlier.length })));
    const ul = syncEl('ul', { className: 'syp-items' });
    for (const r of m.earlier) ul.appendChild(syncRowEl(r));
    det.appendChild(ul);
    sec.appendChild(det);
  }
  return sec;
}

// below the results: what waits, what needs a look, and the server line
function syncPopRest(m) {
  const rest = syncEl('div', { className: 'syp-rest' });
  if (m.waiting.length) rest.appendChild(syncPopWaiting(m.waiting));
  if (m.unseen.length || m.earlier.length) rest.appendChild(syncPopLook(m));
  if (m.server) {
    const foot = syncEl('div', { className: 'syp-foot' });
    foot.appendChild(syncEl('span', {}, t('Server {server}', { server: m.server })));
    foot.appendChild(syncEl('button', { type: 'button', className: 'syp-link', 'data-act': 'server', 'data-key': 'server' }, t('Change server…')));
    rest.appendChild(foot);
  }
  return rest;
}

function syncPopDraw(force) {
  const pop = syncUi.pop;
  const m = syncPopModel();
  const key = JSON.stringify(m) + syncUi.earlierOpen;
  if (!force && key === syncUi.drawn) return;
  syncUi.drawn = key;
  const active = pop.contains(document.activeElement) ? document.activeElement : null;
  const focusKey = active && active.dataset.key;
  pop.querySelector('.syp-head use').setAttribute('href', '#sm-i-' + m.face);
  pop.querySelector('.syp-title').textContent = m.header.title;
  pop.querySelector('.syp-top').replaceWith(syncPopTop(m));
  pop.querySelector('.syp-rest').replaceWith(syncPopRest(m));
  syncUi.markAllIds = m.unseen.map((r) => r.id);
  // live changes never move the focus, unless the control it was on has gone
  if (!active || (!focusKey && pop.contains(document.activeElement))) return;
  const again = focusKey && pop.querySelector(`[data-key="${CSS.escape(focusKey)}"]`);
  (again && again.offsetParent ? again : pop.querySelector('.syp-title')).focus({ preventScroll: true });
}

// Above the bar's mark and the Notes screen's; below the shelf's, whose header is at the top
function syncPopPlace(mark) {
  const st = syncUi.pop.style;
  st.insetBlockStart = st.insetBlockEnd = st.insetInlineStart = st.insetInlineEnd = '';
  if (mark.id === 'sync-mark') {
    st.insetBlockEnd = '46px'; // the bar's 40px and a 6px gap, in the interface size's own pixels
    st.insetInlineEnd = '8px';
    return;
  }
  const zoom = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-zoom')) || 1;
  const r = mark.getBoundingClientRect();
  // the Notes screen's is at the foot of the list, at the window's start
  if (mark.id === 'sync-mark-notes') {
    st.insetBlockEnd = (window.innerHeight - r.top + 6) / zoom + 'px';
    st.insetInlineStart = '8px';
    return;
  }
  const rtl = getComputedStyle(mark).direction === 'rtl';
  st.insetBlockStart = (r.bottom + 6) / zoom + 'px';
  st.insetInlineEnd = Math.max(8, rtl ? r.left : window.innerWidth - r.right) / zoom + 'px';
}

function syncPopOpen(mark) {
  syncUi.opener = mark;
  syncUi.drawn = '';
  syncUi.status.textContent = '';
  syncUi.alert.textContent = '';
  syncPopPlace(mark);
  syncUi.pop.hidden = false;
  document.body.classList.add('sync-open');
  for (const m of syncUi.marks) m.setAttribute('aria-expanded', String(m === mark));
  syncPopDraw(true);
  syncUi.pop.querySelector('.syp-title').focus({ preventScroll: true });
  // what the engine knows now, in case a push was missed
  window.neo.syncStatus().then(syncMarkTake, () => {});
}
// toMark: put the focus back on the mark (Escape, the mark pressed from the keyboard)
function syncPopClose(toMark) {
  if (!syncOpen()) return;
  const mark = syncUi.opener;
  syncUi.pop.hidden = true;
  document.body.classList.remove('sync-open');
  for (const m of syncUi.marks) m.setAttribute('aria-expanded', 'false');
  if (toMark && mark) mark.focus();
}

/* ---- actions ---- */

// The writer's mark, shown at once; the main process confirms it with the next snapshot
function syncSetSeen(ids, seen) {
  const s = syncUi.state;
  if (!s || !ids.length) return;
  syncUi.state = { ...s, items: s.items.map((i) => (ids.includes(i.id) ? { ...i, seen } : i)) };
  if (seen) window.neo.syncSeen(ids).catch((err) => console.error('sync seen', err));
  else window.neo.syncUnseen(ids[0]).catch((err) => console.error('sync unseen', err));
  syncMarkDraw();
}

async function syncTry() {
  if (syncUi.trying) return; // single flight: the button is aria-disabled, and this holds the second press
  syncUi.trying = true;
  syncUi.status.textContent = '';
  syncUi.alert.textContent = '';
  syncPopDraw();
  const before = syncUi.state;
  let out;
  try { out = await window.neo.syncTryNow(); } catch (err) { out = { ok: false, reason: String(err && err.message || err) }; }
  let after = syncUi.state;
  try { after = await window.neo.syncStatus(); } catch { /* the last snapshot will do */ }
  syncUi.trying = false;
  const result = syncTryResult(out, before, after);
  // closed meanwhile: the result shows only in the face
  if (syncOpen()) (result.role === 'alert' ? syncUi.alert : syncUi.status).textContent = result.text;
  syncMarkTake(after);
  if (syncOpen()) syncPopDraw();
}

// What is only on this computer, as the row lists it: a list that changed meanwhile sends nothing
async function syncUploadStaying(id) {
  if (syncUi.uploading) return; // single flight, as in syncTry
  syncUi.uploading = true;
  syncUi.alert.textContent = '';
  syncUi.status.textContent = t('Uploading…');
  syncPopDraw();
  let sent = null;
  try { sent = await window.neo.syncUpload(id); } catch (err) { console.error('sync upload', err); }
  let after = syncUi.state;
  try { after = await window.neo.syncStatus(); } catch { /* the last snapshot will do */ }
  syncUi.uploading = false;
  const result = syncUploadResult(sent, after);
  if (syncOpen()) {
    syncUi.status.textContent = result.role === 'status' ? result.text : '';
    syncUi.alert.textContent = result.role === 'alert' ? result.text : '';
  }
  syncMarkTake(after);
}

// Everything a row names only the first few of
async function syncShowList(item, button) {
  if (syncUi.keptBusy) return;
  syncUi.keptBusy = true;
  let list = item.paths && item.paths.map((path) => ({ path }));
  try { list ??= await window.neo.syncStaying(item.id); } catch (err) { console.error('sync staying', err); }
  if (!list) { syncUi.keptBusy = false; return; } // another list by now: the next snapshot draws its row
  syncTextDialog({ title: SYNC_ROW_KINDS[item.kind].title(), about: t('The server does not have these. Read-only.'), text: syncStayingText(list, syncNameOf) }, () => {
    syncUi.keptBusy = false;
    syncFocusRow(button.dataset.key);
  });
}

async function syncRowAction(kind, id, button) {
  const item = (syncUi.state.items || []).find((i) => i.id === id);
  if (!item) return;
  const name = item.kind === 'backup' ? t('Server backup') : syncNameOf(item.path);
  if (kind === 'new') { syncSetSeen([id], false); return; }
  if (kind === 'open') {
    const chId = syncChapterOf(item.path);
    syncSetSeen([id], true);
    syncPopClose(false);
    if (chId) { switchTab('manuscript'); goToChapterTop(chId); }
    return;
  }
  if (kind === 'list') { syncShowList(item, button); return; }
  if (kind === 'upload') { syncUploadStaying(id); return; }
  if (kind === 'copy') {
    const text = [name, item.detail, item.at].filter(Boolean).join('\n');
    try { await navigator.clipboard.writeText(text); } catch (err) { console.error('sync copy', err); }
    syncUi.status.textContent = t('Copied');
    syncSetSeen([id], true);
    return;
  }
  if (kind === 'show') {
    if (syncUi.keptBusy) return; // one view of it, never a second
    syncUi.keptBusy = true;
    let copy = null;
    try { copy = await window.neo.syncKeptCopy(id); } catch (err) { console.error('sync kept copy', err); }
    syncSetSeen([id], true);
    if (!copy) {
      syncUi.missing.add(id);
      syncUi.keptBusy = false;
      syncPopDraw();
      return;
    }
    const key = button.dataset.key;
    showSyncKeptCopy({ name, at: item.at, path: copy.path, text: copy.text }, () => {
      syncUi.keptBusy = false;
      syncFocusRow(key);
    });
  }
}
// back to a row's control after a dialog, opening Earlier if the row moved there
function syncFocusRow(key) {
  if (!syncOpen()) { if (syncUi.opener) syncUi.opener.focus(); return; }
  syncPopDraw();
  const el = syncUi.pop.querySelector(`[data-key="${CSS.escape(key)}"]`);
  const det = el && el.closest('details');
  if (det && !det.open) { det.open = true; syncUi.earlierOpen = true; }
  (el || syncUi.pop.querySelector('.syp-title')).focus();
}

function syncPopClick(e) {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const act = b.dataset.act;
  if (act === 'try') { syncTry(); return; }
  if (act === 'markall') { syncSetSeen(syncUi.markAllIds.slice(), true); return; }
  if (act === 'connect' || act === 'server') {
    // NEO's own dialog, which hands the focus back to the mark when it closes
    syncPopClose(true);
    // with a server set, Connect is there because that server asks for a code
    showServerSetup(act === 'connect' && syncUi.state ? syncUi.state.server : undefined);
    return;
  }
  syncRowAction(act, b.dataset.id, b);
}

/* ---- the kept copy ---- */

// A kept copy's HTML as an inert copy: built in a <template> (snapHolderEl),
// with anything that could run, load or take input taken out.
function syncKeptFragment(html) {
  const frag = snapHolderEl(html);
  frag.querySelectorAll('script, style, link, meta, base, iframe, frame, object, embed, img, picture, video, audio, source, svg, math, form, input, button, textarea, select').forEach((n) => n.remove());
  for (const el of frag.querySelectorAll('*')) {
    for (const a of [...el.attributes]) {
      if (/^on/i.test(a.name) || ['id', 'href', 'src', 'srcset', 'action', 'formaction', 'contenteditable', 'tabindex'].includes(a.name)) el.removeAttribute(a.name);
    }
  }
  return frag;
}

// Your version of a page, read-only, in NEO's own dialog. Behind this one
// function so it can move to the notes column when that lands.
// copy: { name, at, path, text }; back() puts the focus where it came from.
function showSyncKeptCopy(copy, back) {
  syncTextDialog({
    title: t('Your version of {name}', { name: copy.name }),
    about: t('Kept aside {when}. Read-only.', { when: syncWhen(copy.at, Date.now()) }),
    text: copy.text,
    isHtml: /\.html?$/i.test(copy.path)
  }, back);
}
// NEO's own dialog with a text to read and copy
function syncTextDialog({ title, about, text: words, isHtml }, back) {
  const bd = document.createElement('div');
  bd.className = 'modal-backdrop sync-kept-backdrop';
  bd.innerHTML = `
    <div class="modal sync-kept" role="dialog" aria-modal="true" aria-labelledby="sk-title" aria-describedby="sk-about">
      <h2 id="sk-title"></h2>
      <p class="sk-about" id="sk-about"></p>
      <div class="sk-holder"></div>
      <p class="sk-status" role="status"></p>
      <div class="sk-buttons">
        <button type="button" class="btn-quiet sk-copy"></button>
        <button type="button" class="btn-gold sk-close"></button>
      </div>
    </div>`;
  // text goes in as text, never as markup
  bd.querySelector('#sk-title').textContent = title;
  bd.querySelector('#sk-about').textContent = about;
  const body = isHtml ? document.createElement('div') : document.createElement('pre');
  body.className = 'sk-text';
  body.tabIndex = 0; // the keys can scroll it
  body.setAttribute('aria-label', title);
  if (isHtml) body.appendChild(syncKeptFragment(words));
  else body.textContent = words;
  bd.querySelector('.sk-holder').replaceWith(body);
  const copyBtn = bd.querySelector('.sk-copy');
  const closeBtn = bd.querySelector('.sk-close');
  copyBtn.textContent = t('Copy text');
  closeBtn.textContent = t('Close');
  const close = () => {
    bd.remove();
    back();
  };
  copyBtn.onclick = async () => {
    const text = isHtml ? [...body.children].map((p) => p.textContent).join('\n\n') : words;
    try { await navigator.clipboard.writeText(text); } catch (err) { console.error('sync copy', err); }
    bd.querySelector('.sk-status').textContent = t('Copied');
  };
  closeBtn.onclick = close;
  bd.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key !== 'Tab') return;
    // the keys stay in the dialog while it is open
    const stops = [body, copyBtn, closeBtn];
    const i = stops.indexOf(document.activeElement);
    const next = e.shiftKey ? (i <= 0 ? stops.length - 1 : i - 1) : (i === stops.length - 1 ? 0 : i + 1);
    e.preventDefault();
    stops[next].focus();
  });
  document.body.appendChild(bd);
  body.focus();
}

/* ---- start ---- */

// The mark's one icon becomes one per face, each drawn once, here
function syncMarkIcons(mark) {
  const one = mark.querySelector('.sm-icon');
  for (const face of Object.keys(SYNC_FACES)) {
    const icon = one.cloneNode(true);
    icon.dataset.icon = face;
    icon.querySelector('use').setAttribute('href', '#sm-i-' + face);
    one.before(icon);
  }
  one.remove();
}

function syncMarkStart() {
  // Pocket has no sync yet, and an older main process has no sync to show
  if (IS_POCKET || !window.neo || !window.neo.syncStatus || !window.neo.onSyncChanged) return;
  // (the desktop's page only: Pocket's has none of these, and never gets here)
  syncUi.marks = [...document.querySelectorAll('.sync-mark')];
  syncUi.bar = document.querySelector('#bottombar');
  syncUi.live = document.querySelector('#sync-live');
  // the text nodes a redraw changes in place, there before any typing
  syncUi.live.append('');
  syncUi.pop = syncPopBuild();
  for (const mark of syncUi.marks) {
    syncMarkIcons(mark);
    mark.querySelector('.sm-word').append('');
    mark.hidden = false;
    mark.addEventListener('click', (e) => {
      // detail 0: Enter or Space, so the focus goes back to the mark; a mouse leaves it be
      if (syncOpen() && syncUi.opener === mark) syncPopClose(e.detail === 0);
      else syncPopOpen(mark);
    });
  }
  // a click outside closes it and leaves the focus where the click put it
  document.addEventListener('pointerdown', (e) => {
    if (!syncOpen() || syncUi.pop.contains(e.target) || syncUi.marks.some((m) => m.contains(e.target)) || e.target.closest('.modal-backdrop')) return;
    syncPopClose(false);
  }, true);
  // so does any window but the kept copy taking the keyboard, for the popover would cover it
  document.addEventListener('focusin', (e) => {
    if (syncOpen() && e.target.closest('.modal-backdrop:not(.sync-kept-backdrop)')) syncPopClose(false);
  });
  window.neo.onSyncChanged(syncMarkTake);
  window.neo.syncStatus().then(syncMarkTake, (err) => console.error('sync status', err));
}
syncMarkStart();
