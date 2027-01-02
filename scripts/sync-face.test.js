'use strict';

// The sync mark's rules (app/sync-face.js), on their own: the face, the badge, what the
// popover says and how rows read. Tables A and B are the state machine of
// port-plan/plans/sync-state-design.md; each cell here is one cell there.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const root = path.join(__dirname, '..');
const NeoI18n = require('../i18n.js');
// en-GB: a 24-hour clock, so the times below read the same on every machine
NeoI18n.setLocale('en-GB', {}, JSON.parse(fs.readFileSync(path.join(root, 'locales', 'en.json'), 'utf8')));
const context = vm.createContext({ NeoI18n, t: NeoI18n.t, tk: (s) => s, Intl, Date, URL });
vm.runInContext(fs.readFileSync(path.join(root, 'app', 'sync-face.js'), 'utf8'), context);
vm.runInContext(`this.api = { SYNC_WAIT_MS, SYNC_ROW_KINDS, syncFaceOf, syncFaceDueIn, syncUnseenCount, syncMarkAwake,
  syncMarkName, syncHeader, syncWaitingLines, syncRowGroups, syncRowView, syncPathName, syncWhen, syncServerName,
  syncNewItems, syncAnnouncement, syncOpenChapterToast, syncTryResult, syncUploadResult, syncStayingText };`, context);
const api = context.api;

// a local clock time, so the test reads the same in every time zone
const NOW = new Date(2026, 11, 27, 14, 32, 0).getTime();
const iso = (ms) => new Date(ms).toISOString();
const SEC = 1000;

// A server-backed snapshot at rest: online, nothing waiting, nothing to look at.
function snap(over = {}) {
  return {
    server: 'http://library.local:8417', online: true, trying: false,
    pendingPaths: [], pendingCount: 0, oldestPendingAt: null, opsQueued: 0,
    resync: null, lastSync: iso(NOW - 60 * SEC), lastAttemptAt: iso(NOW - 60 * SEC), nextAttemptAt: iso(NOW + 30 * SEC),
    lastError: null, history: null, items: [], unseen: 0,
    ...over,
  };
}

// ---- Table A: the face, first match wins

test('face precedence: no server, then offline, then catching up, then checking, then waiting, then in sync', () => {
  const old = iso(NOW - 20 * SEC);
  const all = { server: 'http://x', online: false, resync: { running: true, checked: 1, total: null }, oldestPendingAt: old };
  assert.equal(api.syncFaceOf(snap({ ...all, server: null }), NOW), 'local');
  assert.equal(api.syncFaceOf(snap(all), NOW), 'offline');
  assert.equal(api.syncFaceOf(snap({ ...all, online: true }), NOW), 'catchup');
  assert.equal(api.syncFaceOf(snap({ ...all, online: null }), NOW), 'catchup', 'Catching up comes before Checking');
  assert.equal(api.syncFaceOf(snap({ ...all, online: null, resync: null }), NOW), 'checking');
  assert.equal(api.syncFaceOf(snap({ ...all, online: true, resync: null }), NOW), 'waiting');
  assert.equal(api.syncFaceOf(snap(), NOW), 'insync');
});

test('pages from the server not taken in yet read as Catching up, never In sync', () => {
  const s = snap({ retryPaths: ['lore/T.html'] });
  assert.equal(api.syncFaceOf(s, NOW), 'catchup');
  assert.equal(api.syncFaceOf({ ...s, online: null }, NOW), 'checking', 'Checking until the server answers');
  assert.equal(api.syncFaceOf({ ...s, online: false }, NOW), 'offline');
  assert.equal(api.syncFaceOf({ ...s, pendingPaths: ['a.html'], oldestPendingAt: iso(NOW - 20 * SEC) }, NOW), 'catchup', 'it outranks Edits waiting, as a resync does');
  assert.equal(api.syncFaceDueIn({ ...s, oldestPendingAt: iso(NOW) }, NOW), null);
  const head = api.syncHeader('catchup', snap({ retryPaths: ['lore/T.html', 'lore/U.html'] }));
  assert.equal(head.detail, '2 pages from the server have not come down yet. NEO tries again at each sync.');
  assert.equal(head.progress, null);
  assert.equal(api.syncHeader('catchup', snap({ retryPaths: ['lore/T.html'] })).detail, '1 page from the server has not come down yet. NEO tries again at each sync.');
  assert.match(api.syncHeader('catchup', snap({ retryPaths: ['lore/T.html'], resync: { running: true, checked: 1, total: null } })).detail, /^The server’s index changed/, 'a resync says its own line');
});

test('Edits waiting turns at exactly 10 seconds, by the injected clock', () => {
  const s = snap({ pendingPaths: ['b/chapters/c.html'], oldestPendingAt: iso(NOW) });
  assert.equal(api.syncFaceOf(s, NOW + api.SYNC_WAIT_MS - 1), 'insync');
  assert.equal(api.syncFaceOf(s, NOW + api.SYNC_WAIT_MS), 'waiting');
  assert.equal(api.syncFaceDueIn(s, NOW + 4 * SEC), 6 * SEC, 'the window times its own 10 seconds');
  assert.equal(api.syncFaceDueIn(s, NOW + api.SYNC_WAIT_MS), null, 'already waiting: nothing to time');
  assert.equal(api.syncFaceDueIn(snap(), NOW), null, 'nothing pending: nothing to time');
  assert.equal(api.syncFaceDueIn(snap({ online: false, oldestPendingAt: iso(NOW) }), NOW), null, 'Offline outranks the clock');
});

test('a queued librarian change counts for the 10 seconds as an edit does', () => {
  // the view folds the ops queue's oldest into oldestPendingAt
  assert.equal(api.syncFaceOf(snap({ opsQueued: 1, oldestPendingAt: iso(NOW - 11 * SEC) }), NOW), 'waiting');
});

// The events of table A, as changes to the snapshot the engine would send.
const EVENTS = {
  save: (s, now) => ({ ...s, pendingPaths: [...s.pendingPaths, 'b/chapters/new.html'], oldestPendingAt: s.oldestPendingAt || iso(now) }),
  cycleOk: (s) => ({ ...s, online: true, resync: null, pendingPaths: [], oldestPendingAt: null, lastError: null }),
  cycleFails: (s) => ({ ...s, online: false, resync: null, lastError: { kind: 'network', status: null, message: 'no network' } }),
  // a full disk or a folder that cannot be read: `online` is left as it was
  localFails: (s) => ({ ...s, resync: null, lastError: { kind: 'local', status: null, message: 'ENOSPC: no space left on device' } }),
  connect: (s) => ({ ...s, server: 'http://library.local:8417', online: null, resync: null, lastError: null }),
  disconnect: (s) => ({ ...s, server: null, online: null, resync: null, lastError: null }),
  resyncStarts: (s) => (s.server ? { ...s, online: true, resync: { running: true, checked: 0, total: null } } : s),
  tenSeconds: (s) => s,
};
const FACE_STATES = {
  local: snap({ server: null, online: null }),
  checking: snap({ online: null }),
  insync: snap(),
  waiting: snap({ pendingPaths: ['b/chapters/a.html'], oldestPendingAt: iso(NOW - 12 * SEC) }),
  offline: snap({ online: false, lastError: { kind: 'network', status: null, message: '' } }),
  catchup: snap({ resync: { running: true, checked: 40, total: null } }),
  stuck: snap({ lastError: { kind: 'local', status: null, message: 'ENOSPC: no space left on device' } }),
};
// face \ event -> the face after it (the design's table A, every cell)
const TABLE_A = {
  local: { save: 'local', cycleOk: 'local', cycleFails: 'local', connect: 'checking', disconnect: 'local', resyncStarts: 'local', tenSeconds: 'local', localFails: 'local' },
  checking: { save: 'checking', cycleOk: 'insync', cycleFails: 'offline', connect: 'checking', disconnect: 'local', resyncStarts: 'catchup', tenSeconds: 'checking', localFails: 'stuck' },
  insync: { save: 'insync', cycleOk: 'insync', cycleFails: 'offline', connect: 'checking', disconnect: 'local', resyncStarts: 'catchup', tenSeconds: 'waiting', localFails: 'stuck' },
  waiting: { save: 'waiting', cycleOk: 'insync', cycleFails: 'offline', connect: 'checking', disconnect: 'local', resyncStarts: 'catchup', tenSeconds: 'waiting', localFails: 'stuck' },
  offline: { save: 'offline', cycleOk: 'insync', cycleFails: 'offline', connect: 'checking', disconnect: 'local', resyncStarts: 'catchup', tenSeconds: 'offline', localFails: 'stuck' },
  catchup: { save: 'catchup', cycleOk: 'insync', cycleFails: 'offline', connect: 'checking', disconnect: 'local', resyncStarts: 'catchup', tenSeconds: 'catchup', localFails: 'stuck' },
  // the server may be well; a cycle stopped on this computer's own disk. It outranks Offline and Catching up
  stuck: { save: 'stuck', cycleOk: 'insync', cycleFails: 'offline', connect: 'checking', disconnect: 'local', resyncStarts: 'stuck', tenSeconds: 'stuck', localFails: 'stuck' },
};
// local only has no server: nothing runs, so a cycle event never reaches it
const NOOP_FROM_LOCAL = new Set(['cycleOk', 'cycleFails', 'localFails', 'resyncStarts']);

for (const [from, row] of Object.entries(TABLE_A)) {
  for (const [event, to] of Object.entries(row)) {
    test(`table A: ${from} + ${event} = ${to}`, () => {
      const before = FACE_STATES[from];
      assert.equal(api.syncFaceOf(before, NOW), from, 'the fixture shows its face');
      // in sync and the rows a save reaches carry a pending edit into the ten seconds
      const saved = from === 'insync' && event === 'tenSeconds' ? EVENTS.save(before, NOW) : before;
      const after = from === 'local' && NOOP_FROM_LOCAL.has(event) ? saved : EVENTS[event](saved, NOW);
      const when = event === 'tenSeconds' ? NOW + api.SYNC_WAIT_MS : NOW;
      assert.equal(api.syncFaceOf(after, when), to);
    });
  }
}

test('a send alone that goes after a failed cycle leaves the face Offline: only a whole cycle clears the error', () => {
  // the engine: the push answered, so online is true, but the server's changes were not heard and lastError stands
  const pushed = snap({ online: true, lastError: { kind: 'network', status: null, message: 'changes never left' } });
  assert.equal(api.syncFaceOf(pushed, NOW), 'offline');
});

test('table A: a cycle that leaves an edit 10 seconds old gives Edits waiting, not In sync', () => {
  const left = { ...FACE_STATES.offline, online: true, lastError: null, pendingPaths: ['b/chapters/big.html'], oldestPendingAt: iso(NOW - 15 * SEC) };
  assert.equal(api.syncFaceOf(left, NOW), 'waiting');
  const checkingLeft = { ...FACE_STATES.checking, online: true, pendingPaths: ['x.html'], oldestPendingAt: iso(NOW - 15 * SEC) };
  assert.equal(api.syncFaceOf(checkingLeft, NOW), 'waiting');
});

test('negative: saving every 2 seconds against a working server never shows Edits waiting', () => {
  // each save is acked about a second later, so the oldest pending edit is never 10 seconds old
  for (let t = 0; t < 60 * SEC; t += 2 * SEC) {
    const s = snap({ pendingPaths: ['b/chapters/c.html'], oldestPendingAt: iso(NOW + t) });
    assert.equal(api.syncFaceOf(s, NOW + t + SEC), 'insync');
  }
});

test('negative: with no server the face stays Local only whatever waits or fails', () => {
  const s = snap({ server: null, online: false, pendingPaths: ['a.html'], oldestPendingAt: iso(NOW - 3600 * SEC), resync: { running: true, checked: 0, total: null } });
  assert.equal(api.syncFaceOf(s, NOW), 'local');
});

// ---- Table B: the badge

const item = (over = {}) => ({ id: 'i1', kind: 'stale', path: 'b/chapters/c.html', at: iso(NOW - 30 * 60 * SEC), keptPath: '.neo-sync/clashes/x/b/chapters/c.html', detail: null, seen: false, ...over });

test('table B: Clear shows no badge and the mark rests; a row arriving raises it to 1 and wakes the mark', () => {
  assert.equal(api.syncUnseenCount(snap()), 0);
  assert.equal(api.syncMarkAwake('insync', 0), false);
  const one = snap({ items: [item()] });
  assert.equal(api.syncUnseenCount(one), 1);
  assert.equal(api.syncMarkAwake('insync', 1), true);
});

test('table B: Needs a look + a row arriving adds one; mark seen lowers it, to Clear at the last; mark as new raises it', () => {
  const two = snap({ items: [item({ id: 'b' }), item({ id: 'a' })] });
  assert.equal(api.syncUnseenCount(two), 2);
  const oneSeen = snap({ items: [item({ id: 'b', seen: true }), item({ id: 'a' })] });
  assert.equal(api.syncUnseenCount(oneSeen), 1);
  const allSeen = snap({ items: [item({ id: 'b', seen: true }), item({ id: 'a', seen: true })] });
  assert.equal(api.syncUnseenCount(allSeen), 0);
  assert.equal(api.syncMarkAwake('insync', 0), false, 'Clear again: the mark rests');
  const back = snap({ items: [item({ id: 'b' }), item({ id: 'a', seen: true })] });
  assert.equal(api.syncUnseenCount(back), 1);
});

test('table B: the backup recovering moves its row out of the count', () => {
  const stuck = snap({ items: [item({ id: 'bk', kind: 'backup', path: '', keptPath: null })] });
  assert.equal(api.syncUnseenCount(stuck), 1);
  assert.equal(api.syncUnseenCount(snap({ items: [] })), 0, 'the view drops the row once the server reaches its backup');
});

test('Resting-Bar-Contrast: the mark stays at full strength while Offline or Not syncing, items or not', () => {
  assert.equal(api.syncMarkAwake('offline', 0), true);
  assert.equal(api.syncMarkAwake('stuck', 0), true);
  for (const face of ['local', 'checking', 'insync', 'waiting', 'catchup']) assert.equal(api.syncMarkAwake(face, 0), false, face);
});

// ---- the mark's accessible name

test('the accessible name starts with the visible word and adds files waiting and rows to look at', () => {
  const names = {
    local: 'Sync: local only.', checking: 'Sync: checking.', insync: 'Sync: in sync.',
    waiting: 'Sync: edits waiting.', offline: 'Sync: offline.', catchup: 'Sync: catching up.', stuck: 'Sync: not syncing.',
  };
  for (const [face, name] of Object.entries(names)) assert.equal(api.syncMarkName(face, snap(), 0), name);
  const waiting = snap({ pendingPaths: ['a.html', 'b.html', 'c.html'] });
  assert.equal(api.syncMarkName('offline', waiting, 1), 'Sync: offline. 3 files waiting on this computer. 1 needs a look.');
  assert.equal(api.syncMarkName('local', snap({ pendingPaths: ['a.html'] }), 2), 'Sync: local only. 1 file waiting on this computer. 2 need a look.');
  assert.equal(api.syncMarkName('insync', waiting, 0), 'Sync: in sync.', 'files waiting are named only where the face says they wait');
  assert.equal(api.syncMarkName('stuck', waiting, 0), 'Sync: not syncing. 3 files waiting on this computer.');
});

// ---- the popover

// Rule: a folder NEO can't read is named wherever the writer is told that sync has stopped, under the face
// that says the fix is on this computer, and a later error of the server wins.
test('Not syncing names the folder that cannot be read, also after Try now', () => {
  const s = snap({ online: false, waitsFor: 'writing/old', lastError: { kind: 'unreadable', status: null, message: 'x' } });
  const said = (v) => api.syncHeader(api.syncFaceOf(v, NOW), v);
  assert.equal(api.syncFaceOf(s, NOW), 'stuck');
  assert.equal(said(s).detail, 'NEO can’t read writing/old on this computer, so it has stopped syncing. Your edits are saved here. Give NEO access to that folder, or move it out of the library, then choose Try now.');
  assert.match(said({ ...s, waitsFor: '' }).detail, /^NEO can’t read your library folder on this computer/);
  assert.match(said({ ...s, lastError: { kind: 'network', status: null, message: '' } }).detail, /^NEO can’t reach /);
  assert.match(said({ ...s, lastError: { kind: 'local', status: null, message: 'EIO' } }).detail, /^NEO could not read or write its files on this computer \(EIO\)/);
  assert.deepEqual({ ...api.syncTryResult({ ok: false }, s, { ...s, nextAttemptAt: null }) }, { role: 'alert', text: 'NEO still can’t read writing/old.' });
});

test('the header per face: title, the line under it, the times and the one button', () => {
  const local = api.syncHeader('local', snap({ server: null }));
  assert.equal(local.title, 'Local only');
  assert.equal(local.action, 'connect');
  const checking = api.syncHeader('checking', snap());
  assert.equal(checking.detail, 'Connecting to library.local:8417.');
  assert.equal(checking.action, null);
  const insync = api.syncHeader('insync', snap({ lastSync: iso(new Date(2026, 11, 27, 14, 31).getTime()) }));
  assert.equal(insync.times, 'Last checked 14:31');
  assert.equal(api.syncHeader('waiting', snap({ lastSync: iso(new Date(2026, 11, 27, 14, 31).getTime()) })).times, 'Last in sync 14:31');
  const off = snap({ online: false, lastSync: iso(new Date(2026, 11, 27, 14, 2).getTime()), nextAttemptAt: iso(new Date(2026, 11, 27, 14, 33).getTime()), lastError: { kind: 'network', status: null, message: '' } });
  const offline = api.syncHeader('offline', off);
  assert.equal(offline.detail, 'NEO can’t reach library.local:8417. Your edits are saved on this computer and go to the server when it can.');
  assert.equal(offline.times, 'Last in sync 14:02 · next try 14:33');
  assert.equal(offline.action, 'try');
  assert.match(api.syncHeader('offline', { ...off, lastError: { kind: 'http', status: 503, message: '' } }).detail, /^The server at library\.local:8417 answered with an error \(503\)\./);
  const unknown = api.syncHeader('offline', { ...off, lastError: { kind: 'http', status: 401, message: '' } });
  assert.match(unknown.detail, /^The server at library\.local:8417 does not know this computer\..*a code/);
  assert.equal(unknown.action, 'connect', 'trying again does not help, and a code does');
  assert.match(api.syncHeader('offline', { ...off, lastError: { kind: 'paused', status: 503, message: '' } }).detail, /^The server has paused its library/);
  assert.equal(api.syncHeader('offline', { ...off, lastSync: null }).times, 'Next try 14:33', 'never in sync yet');
});

test('Not syncing names the error here, offers Try now, and speaks of space only for a full disk', () => {
  const full = api.syncHeader('stuck', snap({ lastError: { kind: 'local', status: null, message: 'ENOSPC: no space left on device' } }));
  assert.equal(full.title, 'Not syncing');
  assert.equal(full.detail, 'NEO could not write on this computer (ENOSPC: no space left on device). Your edits are kept in memory and on disk where they fit. Free some space or fix the folder, then choose Try now.');
  assert.equal(full.action, 'try');
  const io = api.syncHeader('stuck', snap({ lastError: { kind: 'local', status: null, message: 'lore could not be read here: EIO' } }));
  assert.equal(io.detail, 'NEO could not read or write its files on this computer (lore could not be read here: EIO). Your edits are kept where they could be saved. Fix the file or folder, then choose Try now.');
  assert.equal(io.action, 'try');
});

test('Catching up shows its progress, with a bar only when the total is known', () => {
  const unknown = api.syncHeader('catchup', snap({ resync: { running: true, checked: 412, total: null } }));
  assert.equal(unknown.progress.label, '412 files checked so far');
  assert.equal(unknown.progress.total, null);
  const known = api.syncHeader('catchup', snap({ resync: { running: true, checked: 412, total: 1380 } }));
  assert.equal(known.progress.label, '412 of 1,380 files checked');
  assert.equal(known.progress.value, 412);
  assert.equal(known.progress.total, 1380);
});

test('Waiting to send: names, at most 5, then "and N more", then the librarian changes, and no file twice', () => {
  const nameOf = (p) => p.replace(/\.html$/, '');
  const s = snap({ pendingPaths: ['a.html', 'b.html', 'a.html', 'c.html', 'd.html', 'e.html', 'f.html', 'g.html'], opsQueued: 2 });
  assert.deepEqual([...api.syncWaitingLines(s, nameOf)], ['a', 'b', 'c', 'd', 'e', 'and 2 more', '2 librarian changes']);
  assert.deepEqual([...api.syncWaitingLines(snap({ opsQueued: 1 }), nameOf)], ['1 librarian change']);
  assert.deepEqual([...api.syncWaitingLines(snap(), nameOf)], []);
});

test('rows: unseen oldest first, so a new one joins the end; Earlier holds the last 20 seen', () => {
  const items = [];
  for (let i = 0; i < 25; i++) items.push(item({ id: 's' + i, at: iso(NOW - (100 - i) * 60 * SEC), seen: true }));
  items.push(item({ id: 'u-old', at: iso(NOW - 50 * SEC) }), item({ id: 'u-new', at: iso(NOW - 10 * SEC) }));
  items.sort((a, b) => (a.at < b.at ? 1 : -1)); // the view sends newest first
  const g = api.syncRowGroups(snap({ items }));
  assert.deepEqual(g.unseen.map((i) => i.id), ['u-old', 'u-new']);
  assert.equal(g.earlier.length, 20);
  assert.equal(g.earlier.at(-1).id, 's24', 'the most recent seen rows, oldest of them first');
  assert.equal(g.seenTotal, 25);
});

test('rows are data-driven by kind: each kind names its sentence and its action', () => {
  const ctx = { now: NOW, nameOf: (p) => (p ? 'Gull Rock' : ''), canOpen: () => true, missing: new Set() };
  const stale = api.syncRowView(item(), ctx);
  assert.equal(stale.title, 'Gull Rock');
  assert.equal(stale.sentence, 'Changed on another device too. The server’s version is in place; yours is kept aside.');
  assert.equal(stale.action.kind, 'show');
  assert.equal(stale.action.label, 'Show your version');
  assert.equal(stale.action.aria, 'Show your version of Gull Rock');
  assert.equal(stale.when, 'Today 14:02');
  const gone = api.syncRowView(item(), { ...ctx, missing: new Set(['i1']) });
  assert.equal(gone.sentence, 'The kept copy is no longer on this computer.');
  assert.equal(gone.action, null, 'with the kept copy gone, its action goes');
  const back = api.syncRowView(item({ kind: 'deleted-here', keptPath: null }), ctx);
  assert.equal(back.action.kind, 'open');
  assert.equal(back.action.label, 'Open chapter');
  assert.equal(api.syncRowView(item({ kind: 'deleted-here', path: 'wiki/Harbour.html', keptPath: null }), ctx).action.label, 'Open page');
  assert.equal(api.syncRowView(item({ kind: 'deleted-here', keptPath: null }), { ...ctx, canOpen: () => false }).action, null, 'a chapter of a book not open has nothing to open');
  const merged = api.syncRowView(item({ kind: 'merged', keptPath: null }), ctx);
  assert.equal(merged.sentence, 'Changed on another device too. Your paragraphs are in the chapter as suggestions.');
  assert.match(api.syncRowView(item({ kind: 'merged', path: 'b/book.json', keptPath: null }), ctx).sentence, /server’s is kept\.$/);
  assert.match(api.syncRowView(item({ kind: 'refused', detail: '413 too_large', keptPath: null }), ctx).sentence, /^Too large for the server\./);
  assert.match(api.syncRowView(item({ kind: 'refused', detail: '409 case_clash', keptPath: null }), ctx).sentence, /only in capitals/);
  assert.match(api.syncRowView(item({ kind: 'refused', detail: '400 bad_path', keptPath: null }), ctx).sentence, /does not take a file with this name/);
  const backup = api.syncRowView(item({ kind: 'backup', path: '', keptPath: null, at: iso(NOW - 5 * 3600 * SEC), detail: 'push failed' }), ctx);
  assert.equal(backup.title, 'Server backup');
  assert.equal(backup.when, 'For 5 hours');
  assert.equal(backup.action.kind, 'copy');
  for (const kind of ['stale', 'deleted-here', 'refused', 'merged', 'backup']) assert.ok(api.SYNC_ROW_KINDS[kind], kind);
});

test('files the server does not serve are one row: how many, then up to five names', () => {
  const ctx = { now: NOW, nameOf: (p) => p.split('/').pop().replace(/\.html$/, ''), canOpen: () => true, missing: new Set() };
  const paths = ['diary/a.html', 'diary/b.html', 'diary/c.html', 'diary/d.html', 'diary/e.html', 'diary/f.html', 'diary/g.html'];
  const row = api.syncRowView(item({ kind: 'not-served', path: '', paths, keptPath: null }), ctx);
  assert.equal(row.title, 'Not in the server’s folders');
  assert.equal(row.sentence, '7 files are in folders the server does not serve, so they stay on this computer only: a, b, c, d, e and 2 more.');
  assert.equal(row.action, null);
  assert.deepEqual({ ...row.more }, { label: 'Show all 7', aria: 'Show all 7 that the server does not serve' });
  const one = api.syncRowView(item({ kind: 'not-served', path: '', paths: ['diary/Mine.html'], keptPath: null }), ctx);
  assert.equal(one.sentence, '1 file is in a folder the server does not serve, so it stays on this computer only: Mine.');
  assert.equal(one.more, null, 'the row names it all');
  assert.equal(api.syncAnnouncement([item({ kind: 'not-served', path: '', paths: ['diary/Mine.html'], keptPath: null })], ctx.nameOf), 'Sync: Not in the server’s folders needs a look.');
});

// Rule: the row to upload from is drawn however many seen ones are newer; it has no time, so it counts as the oldest.
test('what stays is drawn among Earlier past the 20 newest', () => {
  const seen = Array.from({ length: 30 }, (_, i) => ({ ...item({ id: `s${i}` }), seen: true }));
  const staying = { ...item({ id: 'stays', kind: 'staying', path: '', at: '' }), seen: true };
  const { earlier, seenTotal } = api.syncRowGroups(snap({ items: [...seen, staying] }));
  assert.deepEqual([earlier.length, earlier[0].id, earlier[1].id, earlier.at(-1).id, seenTotal], [21, 'stays', 's19', 's0', 31]);
  assert.deepEqual([...api.syncRowGroups(snap({ items: [...seen.slice(0, 3), staying] })).earlier].map((i) => i.id), ['stays', 's2', 's1', 's0'], 'once');
});

test('a kind the window does not know yet still draws a row, by its file name', () => {
  const ctx = { now: NOW, nameOf: () => 'Gull Rock', canOpen: () => true, missing: new Set() };
  const row = api.syncRowView(item({ kind: 'something-new', keptPath: null }), ctx);
  assert.equal(row.title, 'Gull Rock');
  assert.equal(row.action, null);
});

test('times read Today, Yesterday or a date', () => {
  assert.equal(api.syncWhen(iso(new Date(2026, 11, 27, 13, 58).getTime()), NOW), 'Today 13:58');
  assert.equal(api.syncWhen(iso(new Date(2026, 11, 26, 17, 40).getTime()), NOW), 'Yesterday 17:40');
  assert.match(api.syncWhen(iso(new Date(2026, 11, 20, 9, 5).getTime()), NOW), /^20 Dec 9:05$/);
});

test('file names in the writer\'s own words', () => {
  const ctx = {
    chapterName: (b, c) => (b === 'book-1' && c === 'ch3' ? 'Chapter 3: Low Water' : null),
    bookTitle: (b) => (b === 'book-1' ? 'The Salt Road' : null),
  };
  assert.equal(api.syncPathName('book-1/chapters/ch3.html', ctx), 'Chapter 3: Low Water');
  assert.equal(api.syncPathName('book-1/book.json', ctx), 'The Salt Road: book details');
  assert.equal(api.syncPathName('wiki/Harbour.html', ctx), 'Harbour');
  assert.equal(api.syncPathName('.neo/marks/wiki/Harbour.html.json', ctx), 'Comments and marks on Harbour');
  assert.equal(api.syncPathName('book-2/chapters/ch9.html', ctx), 'ch9.html', 'a chapter of another book: its file name');
  assert.equal(api.syncPathName('book-1/notes.html', ctx), 'The Salt Road: notes.html', 'another file of a known book: the book, then the file');
  assert.equal(api.syncPathName('book-2/darlings.json', ctx), 'darlings.json');
  assert.equal(api.syncPathName('art/Map of the coast.png', ctx), 'Map of the coast.png');
  assert.equal(api.syncServerName('http://library.local:8417'), 'library.local:8417');
  assert.equal(api.syncServerName('not a url'), 'not a url');
});

test('announcements: only new rows, one message for a batch, and the open chapter gets the toast instead', () => {
  const prev = snap({ items: [item({ id: 'old' })] });
  const next = snap({ items: [item({ id: 'new2' }), item({ id: 'new1' }), item({ id: 'old' }), item({ id: 'seen', seen: true })] });
  assert.deepEqual(api.syncNewItems(prev, next).map((i) => i.id), ['new2', 'new1']);
  assert.deepEqual([...api.syncNewItems(null, next)], [], 'the first snapshot announces nothing');
  const nameOf = () => 'Gull Rock';
  assert.equal(api.syncAnnouncement([item()], nameOf), 'Sync: Gull Rock needs a look. Your version is kept aside.');
  assert.equal(api.syncAnnouncement([item({ kind: 'deleted-here', keptPath: null })], nameOf), 'Sync: Gull Rock needs a look.');
  assert.equal(api.syncAnnouncement([item(), item(), item()], nameOf), 'Sync: 3 things need a look.');
  assert.equal(api.syncOpenChapterToast(item({ kind: 'merged' }), 'Chapter 3'), 'Chapter 3 changed on another device while this one was offline. Your paragraphs are in it as suggestions.');
  assert.equal(api.syncOpenChapterToast(item(), 'Chapter 3'), 'Chapter 3 changed on another device while this one was offline. The server’s version is showing; yours is in Sync.');
  assert.equal(api.syncOpenChapterToast(item({ kind: 'refused' }), 'Chapter 3'), null, 'a refusal changes no words on the page');
});

test('Try now\'s result: status with the files sent, or an alert naming when NEO tries again', () => {
  const before = snap({ online: false, pendingPaths: ['a.html', 'b.html', 'c.html'] });
  const ok = api.syncTryResult({ ok: true, reason: null }, before, snap());
  assert.deepEqual({ ...ok }, { role: 'status', text: 'In sync. 3 files sent.' });
  assert.equal(api.syncTryResult({ ok: true, reason: null }, snap(), snap()).text, 'In sync.');
  const at = iso(new Date(2026, 11, 27, 14, 34).getTime());
  const net = api.syncTryResult({ ok: false, reason: 'network' }, before, { ...before, nextAttemptAt: at, lastError: { kind: 'network', status: null, message: '' } });
  assert.deepEqual({ ...net }, { role: 'alert', text: 'Still can’t reach library.local:8417. NEO tries again at 14:34.' });
  const http = api.syncTryResult({ ok: false, reason: 'http' }, before, { ...before, nextAttemptAt: at, lastError: { kind: 'http', status: 503, message: '' } });
  assert.equal(http.text, 'The server still answers with an error (503). NEO tries again at 14:34.');
  assert.equal(api.syncTryResult({ ok: false, reason: 'x' }, before, { ...before, nextAttemptAt: null }).text, 'Still can’t reach library.local:8417.');
  // In sync only when the face says so after the try
  const left = snap({ pendingPaths: ['b.html'], oldestPendingAt: iso(NOW - 2 * SEC) });
  assert.deepEqual({ ...api.syncTryResult({ ok: true, reason: null }, before, left, NOW) }, { role: 'status', text: '2 files sent. 1 file still waiting.' });
  assert.equal(api.syncTryResult({ ok: true, reason: null }, left, left, NOW).text, '1 file still waiting.', 'a send that is still failing, though the server answered');
  assert.equal(api.syncTryResult({ ok: true, reason: null }, snap(), snap({ opsQueued: 2 }), NOW).text, '2 librarian changes still waiting.');
  assert.equal(api.syncTryResult({ ok: true, reason: null }, snap(), snap({ retryPaths: ['lore/T.html'] }), NOW).text, '1 page from the server has not come down yet. NEO tries again at each sync.');
  const local = api.syncTryResult({ ok: false, reason: 'x' }, before, { ...before, nextAttemptAt: at, lastError: { kind: 'local', status: null, message: 'ENOSPC: no space left on device' } });
  assert.equal(local.text, 'NEO still cannot read or write its files on this computer (ENOSPC: no space left on device). NEO tries again at 14:34.');
});

// ---- what is only on this computer
const counts = (over = {}) => ({ books: 0, notes: 0, files: 0, bookParts: 0, noteParts: 0, named: [], more: 0, ...over });
const staying = (over) => item({ id: 's1', kind: 'staying', path: '', at: '', keptPath: null, staying: counts(over) });
const titles = { chapterName: () => null, bookTitle: (id) => (id === 'book-a' ? 'Gull Rock' : null) };

test('Only on this computer says how much there is, names the first few, and offers to upload them', () => {
  const ctx = { now: NOW, nameOf: (p) => api.syncPathName(p, titles), canOpen: () => true, missing: new Set() };
  const view = api.syncRowView(staying({ books: 1, notes: 12, noteParts: 2, named: [{ path: 'book-a', part: false }, { path: 'lore/Harbour.html', part: false }, { path: 'lore/Tide.html', part: true }], more: 12 }), ctx);
  assert.equal(view.title, 'Only on this computer');
  assert.equal(view.sentence, 'Not on the server: 1 book, 12 notes and the comments on 2 notes. The server already had files when this computer first connected, so NEO did not upload these.');
  assert.deepEqual([...view.lines], ['Gull Rock', 'Harbour', 'Comments on Tide', 'and 12 more']);
  assert.equal(view.when, '');
  assert.deepEqual({ ...view.more }, { label: 'Show all 15', aria: 'Show all 15 that are only on this computer' });
  assert.equal(api.syncRowView(staying({ books: 1, named: [{ path: 'book-a', part: false }] }), ctx).more, null, 'all named already');
  assert.equal(api.syncStayingText([{ path: 'book-a' }, { path: 'lore/Tide.html' }, { path: 'old/Tide.html', part: true }, { path: '.neo' }], ctx.nameOf), 'Gull Rock\nlore/Tide\nComments on old/Tide\nNEO’s own records');
  assert.deepEqual([view.action.kind, view.action.label, view.action.busy], ['upload', 'Upload them', false]);
  const busy = api.syncRowView(staying({ books: 1 }), { ...ctx, uploading: true }).action;
  assert.deepEqual([busy.label, busy.busy], ['Uploading…', true]);
  assert.match(api.syncRowView(staying({ noteParts: 1 }), ctx).sentence, /^Not on the server: the comments on 1 note\. /);
  assert.match(api.syncRowView(staying({ bookParts: 1, files: 1 }), ctx).sentence, /^Not on the server: 1 other file and parts of 1 book\. /);
  assert.deepEqual([...api.syncRowView(staying({ bookParts: 1, named: [{ path: 'book-a', part: true }] }), ctx).lines], ['Parts of Gull Rock']);
  assert.equal(api.syncAnnouncement([staying({ books: 1 })], ctx.nameOf), 'Sync: some of your library is only on this computer.');
});

test('an upload that was asked for says when it goes; one that was not says that nothing was sent', () => {
  assert.deepEqual({ ...api.syncUploadResult(true, snap()) }, { role: 'status', text: 'NEO is sending them to the server. You can keep writing.' });
  assert.deepEqual({ ...api.syncUploadResult(true, snap({ online: false })) }, { role: 'status', text: 'NEO sends them when it can reach the server.' });
  assert.match(api.syncUploadResult(false, snap()).text, /nothing was uploaded/);
  assert.match(api.syncUploadResult(null, snap()).text, /still on this computer/);
  for (const sent of [false, null]) assert.equal(api.syncUploadResult(sent, snap()).role, 'alert');
});
