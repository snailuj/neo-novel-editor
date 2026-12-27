'use strict';

/* ================================================================== */
/*  SYNC FACE                                                          */
/* ================================================================== */

// What the sync mark says, worked out from the snapshot the main process
// sends (SyncViewState, src/store/sync/view.ts) and a clock. Plain functions
// with no DOM, so scripts/sync-face.test.js runs every cell of the design's
// state machine (port-plan/plans/sync-state-design.md, regions A and B).
// app/sync-mark.js draws what these say.

// An unsent edit turns the face to Edits waiting only after this long: a
// normal send takes about a second, and the face must not flicker at every
// pause (Waiting-After-Ten-Seconds).
const SYNC_WAIT_MS = 10000;
const SYNC_WAITING_SHOWN = 5;
const SYNC_EARLIER_SHOWN = 20;

const SYNC_FACES = {
  local: { word: tk('Local only'), name: tk('Sync: local only.') },
  checking: { word: tk('Checking'), name: tk('Sync: checking.') },
  insync: { word: tk('In sync'), name: tk('Sync: in sync.') },
  waiting: { word: tk('Edits waiting'), name: tk('Sync: edits waiting.') },
  offline: { word: tk('Offline'), name: tk('Sync: offline.') },
  catchup: { word: tk('Catching up'), name: tk('Sync: catching up.') }
};

const syncWaitedMs = (s, now) => (s.oldestPendingAt ? now - Date.parse(s.oldestPendingAt) : -Infinity);

// Region A, first match wins. Catching up comes before Checking: the engine
// can be reading the whole library before its first cycle has set `online`.
function syncFaceOf(s, now) {
  if (!s.server) return 'local';
  if (s.online === false) return 'offline';
  if (s.resync && s.resync.running) return 'catchup';
  if (s.online !== true) return 'checking';
  if (syncWaitedMs(s, now) >= SYNC_WAIT_MS) return 'waiting';
  return 'insync';
}
// How long until the face turns to Edits waiting with no new snapshot, or
// null. The engine sends nothing at the 10 seconds, so the window times it.
function syncFaceDueIn(s, now) {
  if (!s.oldestPendingAt || syncFaceOf(s, now) !== 'insync') return null;
  return Math.max(0, SYNC_WAIT_MS - syncWaitedMs(s, now));
}

// Region B: the badge counts the rows not yet seen.
function syncUnseenCount(s) {
  return (s.items || []).filter((i) => !i.seen).length;
}
// The mark keeps full strength in the resting bar while something needs a
// look (Mark-Stays-Awake-With-Items) and while Offline (Resting-Bar-Contrast).
function syncMarkAwake(face, unseen) {
  return unseen > 0 || face === 'offline';
}

function syncMarkName(face, s, unseen) {
  let name = t(SYNC_FACES[face].name);
  if (face === 'local' || face === 'offline') {
    const files = new Set(s.pendingPaths || []).size;
    if (files) name += ' ' + t('{n} files waiting on this computer.', { n: files });
    else if (s.opsQueued) name += ' ' + t('{n} librarian changes waiting on this computer.', { n: s.opsQueued });
  }
  if (unseen) name += ' ' + t('{n} need a look.', { n: unseen });
  return name;
}

// ---- the popover

function syncServerName(url) {
  try { return new URL(url).host || url; } catch { return url; }
}
const syncClock = (at) => new Date(at).toLocaleTimeString(NeoI18n.getLocale(), { hour: 'numeric', minute: '2-digit' });
// "Today 13:58", "Yesterday 17:40" or a date
function syncWhen(at, now) {
  const d = new Date(at);
  const today = new Date(now);
  const time = syncClock(at);
  if (d.toDateString() === today.toDateString()) return t('Today {time}', { time });
  if (d.toDateString() === new Date(now - 86400000).toDateString()) return t('Yesterday {time}', { time });
  const date = d.toLocaleDateString(NeoI18n.getLocale(), { day: 'numeric', month: 'short', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
  return date + ' ' + time;
}

const SYNC_OFFLINE_LINES = {
  network: tk('NEO can’t reach {server}. Your edits are saved on this computer and go to the server when it can.'),
  http: tk('The server at {server} answered with an error ({status}). Your edits are saved on this computer and go to the server when it can.'),
  paused: tk('The server has paused its library while its history is repaired there. Your edits are saved on this computer and go to the server when it is back.'),
  unreadable: tk('NEO can’t read {folder} on this computer, so it has stopped syncing. Your edits are saved here. Give NEO access to that folder, or move it out of the library, then choose Try now.')
};
// the folder that holds sync up; '' is the library itself
const syncFolderName = (s) => s.waitsFor || t('your library folder');

const syncLastTime = (s, key) => (s.lastSync ? t(key, { time: syncClock(s.lastSync) }) : '');
function syncOfflineTimes(s) {
  const last = s.lastSync && syncClock(s.lastSync);
  const next = s.nextAttemptAt && syncClock(s.nextAttemptAt);
  if (last && next) return t('Last in sync {last} · next try {next}', { last, next });
  if (next) return t('Next try {next}', { next });
  return last ? t('Last in sync {time}', { time: last }) : '';
}
function syncProgress(s) {
  const r = s.resync || { checked: 0, total: null };
  return r.total
    ? { label: t('{checked} of {total} files checked', { checked: r.checked, total: r.total }), value: r.checked, total: r.total }
    : { label: t('{n} files checked so far', { n: r.checked }), value: r.checked, total: null };
}
// Per face, what the header adds under its title
const SYNC_HEADERS = {
  local: () => ({ detail: t('Your library is on this computer only. Connect to a library server to keep a copy there and reach it from your other devices.'), action: 'connect' }),
  checking: (s, server) => ({ detail: t('Connecting to {server}.', { server }) }),
  insync: (s) => ({ detail: t('Your edits reach the server a few seconds after you stop typing.'), times: syncLastTime(s, tk('Last checked {time}')) }),
  waiting: (s) => ({ detail: t('Sending to the server. A large file can take a minute.'), times: syncLastTime(s, tk('Last in sync {time}')) }),
  offline: (s, server) => {
    const err = s.lastError || { kind: 'network', status: null };
    return { detail: t(SYNC_OFFLINE_LINES[err.kind] || SYNC_OFFLINE_LINES.network, { server, status: String(err.status || ''), folder: syncFolderName(s) }), times: syncOfflineTimes(s), action: 'try' };
  },
  catchup: (s) => ({ detail: t('The server’s index changed, so NEO is checking every file against it. You can keep writing. Nothing on this computer is deleted.'), progress: syncProgress(s) })
};

// The header for a face: { title, detail, times, action, progress }.
// action: 'try' (Try now), 'connect' (Connect to a server…) or null.
function syncHeader(face, s) {
  const server = s.server ? syncServerName(s.server) : '';
  return { title: t(SYNC_FACES[face].word), detail: '', times: '', action: null, progress: null, ...SYNC_HEADERS[face](s, server) };
}

// "Waiting to send": each file once, by name, at most five, then the
// librarian changes. Files held by a queued librarian change are in
// pendingPaths too, and the view gives no way to tell them apart, so they
// are listed as files and the changes counted beside them.
function syncWaitingLines(s, nameOf) {
  const files = [...new Set(s.pendingPaths || [])];
  const lines = files.slice(0, SYNC_WAITING_SHOWN).map(nameOf);
  if (files.length > SYNC_WAITING_SHOWN) lines.push(t('and {n} more', { n: files.length - SYNC_WAITING_SHOWN }));
  if (s.opsQueued) lines.push(t('{n} librarian changes', { n: s.opsQueued }));
  return lines;
}

// The view sends rows newest first. Unseen rows go oldest first, so a new one
// joins the end; Earlier holds the most recent seen ones, oldest first too.
function syncRowGroups(s) {
  const items = s.items || [];
  const seen = items.filter((i) => i.seen);
  return {
    unseen: items.filter((i) => !i.seen).reverse(),
    earlier: seen.slice(0, SYNC_EARLIER_SHOWN).reverse(),
    seenTotal: seen.length
  };
}

const syncIsChapter = (p) => /^[^/]+\/chapters\/[^/]+\.html$/.test(p);
const syncRefusedCode = (detail) => String(detail || '').trim().split(/\s+/).pop();
const SYNC_REFUSED_LINES = {
  case_clash: tk('The server has a file whose name differs from this one only in capitals. Rename this one and it will send.'),
  too_large: tk('Too large for the server. It stays on this computer only.'),
  bad_path: tk('The server does not take a file with this name or in this place. It stays on this computer only. Rename or move it and it will send.'),
  path_conflict: tk('The server does not take a file with this name or in this place. It stays on this computer only. Rename or move it and it will send.')
};

// "1 book, 12 notes and the comments on 2 notes", from the view's counts
function syncStayingList(c) {
  const parts = [
    [c.books, tk('{n} books')], [c.notes, tk('{n} notes')], [c.files, tk('{n} other files')],
    [c.bookParts, tk('parts of {n} books')], [c.noteParts, tk('the comments on {n} notes')]
  ].filter(([n]) => n).map(([n, key]) => t(key, { n }));
  return new Intl.ListFormat(NeoI18n.getLocale(), { type: 'conjunction' }).format(parts);
}
function syncStayingName({ path: p, part }, nameOf) {
  if (p === '.neo') return t('NEO’s own records');
  const name = nameOf(p);
  if (!part) return name;
  return /\//.test(p) ? t('Comments on {name}', { name }) : t('Parts of {name}', { name });
}
function syncStayingLines(c, nameOf) {
  const lines = c.named.map((e) => syncStayingName(e, nameOf));
  if (c.more) lines.push(t('and {n} more', { n: c.more }));
  return lines;
}
// The whole list, a line each. A note says its folder too: two old notes can share a name.
function syncStayingText(list, nameOf) {
  return list.map((e) => syncStayingName(e, (p) => (/\//.test(p) ? p.replace(/\.html$/, '') : nameOf(p)))).join('\n');
}

// One entry per kind of row under "Needs a look". A new kind is one more
// entry: its sentence, and its action (show, open, copy, upload or none).
const SYNC_ROW_KINDS = {
  stale: {
    sentence: () => t('Changed on another device too. The server’s version is in place; yours is kept aside.'),
    action: (item) => (item.keptPath ? 'show' : null)
  },
  'deleted-here': {
    sentence: () => t('You deleted it here, but it changed on another device, so it is back.'),
    action: () => 'open'
  },
  merged: {
    sentence: (item) => (/\.json$/.test(item.path)
      ? t('Changed on another device too. Where both changed the same setting, the server’s is kept.')
      : syncIsChapter(item.path)
        ? t('Changed on another device too. Your paragraphs are in the chapter as suggestions.')
        : t('Changed on another device too. Your paragraphs are in the page as suggestions.')),
    action: () => 'open'
  },
  refused: {
    sentence: (item) => t(SYNC_REFUSED_LINES[syncRefusedCode(item.detail)] || tk('The server turned this file down ({detail}). It stays on this computer only.'), { detail: item.detail || '' }),
    action: (item) => (item.keptPath ? 'show' : null)
  },
  backup: {
    title: () => t('Server backup'),
    sentence: (item) => t('The server has not reached its backup since {time}. Your words are safe on the server. The fix is on the server.', { time: syncClock(item.at) }),
    when: (item, now) => t('For {n} hours', { n: Math.max(1, Math.floor((now - Date.parse(item.at)) / 3600000)) }),
    action: () => 'copy'
  },
  staying: {
    title: () => t('Only on this computer'),
    sentence: (item) => t('Not on the server: {list}. The server already had files when this computer first connected, so NEO did not upload these.', { list: syncStayingList(item.staying) }),
    lines: (item, ctx) => syncStayingLines(item.staying, ctx.nameOf),
    more: (item) => (item.staying.more ? { label: t('Show all {n}', { n: item.staying.named.length + item.staying.more }), aria: t('Show all {n} that are only on this computer', { n: item.staying.named.length + item.staying.more }) } : null),
    when: () => '',
    action: () => 'upload'
  }
};

// Per action, its button: the words on it, and its name where those say too little on their own
const SYNC_ROW_ACTIONS = {
  show: (name) => ({ label: t('Show your version'), aria: t('Show your version of {name}', { name }) }),
  open: (name, item) => {
    const label = syncIsChapter(item.path) ? t('Open chapter') : t('Open page');
    return { label, aria: label + ': ' + name };
  },
  copy: (name) => ({ label: t('Copy details'), aria: t('Copy {name} details', { name }) }),
  upload: (name, item, ctx) => ({ label: ctx.uploading ? t('Uploading…') : t('Upload them'), aria: null, busy: !!ctx.uploading })
};

// One row as drawn: { title, sentence, lines, more: a button for the rest of the lines or null, when, action: { kind, label, aria, busy } | null }.
// ctx: { now, nameOf(path), canOpen(path), missing: ids whose kept copy is gone, uploading: whether an upload is being asked for }
function syncRowView(item, ctx) {
  const kind = {
    title: () => ctx.nameOf(item.path),
    sentence: () => '',
    lines: () => [],
    more: () => null,
    when: () => syncWhen(item.at, ctx.now),
    action: () => null,
    ...SYNC_ROW_KINDS[item.kind]
  };
  const title = kind.title();
  const view = { title, sentence: kind.sentence(item), lines: kind.lines(item, ctx), more: kind.more(item), when: kind.when(item, ctx.now), action: null };
  let act = kind.action(item);
  if (act === 'show' && ctx.missing.has(item.id)) {
    view.sentence = t('The kept copy is no longer on this computer.');
    act = null;
  }
  if (act === 'open' && !ctx.canOpen(item.path)) act = null;
  if (act) view.action = { kind: act, busy: false, ...SYNC_ROW_ACTIONS[act](title, item, ctx) };
  return view;
}

// A library path in the writer's own words. ctx: { chapterName(bookId, chId),
// bookTitle(bookId) }, each null when the window does not know.
function syncPathName(p, ctx) {
  const file = String(p).split('/').pop();
  if (file === p && ctx.bookTitle(p)) return ctx.bookTitle(p);
  let m = /^([^/]+)\/chapters\/([^/]+)\.html$/.exec(p);
  if (m) return ctx.chapterName(m[1], m[2]) || file;
  m = /^([^/]+)\/book\.json$/.exec(p);
  if (m) {
    const title = ctx.bookTitle(m[1]);
    return title ? t('{title}: book details', { title }) : file;
  }
  m = /^\.neo\/marks\/(.+)\.json$/.exec(p);
  if (m) return t('Comments and marks on {name}', { name: m[1].split('/').pop().replace(/\.html$/, '') });
  // a book's own files (notes.html, darlings.json): which book, then the file
  m = /^([^/]+)\/([^/]+)$/.exec(p);
  const title = m && ctx.bookTitle(m[1]);
  if (title) return t('{title}: {file}', { title, file });
  return file.replace(/\.html$/, '');
}

// ---- announcements

// Unseen rows in `next` that `prev` did not have. The first snapshot has
// nothing to compare with, so it announces nothing.
function syncNewItems(prev, next) {
  if (!prev) return [];
  const had = new Set((prev.items || []).map((i) => i.id));
  return (next.items || []).filter((i) => !i.seen && !had.has(i.id));
}
function syncAnnouncement(items, nameOf) {
  if (items.length > 1) return t('Sync: {n} things need a look.', { n: items.length });
  const item = items[0];
  if (item.kind === 'staying') return t('Sync: some of your library is only on this computer.');
  const name = item.kind === 'backup' ? t('Server backup') : nameOf(item.path);
  const kept = item.kind === 'stale' && item.keptPath;
  return kept ? t('Sync: {name} needs a look. Your version is kept aside.', { name }) : t('Sync: {name} needs a look.', { name });
}
// The toast for a row that changed the words of the chapter open on the
// page; null for a row that changes no words there.
function syncOpenChapterToast(item, name) {
  if (item.kind === 'merged') return t('{name} changed on another device while this one was offline. Your paragraphs are in it as suggestions.', { name });
  if (item.kind === 'stale' || item.kind === 'deleted-here') return t('{name} changed on another device while this one was offline. The server’s version is showing; yours is in Sync.', { name });
  return null;
}

// Try now's result line: { role: 'status' | 'alert', text }
function syncTryResult(out, before, after) {
  if (out && out.ok) {
    const still = new Set(after.pendingPaths || []);
    const sent = [...new Set(before.pendingPaths || [])].filter((p) => !still.has(p)).length;
    return { role: 'status', text: sent ? t('In sync. {n} files sent.', { n: sent }) : t('In sync.') };
  }
  const err = after.lastError || { kind: 'network', status: null };
  let text = err.kind === 'http'
    ? t('The server still answers with an error ({status}).', { status: String(err.status || '') })
    : err.kind === 'paused'
      ? t('The server’s library is still paused.')
      : err.kind === 'unreadable'
        ? t('NEO still can’t read {folder}.', { folder: syncFolderName(after) })
      : t('Still can’t reach {server}.', { server: syncServerName(after.server || before.server || '') });
  if (after.nextAttemptAt) text += ' ' + t('NEO tries again at {time}.', { time: syncClock(after.nextAttemptAt) });
  return { role: 'alert', text };
}

// Upload them's result line. sent: true, false for a list that changed meanwhile, null for a failure
function syncUploadResult(sent, after) {
  if (sent) return { role: 'status', text: after.online ? t('NEO is sending them to the server. You can keep writing.') : t('NEO sends them when it can reach the server.') };
  if (sent === false) return { role: 'alert', text: t('The list has changed, so nothing was uploaded. Look at it again, then choose Upload them.') };
  return { role: 'alert', text: t('NEO could not start the upload. Your files are still on this computer. Choose Upload them to try again.') };
}
