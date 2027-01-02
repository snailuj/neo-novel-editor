'use strict';

/* ================================================================== */
/*  STRUCTURAL UNDO                                                    */
/*  Typing has the native ⌘Z. This covers the big moves — chapter      */
/*  deletes, replace-all, darlings — with snapshots of the whole       */
/*  structure.                                                         */
/* ================================================================== */

let undoStack = [];
let redoStack = []; // what structural undos took back, newest last

// remember where the caret is — paragraph number plus offset within that
// paragraph, so even a caret in an EMPTY paragraph has an exact address
function captureCaret() {
  try {
    const sel = window.getSelection();
    if (!sel.rangeCount || currentTab !== 'manuscript') return null;
    const r = sel.getRangeAt(0);
    let el = r.startContainer;
    if (el.nodeType === Node.TEXT_NODE) el = el.parentElement;
    const bodyEl = el && el.closest ? el.closest('.chapter-body') : null;
    if (!bodyEl) return null;
    const blk = el.closest('p');
    const ps = [...bodyEl.querySelectorAll('p')];
    let off = 0;
    if (blk) {
      const pre = document.createRange();
      pre.selectNodeContents(blk);
      pre.setEnd(r.startContainer, r.startOffset);
      off = pre.toString().length;
    }
    return {
      chId: bodyEl.closest('.chapter').dataset.id,
      pIdx: blk ? ps.indexOf(blk) : 0, // container-level caret: treat as chapter start
      off,
      scroll: $('#paper-scroll').scrollTop
    };
  } catch { return null; }
}

function restoreCaret(caret) {
  if (!caret) return;
  const bodyEl = document.querySelector(`.chapter[data-id="${caret.chId}"] .chapter-body`);
  if (!bodyEl) return;
  bodyEl.focus({ preventScroll: true });
  const sel = window.getSelection();
  const finish = () => {
    currentChapterId = caret.chId;
    if (typeof caret.scroll === 'number') $('#paper-scroll').scrollTop = caret.scroll;
  };
  const ps = [...bodyEl.querySelectorAll('p')];
  const blk = ps[caret.pIdx] || ps[ps.length - 1];
  if (!blk) { finish(); return; }
  const w = document.createTreeWalker(blk, NodeFilter.SHOW_TEXT);
  let pos = 0, n;
  while ((n = w.nextNode())) {
    if (caret.off <= pos + n.data.length) {
      const r = document.createRange();
      r.setStart(n, caret.off - pos);
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
      finish();
      return;
    }
    pos += n.data.length;
  }
  // empty paragraph, or offset past its end
  const r = document.createRange();
  r.selectNodeContents(blk);
  r.collapse(caret.off === 0);
  sel.removeAllRanges();
  sel.addRange(r);
  finish();
}

// Back where the writer left off, on this device or the other one: the caret
// at its letter, a third of the way down the window. A position from an
// older NEO (the scroll alone) gets the scroll.
function resumePosition(pos) {
  if (!book || !pos || !book.chapterOrder.includes(pos.chapterId)) return false;
  const body = document.querySelector(`.chapter[data-id="${pos.chapterId}"] .chapter-body`);
  if (!body) return false;
  const sc = $('#paper-scroll');
  if (typeof pos.pIdx !== 'number' || !body.isContentEditable) {
    currentChapterId = pos.chapterId;
    sc.scrollTop = pos.scroll || 0;
  } else {
    restoreCaret({ chId: pos.chapterId, pIdx: pos.pIdx, off: pos.off || 0 });
    const sel = window.getSelection();
    if (sel.rangeCount) {
      const r = sel.getRangeAt(0).cloneRange();
      let rect = r.getBoundingClientRect();
      if (!rect.height) {
        const node = r.startContainer.nodeType === Node.ELEMENT_NODE ? r.startContainer : r.startContainer.parentElement;
        if (node) rect = node.getBoundingClientRect();
      }
      sc.scrollTop += rect.top - sc.getBoundingClientRect().top - sc.clientHeight / 3;
    }
  }
  highlightNav();
  updateCounters();
  return true;
}

// When this device last did something to the page: a key, or a tap or click
// in the manuscript. A newer spot from the other device moves the caret only
// if it is newer than that (a scroll or a glance doesn't count).
let lastHereActivity = 0;
document.addEventListener('keydown', () => { lastHereActivity = Date.now(); }, true);
document.addEventListener('pointerdown', (e) => {
  if (e.target && e.target.closest && e.target.closest('#chapters')) lastHereActivity = Date.now();
}, true);

// The engine's undo history must never replay against a document NEO has
// rearranged by hand — clear it whenever such a rearrangement happens.
function resetNativeUndo() {
  const caret = captureCaret();
  if (!caret) return;
  const bodyEl = document.querySelector(`.chapter[data-id="${caret.chId}"] .chapter-body`);
  if (!bodyEl) return;
  bodyEl.contentEditable = 'false';
  bodyEl.contentEditable = 'true';
  // a plugin's held chapter stays one the writer cannot type in (plugins.js)
  if (window.NeoPlugins && NeoPlugins.held(caret.chId)) bodyEl.contentEditable = 'false';
  restoreCaret(caret);
}

// Until a step's chapters are saved, the entries it takes out of Darlings stay in the list, so that
// every write of it meanwhile holds them. A step begun in between is taken without them.
let darlingsGoing = new Set();
const darlingsStaying = () => JSON.parse(JSON.stringify(darlings.filter((d) => !darlingsGoing.has(sidecarKey(d)))));
// The state right after a structural action, taken just before the first
// edit that follows it (or the next action): undoing the action later puts
// back only what the action changed, never over words typed since.
function sealUndo(snap) {
  if (!snap || snap.after) return;
  snap.after = { chapterHTML: { ...chapterHTML }, darlings: darlingsStaying(), stickies: JSON.parse(JSON.stringify(stickies)) };
}
function sealUndoOnEdit() {
  const top = undoStack[undoStack.length - 1];
  if (top && top.armed) sealUndo(top);
}
// how many actions ⌘Z can take back, one after another
const UNDO_DEPTH = 50;
// the book's structure as it stands: what an undo puts back (and what a redo
// is, taken at the moment of the undo)
function captureStructure(label, opts) {
  return {
    armed: false, // the action's own edits, in this same moment, don't seal it
    label,
    rejoin: !!(opts && opts.rejoin),
    outlineFocus: (opts && opts.outlineFocus) || null, // the outline line to return to
    caret: captureCaret(),
    chapterOrder: [...book.chapterOrder],
    chapterKinds: { ...(book.chapterKinds || {}) },
    chapterHTML: { ...chapterHTML },
    chapterTitles: { ...(book.chapterTitles || {}) },
    chapterNotes: { ...(book.chapterNotes || {}) },
    sectionNotes: JSON.parse(JSON.stringify(book.sectionNotes || {})),
    looseCards: JSON.parse(JSON.stringify(book.looseCards || [])),
    sceneNotes: { ...(book.sceneNotes || {}) },
    darlings: darlingsStaying(),
    stickies: JSON.parse(JSON.stringify(stickies))
  };
}
function snapshotStructure(label, opts) {
  if (!book) return;
  maybeDailySnapshot();
  sealUndo(undoStack[undoStack.length - 1]);
  const snap = captureStructure(label, opts);
  undoStack.push(snap);
  redoStack = []; // a new action: what was undone before it can't come back over it
  setTimeout(() => { snap.armed = true; }, 30);
  if (undoStack.length > UNDO_DEPTH) undoStack.shift();
  return snap;
}

// Says whether the writer has left the book that is open now, or opened it again, since
function leftSince() {
  const bookId = book && book.id;
  const opened = booksOpened;
  return () => !book || book.id !== bookId || booksOpened !== opened;
}
// Counts the undos and redos asked for. An action still waiting on the disk asks its watch before
// it goes on: it must not finish what the writer is taking back, nor carry on into a book that has
// been closed, or opened again since. (The undo itself looks at the disk first: it comes later.)
let undoCount = 0;
function undoWatch() {
  const left = leftSince();
  const at = undoCount;
  return () => left() || undoCount !== at;
}

// The other device's words are in the book now. What was done here before them is not taken back
// over them, nor put back: undo starts afresh from here.
function undoAfresh() {
  undoStack = [];
  redoStack = [];
  if (breakRun > 0) { breakRun = 0; resetNativeUndo(); } // ⌘Z in the text would reach the engine, which never saw that change
}

// A list (comments, Darlings) that came in from the other device. What it added or took out there is
// so in every step here too, as if it had always been, so an undo leaves it alone. (The other
// device also sets a page aside by itself when a chapter gets shorter; that must not end the undo.)
// An entry changed there has words an undo could put back the old way: undo starts afresh.
function undoTakesInList(name, was, now) {
  const before = new Map(was.map((e) => [sidecarKey(e), JSON.stringify(e)]));
  if (now.some((e) => before.has(sidecarKey(e)) && before.get(sidecarKey(e)) !== JSON.stringify(e))) { undoAfresh(); return; }
  for (const snap of [...undoStack, ...redoStack]) {
    snap[name] = mergeSidecar(was, snap[name], now, name === 'darlings');
    if (snap.after) snap.after[name] = mergeSidecar(was, snap.after[name], now, name === 'darlings');
  }
}

// One undo or redo at a time: each is decided on the book the one before it left. A book opened
// since has turns of its own, as a save of the last one may never answer.
let undoTurn = Promise.resolve();
let turnsOf = 0; // the opening those turns belong to (booksOpened)
function inUndoTurn(redo, own) {
  const step = (redo ? redoStack : undoStack).at(-1);
  if (book && step && (!own || own === step)) undoCount++;
  if (turnsOf !== booksOpened) { turnsOf = booksOpened; undoTurn = Promise.resolve(); }
  const left = leftSince();
  undoTurn = undoTurn.then(() => takeBack(redo, own, left)).catch((err) => {
    console.error(err);
    window.neo.logError((redo ? 'redo: ' : 'undo: ') + (err && err.stack || err));
    return false;
  });
  return undoTurn;
}
// Both resolve to whether the book was changed. `own` is for an action that takes itself back: that
// one and no other, with no look at the disk first.
const structuralUndo = (own) => inUndoTurn(false, own);
// Redo of an undo made outside the engine's own history: the state the undo
// left is put back the way an undo puts one back, so it can be undone again
const structuralRedo = () => inUndoTurn(true);

const sidecarKey = (e) => (e && e.id) || JSON.stringify(e);

// Puts entries at the top of Darlings and says whether the disk took them; if not, they come out again
async function putInDarlings(bookId, entries) {
  const key = bookId + '/darlings';
  const left = leftSince();
  const waiting = !!sidecarPending[key];
  darlings = [...entries, ...darlings];
  const write = writeSidecar(bookId, 'darlings', darlings);
  const job = sidecarPending[key];
  try {
    await write;
    return true;
  } catch { // logged by runSidecar, which kept a copy in Unsaved with these entries in it
    if (!left()) darlings = darlings.filter((d) => !entries.includes(d));
    if (sidecarPending[key] !== job) {
      // written again meanwhile, with them: the list goes out once more
      if (!left()) writeSidecar(bookId, 'darlings', darlings).catch(() => {});
    } else if (waiting) {
      // what was refused before still waits, and has its copy
      const data = left() ? job.data.filter((d) => !entries.includes(d)) : darlings;
      sidecarPending[key] = { ...job, data };
      keepOneList(bookId, 'darlings', data);
    } else {
      delete sidecarPending[key];
      dropCopy(key);
    }
    return false;
  }
}

// Footnotes written since the action in a chapter it changed, and in no chapter
// as the undo leaves them. A note's words sit on its number, where a look at the
// chapter's text, or at the chapter in Darlings, doesn't show them.
function footnotesUndone(after, restored) {
  const there = new Set(Object.values(restored).flatMap(footnotesIn));
  return Object.keys(chapterHTML)
    .filter((chId) => chapterHTML[chId] !== after.chapterHTML[chId])
    .flatMap((chId) => footnotesIn(chapterHTML[chId]).filter((note) => !there.has(note)).map((note) => ({ chId, note })));
}

// The sticky notes as they stand, and with them those that went with a chapter this undo
// puts back: the delete took them out, not the writer, however late it was
function stickiesNow(snap) {
  const back = Object.entries(snap.goneStickies || {})
    .filter(([chId]) => chapterHTML[chId] === undefined && snap.chapterHTML[chId] !== undefined)
    .flatMap(([, notes]) => notes);
  return [...stickies, ...back.filter((n) => !stickies.some((s) => s.id === n.id))];
}

// The sticky notes as they were before the action, but with the words written in
// them since: the undo puts a note back in its chapter, not back to its old words
function stickiesTyped(after, back, current) {
  const text = (list, id) => (list.find((s) => s.id === id) || {}).text;
  return back.map((s) => {
    const now = text(current, s.id);
    const was = text(after, s.id);
    return now !== undefined && was !== undefined && now !== was ? { ...s, text: now } : s;
  });
}

// Chapter by chapter: one the action changed and nothing touched since goes back; one only typed in
// since keeps its words; one both changed goes back too, and the words written into it since go to
// Darlings, so the undo never takes away writing that came after it.
function planTakeBack(snap) {
  const chapters = { ...snap.chapterHTML };
  const displaced = [];
  const was = snap.after.chapterHTML;
  const textOf = (h) => String(h || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').trim();
  // (a chapter deleted since counts with the words it had as it went)
  for (const [chId, cur] of Object.entries({ ...snap.gone, ...chapterHTML })) {
    if (cur === undefined || cur === was[chId]) continue;
    if (snap.chapterHTML[chId] !== undefined && snap.chapterHTML[chId] === was[chId]) chapters[chId] = cur; // the action left this chapter alone
    else if (textOf(cur) && wordsBeyond(cur, chapters[chId] || '')) displaced.push({ chId, html: cur });
  }
  // lists likewise: what the action changed goes back, anything added or
  // removed since stays that way (the displaced text included)
  const list = mergeSidecar(snap.after.darlings, snap.darlings, darlings, true);
  return { chapters, displaced, notes: footnotesUndone(snap.after, chapters), darlings: list };
}

function chapterDarling(snap, chId, html) {
  const holder = document.createElement('div');
  holder.innerHTML = html;
  return {
    id: 'd-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    html,
    text: [...holder.children].map((p) => p.textContent).join('\n\n').slice(0, 2000),
    chapterId: chId,
    chapterLabel: (book.chapterTitles || {})[chId] || t('Chapter {n}', { n: Math.max(1, snap.chapterOrder.indexOf(chId) + 1) }),
    date: new Date().toISOString()
  };
}
// an undo that sets writing aside says where it went (#377): a chapter that
// went back looks, to the writer, like words that vanished
const tellAside = () => toast(t('Words you wrote since went to Darlings, so nothing is lost'), 8000);

// The step's plan, once every word it takes off the page, and every entry it brings back, is in
// Darlings on disk. null when the disk refuses them or the step is no longer the one to take back.
async function planOnceSafe(bookId, snap, isNext) {
  const aside = new Set(); // what is in Darlings now, by chapter and words
  const put = new Set(); // those entries, and the ones the action took out of Darlings
  const fresh = (key) => !aside.has(key) && !!aside.add(key);
  for (;;) { // again after each save: the writer may have typed meanwhile
    if (!isNext()) return null;
    sealUndo(snap); // nothing typed since: the state now is the action's own
    const plan = planTakeBack(snap);
    const here = new Set(darlings.map(sidecarKey));
    const entries = [
      ...plan.displaced.filter(({ chId, html }) => fresh(chId + '\n' + html)).map(({ chId, html }) => chapterDarling(snap, chId, html)),
      ...plan.notes.filter(({ chId, note }) => fresh(chId + '\nnote\n' + note)).map(({ chId, note }) => footnoteDarling(note, chId)),
      ...plan.darlings.filter((d) => !here.has(sidecarKey(d)))
    ];
    if (!entries.length) return { ...plan, put };
    if (!(await putInDarlings(bookId, entries))) {
      if (isNext()) toast(t('NEO couldn’t save to Darlings, so the book stays as it is'), 8000);
      return null;
    }
    for (const d of entries) put.add(sidecarKey(d));
  }
}

// The step is decided and shown in one go; only then is anything saved. So a file the disk refuses
// cannot leave the book half undone: what was refused is tried again with the next saves, like any
// other. No word leaves its place on disk before the place it goes to has it: Darlings are added to
// first, then come the chapters, and only then are Darlings and chapter files taken away.
async function takeBack(redo, own, left) {
  const top = () => (redo ? redoStack : undoStack).at(-1);
  const snap = top();
  if (left() || !snap || (own && own !== snap)) return false;
  const bookId = book.id;
  if (!own) await lookBeforeUndo(); // takes in what the other device wrote, and then there is nothing to undo
  const plan = await planOnceSafe(bookId, snap, () => !left() && top() === snap);
  if (!plan) return false;

  // Nothing waits from here until the book is on the page as it was
  (redo ? redoStack : undoStack).pop();
  const forward = captureStructure(redo ? 'undo of a redo' : 'redo'); // the state this undo leaves, for Redo
  forward.darlings = forward.darlings.filter((d) => !plan.put.has(sidecarKey(d)));
  const staying = new Set(plan.darlings.map(sidecarKey));
  const taken = new Set(darlings.map(sidecarKey).filter((k) => !staying.has(k))); // go from Darlings once the chapters have their words
  const gone = chaptersLeaving(bookId, snap);
  darlingsGoing = taken;
  showTakenBack(bookId, snap, plan);
  // what this undo took back can be put back: ⇧⌘Z (Ctrl+Shift+Z, or Ctrl+Y)
  sealUndo(forward);
  const other = redo ? undoStack : redoStack;
  other.push(forward);
  if (other.length > UNDO_DEPTH) other.shift();
  if (plan.displaced.length + plan.notes.length) tellAside();
  try {
    await saveTakenBack(bookId, { forward, taken, gone, left });
  } finally {
    if (darlingsGoing === taken) darlingsGoing = new Set();
  }
  return true;
}

// The chapters a step takes out of the book, each with what this window knows its file to hold
function chaptersLeaving(bookId, snap) {
  const gone = {};
  for (const chId of book.chapterOrder) {
    if (snap.chapterOrder.includes(chId) || chapterUnloaded(bookId, chId)) continue;
    clearTimeout(saveTimers[chId]); // as in deleteChapterQuiet
    delete saveTimers[chId];
    gone[chId] = [diskKnown[bookId + '/' + chId], savedHTML[chId], chapterHTML[chId]].filter((h) => typeof h === 'string');
  }
  return gone;
}

// Whether a step changes what a chapter is and nothing else
function kindsOnly(snap, chapters) {
  const now = book.chapterKinds || {};
  const then = snap.chapterKinds || {};
  return Object.keys({ ...now, ...then }).some((c) => now[c] !== then[c])
    && book.chapterOrder.join() === snap.chapterOrder.join()
    && Object.keys(chapterHTML).length === Object.keys(chapters).length
    && Object.keys(chapters).every((c) => chapters[c] === chapterHTML[c]);
}

// An entry a step changed (a merge names the chapter its words went to) is again as it was
function darlingsAsPlanned(bookId, list) {
  const planned = new Map(list.map((d) => [sidecarKey(d), d]));
  const was = JSON.stringify(darlings);
  darlings = darlings.map((d) => planned.get(sidecarKey(d)) || d);
  if (JSON.stringify(darlings) !== was) writeSidecar(bookId, 'darlings', darlings).catch(() => {}); // stays queued
}

// The whole page before any save: what's typed while one is slow or refused
// must go into a chapter the book lists
function showTakenBack(bookId, snap, plan) {
  // an action that only changed what a chapter is moved the story's count
  // with no word written or cut, and so does taking it back (#436)
  const sameWords = kindsOnly(snap, plan.chapters);
  const notesNow = stickiesNow(snap); // before the chapters it brings back are in the window
  // A chapter put back has its words from the step, whatever a look at the disk made of its file meanwhile
  for (const chId of snap.chapterOrder) if (!book.chapterOrder.includes(chId)) unloadedChapters.delete(bookId + '/' + chId);
  book.chapterOrder = snap.chapterOrder;
  book.chapterKinds = snap.chapterKinds;
  chapterHTML = plan.chapters;
  if (sameWords) wordsFromDisk();
  book.chapterTitles = snap.chapterTitles;
  book.chapterNotes = snap.chapterNotes;
  book.sectionNotes = snap.sectionNotes;
  book.looseCards = snap.looseCards || [];
  book.sceneNotes = snap.sceneNotes || {};
  darlingsAsPlanned(bookId, plan.darlings);
  const { stickies: after } = snap.after;
  stickies = mergeSidecar(after, stickiesTyped(after, snap.stickies, notesNow), notesNow, false);
  currentChapterId = book.chapterOrder.includes(currentChapterId) ? currentChapterId : null;
  renderChapters();
  renderStickies();
  if (currentTab === 'darlings') renderDarlings();
  if (currentTab === 'outline') { renderOutline(snap.outlineFocus || undefined); sidePaneForTab('outline'); }
  updateCounters();
  restoreCaret(snap.caret); // back to work, no announcement
  if (snap.rejoin) rejoinAtCaret(); // the undo's own doing, so part of what a redo starts from
  resetNativeUndo();
}

// What a step taken back owes the disk, once the page shows it
async function saveTakenBack(bookId, { forward, taken, gone, left }) {
  const opening = lastOpened[bookId];
  writeSidecar(bookId, 'stickies', stickies).catch(() => {}); // stays queued, and is tried again
  if (!(await chaptersSaved(bookId, forward))) {
    window.neo.logError('undo: a chapter was not saved, so Darlings, book.json and the chapter files stay as they are for now: ' + bookId);
    return;
  }
  if (left()) { // the writer has left the book, which saved its list
    await darlingsGoAfterLeaving(bookId, taken, opening);
    return;
  }
  if (taken.size) {
    darlings = darlings.filter((d) => !taken.has(sidecarKey(d)));
    if (currentTab === 'darlings') renderDarlings();
    await writeSidecar(bookId, 'darlings', darlings).catch(() => {});
    if (left()) return;
  }
  try { await saveMeta(); } catch (err) {
    window.neo.logError('undo: book.json not saved, no chapter file deleted: ' + (err && err.message || err));
    return;
  }
  for (const chId of Object.keys(gone)) {
    if (left()) return; // a file left over is harmless, a missing one is not
    try { await fileLeaves(bookId, chId, gone[chId], forward); } catch (err) {
      window.neo.logError('undo: the file of ' + bookId + '/' + chId + ' stays: ' + (err && err.message || err));
    }
  }
}

// Saves the chapters a step changed, and says whether every one landed. One it leaves as it was
// isn't written, unless a save of it is owed: the other device may have changed it since, unseen
// here. (One not loaded here has no body to write.)
async function chaptersSaved(bookId, forward) {
  const back = (c) => !forward.chapterOrder.includes(c);
  const owed = book.chapterOrder.filter((c) => !chapterUnloaded(bookId, c)
    && (back(c) || forward.chapterHTML[c] !== chapterHTML[c] || savedHTML[c] !== chapterHTML[c]));
  const save = (c, after) => persistChapter(c, chapterHTML[c] || '<p><br></p>', after);
  // A chapter brought back is saved first, and waits for nothing: until then the words that moved
  // are still in the file they moved from, and a crash loses none. (Refused, they are in Unsaved.)
  // The rest queue behind it now, so later typing still lands after them.
  const first = owed.filter(back).map((c) => save(c));
  const safe = first.length ? Promise.allSettled(first) : undefined;
  const rest = owed.filter((c) => !back(c)).map((c) => save(c, safe));
  return (await Promise.allSettled([...first, ...rest])).every((r) => r.status === 'fulfilled'); // a refusal is told and logged by saveRefused
}

// The same for a book the writer has left: the list as they left it, whose last write may still be
// waiting, without those entries. Nothing once it was opened again: that page has the list now, and
// theirs with it.
async function darlingsGoAfterLeaving(bookId, taken, opening) {
  if (!taken.size) return;
  const onDisk = await window.neo.readJSON(bookId, 'darlings', []);
  if (lastOpened[bookId] !== opening) return;
  const job = sidecarPending[bookId + '/darlings'];
  await writeSidecar(bookId, 'darlings', (job ? job.data : onDisk).filter((d) => !taken.has(sidecarKey(d)))).catch(() => {});
}

// The file of a chapter taken out of the book goes too, as in a delete. What another device
// has put in it since the look goes to Darlings first.
async function fileLeaves(bookId, chId, known, forward) {
  const left = leftSince();
  let html = null;
  try { html = await window.neo.readChapter(bookId, chId); } catch (err) { if (storeErrorCode(err) !== 'not_found') throw err; }
  if (left()) return;
  if (html !== null && !known.includes(html) && wordsBeyond(html, forward.chapterHTML[chId])) {
    if (!(await putInDarlings(bookId, [chapterDarling(forward, chId, html)])) || left()) return;
    known.push(html);
    if (currentTab === 'darlings') renderDarlings();
    tellAside();
  }
  await deleteChapterFile(bookId, chId, known);
}

// after undoing a double-Enter break, close the split the gesture made:
// the caret's paragraph flows back into the one above it
function rejoinAtCaret() {
  const sel = window.getSelection();
  if (!sel.rangeCount) return;
  let el = sel.anchorNode;
  if (el && el.nodeType === Node.TEXT_NODE) el = el.parentElement;
  const blk = el && el.closest ? el.closest('p') : null;
  const body = blk && blk.closest('.chapter-body');
  if (!blk || !body) return;
  const prev = blk.previousElementSibling;
  if (!prev || prev.tagName !== 'P') return;
  if (prev.classList.contains('scene-break') || blk.classList.contains('scene-break')) return;
  if (prev.classList.contains('poetry') !== blk.classList.contains('poetry')) return;
  if (prev.classList.contains('flush') !== blk.classList.contains('flush')) return;
  if (prev.classList.contains('litrpg') !== blk.classList.contains('litrpg')) return;
  const chId = body.closest('.chapter').dataset.id;
  const at = prev.textContent.length;
  if (blk.textContent.trim() === '') {
    blk.remove();
  } else {
    for (const junk of blk.querySelectorAll('br')) junk.remove();
    for (const junk of prev.querySelectorAll('br')) junk.remove(); // an empty line's placeholder must not survive the merge
    while (blk.firstChild) prev.appendChild(blk.firstChild);
    blk.remove();
    try { prev.normalize(); } catch { /* fine */ }
  }
  // caret lands at the healed seam
  const w = document.createTreeWalker(prev, NodeFilter.SHOW_TEXT);
  let pos = 0, n, placed = false;
  while ((n = w.nextNode())) {
    if (at <= pos + n.data.length) {
      const r = document.createRange();
      r.setStart(n, at - pos);
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
      placed = true;
      break;
    }
    pos += n.data.length;
  }
  if (!placed) {
    const r = document.createRange();
    r.selectNodeContents(prev);
    r.collapse(false);
    sel.removeAllRanges();
    sel.addRange(r);
  }
  syncChapter(body, chId);
}

// ⇧⌘Z (Ctrl+Shift+Z, and Ctrl+Y outside the Mac) puts back what ⌘Z took back
// outside the engine's history. Any typing, anywhere, ends it: a redo never
// lands over writing made after the undo.
document.addEventListener('input', (e) => { if (!inPageColumn(e.target)) redoStack = []; }, true);
document.addEventListener('keydown', (e) => {
  const key = e.key.toLowerCase();
  const redo = (e.metaKey || e.ctrlKey) && ((e.shiftKey && key === 'z') || (e.ctrlKey && !e.metaKey && !e.shiftKey && key === 'y' && !IS_MAC));
  if (!redo || $('#editor-view').hidden || !book || !redoStack.length || inPageColumn(e.target)) return;
  e.preventDefault();
  structuralRedo();
}, true);

document.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.key.toLowerCase() !== 'z') return;
  if ($('#editor-view').hidden || !book || !undoStack.length) return;
  const ae = document.activeElement;
  // inside text, ⌘Z belongs to typing; outside it, it belongs to structure
  if (ae && (ae.isContentEditable || ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA')) return;
  e.preventDefault();
  structuralUndo();
});

/* ================================================================== */
/*  READ ALOUD — ⌘⇧U (Ctrl+Shift+U)                                    */
/*  The computer's own voice reads from the caret, a sentence at a      */
/*  time, each one lit as it's read, on into the chapters after. ⌘⇧U   */
/*  again, Esc or a keystroke stops it, and the caret is left at the    */
/*  sentence it reached, so ⌘⇧U carries on from there. No keys, no      */
/*  cloud: the voices that come with macOS and Windows.                 */
/* ================================================================== */

let reading = null; // { item, gen } while the voice is going
let readGen = 0;

function readVoice() {
  const voices = window.speechSynthesis.getVoices();
  const lang = writingLanguage().toLowerCase();
  const base = lang.split('-')[0];
  const by = (f) => voices.find(f);
  return by((v) => v.lang.toLowerCase().replace('_', '-') === lang && v.default) ||
    by((v) => v.lang.toLowerCase().replace('_', '-') === lang) ||
    by((v) => v.lang.toLowerCase().startsWith(base) && v.localService) ||
    by((v) => v.lang.toLowerCase().startsWith(base)) ||
    by((v) => v.default) || voices[0] || null;
}
async function readVoicesReady() {
  const synth = window.speechSynthesis;
  if (synth.getVoices().length) return true;
  // Some systems (Linux's speech-dispatcher) bring their voices a moment after
  // the first ask: wait for them, up to four seconds, rather than say there are none
  await new Promise((resolve) => {
    let waited = 0;
    const poll = setInterval(() => {
      waited += 100;
      if (synth.getVoices().length || waited >= 4000) { clearInterval(poll); resolve(); }
    }, 100);
    synth.addEventListener('voiceschanged', () => { if (synth.getVoices().length) { clearInterval(poll); resolve(); } }, { once: true });
  });
  return synth.getVoices().length > 0;
}

// The paragraphs to read, from one, in order: the rest of its editor, then
// (in the manuscript) the chapters after it
function readParasFrom(p) {
  const out = [];
  const editor = p.closest('.chapter-body, #aux-editor');
  const ok = (q) => q.tagName === 'P' && !q.classList.contains('scene-break') && !q.classList.contains('ghost');
  const take = (root, from) => {
    let on = !from;
    for (const q of root.querySelectorAll('p')) {
      if (q === from) on = true;
      if (on && ok(q)) out.push(q);
    }
  };
  take(editor, p);
  if (editor.matches('.chapter-body')) {
    const bodies = [...document.querySelectorAll('#chapters .chapter-body')];
    for (const b of bodies.slice(bodies.indexOf(editor) + 1)) take(b, null);
  }
  return out;
}
// a paragraph's sentences, as character spans of its text, from an offset
function readSentences(p, from) {
  const text = p.textContent;
  const spans = [];
  if (window.Intl && Intl.Segmenter) {
    const seg = new Intl.Segmenter(writingLanguage(), { granularity: 'sentence' });
    for (const s of seg.segment(text)) spans.push([s.index, s.index + s.segment.length]);
  } else spans.push([0, text.length]);
  return spans
    .map(([a, b]) => [Math.max(a, from), b])
    .filter(([a, b]) => b > a && text.slice(a, b).trim());
}
function readRange(p, a, b) {
  const s = pointAt(p, a), e = pointAt(p, b);
  if (!s || !e) return null;
  const r = document.createRange();
  r.setStart(s.node, s.offset);
  r.setEnd(e.node, e.offset);
  return r;
}

// The paragraph to read from, and how far into it the caret is
function readStart() {
  const sel = window.getSelection();
  let el = sel.rangeCount ? sel.anchorNode : null;
  if (el && el.nodeType === Node.TEXT_NODE) el = el.parentElement;
  const p = el && el.closest ? el.closest('.chapter-body p, #aux-editor p') : null;
  if (p) {
    const pre = document.createRange();
    pre.selectNodeContents(p);
    pre.setEnd(sel.anchorNode, sel.anchorOffset);
    return { p, from: pre.toString().length };
  }
  // no caret in the text: from the top of the chapter on screen
  const body = currentTab === 'manuscript'
    ? document.querySelector(`.chapter[data-id="${currentChapterId || (book && book.chapterOrder[0])}"] .chapter-body`)
    : $('#aux-editor');
  return { p: body && body.querySelector('p'), from: 0 };
}

async function toggleReadAloud() {
  if (reading) { stopReadAloud(true); return; }
  if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) { toast(t('Read aloud needs a voice on this computer')); return; }
  const { p, from: caret } = readStart();
  if (!p) return;
  // (no voice found after the wait: try the system's own default anyway, and
  // say so only if the engine itself answers that it has none)
  const gen = ++readGen;
  await readVoicesReady();
  if (gen !== readGen) return; // stopped, or asked again, in the meantime
  const paras = readParasFrom(p);
  // start at the beginning of the sentence the caret is in
  const first = readSentences(p, 0).find(([a, b]) => caret >= a && caret < b);
  const from = first ? first[0] : caret;
  reading = { gen, item: null };
  const queue = function* () {
    for (const [n, q] of paras.entries()) {
      for (const [a, b] of readSentences(q, n === 0 && q === p ? from : 0)) yield { p: q, a, b };
    }
  }();
  const voice = readVoice();
  const next = () => {
    if (!reading || reading.gen !== gen) return;
    const { value: item, done } = queue.next();
    if (done || !item.p.isConnected) { stopReadAloud(false); return; }
    reading.item = item;
    const u = new SpeechSynthesisUtterance(item.p.textContent.slice(item.a, item.b).trim());
    if (voice) { u.voice = voice; u.lang = voice.lang; } else u.lang = writingLanguage();
    u.onstart = () => {
      if (!reading || reading.gen !== gen) return;
      const r = readRange(item.p, item.a, item.b);
      if (!r || !window.Highlight || !CSS.highlights) return;
      CSS.highlights.set('neo-speak', new Highlight(r));
      // keep the sentence on screen
      const sc = $('#paper-scroll');
      const box = r.getBoundingClientRect();
      const view = sc.getBoundingClientRect();
      if (box.top < view.top + 40 || box.bottom > view.bottom - 60) {
        sc.scrollTop += box.top - view.top - view.height / 3;
      }
    };
    u.onend = () => next();
    u.onerror = (ev) => {
      if (ev.error === 'interrupted' || ev.error === 'canceled') return;
      if (!voice && ['synthesis-unavailable', 'synthesis-failed', 'voice-unavailable', 'language-unavailable'].includes(ev.error)) toast(t('Read aloud needs a voice on this computer'));
      stopReadAloud(false);
    };
    window.speechSynthesis.speak(u);
  };
  window.speechSynthesis.cancel();
  next();
}
// leaveCaret: the writer stopped it, so the caret goes to the sentence reached
function stopReadAloud(leaveCaret) {
  const was = reading;
  reading = null;
  readGen++;
  try { window.speechSynthesis.cancel(); } catch { /* nothing speaking */ }
  if (window.CSS && CSS.highlights) CSS.highlights.delete('neo-speak');
  if (leaveCaret && was && was.item && was.item.p.isConnected) {
    const ed = was.item.p.closest('.chapter-body, #aux-editor');
    const pt = pointAt(was.item.p, was.item.a);
    if (ed && pt) {
      ed.focus({ preventScroll: true });
      const s = window.getSelection();
      s.removeAllRanges();
      const r = document.createRange();
      r.setStart(pt.node, pt.offset);
      r.collapse(true);
      s.addRange(r);
    }
  }
}
document.addEventListener('keydown', (e) => {
  const cmd = e.metaKey || e.ctrlKey;
  // on Linux, Ctrl+Shift+U belongs to the input method (it types a Unicode
  // character by its code), so Read Aloud there is Ctrl+Shift+K (#287)
  if (cmd && e.shiftKey && !e.altKey && keyLetter(e) === (IS_LINUX ? 'k' : 'u')) {
    if (!book || $('#editor-view').hidden || !featureOn('readAloud') || inPageColumn(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    toggleReadAloud();
    return;
  }
  if (!reading || MODIFIER_KEYS.has(e.key)) return;
  // Esc stops the voice and nothing else; any other key stops it and goes on
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); }
  stopReadAloud(e.key === 'Escape');
}, true);
