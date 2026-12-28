// Plugins, window half. main.js lists the plugin folders it found at launch
// (plugins-main.js, on window.neo.plugins); this file loads each one's script
// and stylesheet. The script calls NeoPlugins.register, and its activate(neo)
// is handed these calls (apiFor):
//   on(event, fn)             book-open, book-close, chapter-change,
//                             chapter-saved, selection and rendered; and
//                             column-open and column-close, as the page
//                             column opens and closes (API 7);
//                             chapter-saved carries html, the text the
//                             write put in the file, and previous, what
//                             the file held before it as this window knew
//                             it (null when it never knew)
//   book(), chapter(chId)     copies of the open book and of a chapter
//   addPane({ id, title })    a tab of its own beside Notes; for API 3,
//                             with side: true, a section of the right-hand
//                             pane beside the manuscript instead; for API 7,
//                             with nav: true, a tab of the left-hand pane
//                             beside Chapters
//   addCommand(id, run)       the handler for a command in the Plugins menu
//   status(text)              a quiet line among the counters, or at the
//                             foot of the list on the Notes screen
//   invoke(channel, payload)  a call to its own main half (plugins-main.js)
// and, for a plugin written for API 2:
//   where()                   where the writer is, as a place (see where)
//   go(place)                 the writer taken there
//   replace(place, expectedText, newText)
//                             the text at a place rewritten, as if typed
//   highlight(name, places)   places marked on the page under a name of its
//                             own, kept until it is cleared (see highlight)
// and, for a plugin written for API 3, side sections (see addPane) and:
//   hold(chIds)               chapters the writer can read, select and copy
//                             but not type in (see hold)
// and, for a plugin written for API 4:
//   open(bookId)              another book opened, by the shelf's own path:
//                             the open one is saved and closed first
// and, for a plugin written for API 5, on each side section addPane makes:
//   wide(on)                  the right-hand pane made wider while on, for
//                             work in the section (see wide)
// and, for a plugin written for API 6:
//   paragraphHTML(chId)       the HTML inside each paragraph of a chapter
//   replaceParagraphs(at, expected, paragraphs)
//                             whole paragraphs put in place of others, or in
//                             between two, as one edit (see replaceParagraphs)
//   saveChapter(chId)         a chapter written to its file now, not when NEO's
//                             own timer comes round
// and, for a plugin written for API 7:
//   column()                  the page column, beside the manuscript: one
//                             host-owned region, so every call gives the same
//                             element. { element, open(), close(), isOpen(),
//                             onClose(fn), onResize(fn) } (see column)
//   notes()                   the Notes screen's two sides, shown with no book
//                             open: { list, page, isOpen(), … } (see notesOf).
//                             It opens and closes with notes-open and
//                             notes-close
// and, for a plugin written for API 8:
//   addBook(draft)            a whole book made in one step, on the shelf
//                             that new books go to (see addBook)
// and, for a plugin written for API 9:
//   setHub(id)                the open book's hub named, the page of the
//                             library that keeps its facts, or taken off
//                             with null (see setHub). book-change tells of
//                             it, and of any other change to the book's own
//                             facts (its title, its goal)
// None of them writes a file of the open book: replace edits the page as
// typing does, and a chapter reaches the disk through persistChapter alone.
// That is no wall.
// A plugin's script runs in NEO's page, where window.neo, NEO's own way to
// the files (writeChapter among them), is in reach of any script. So NEO
// trusts a plugin as it trusts its own code, and loads plugins only from
// inside its app folder (plugins-main.js): from plugins/ there and, when
// NEO is not packaged, from the folders named in NEO_PLUGIN_DIRS, which
// must lie inside it too.
//
// app.js calls in from a few hooks, each behind window.NeoPlugins, so
// Pocket, which runs app.js without this file, is untouched.

'use strict';

(() => {
  const API_VERSIONS = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  // column-open and column-close come from the page column (see column), notes-open and
  // notes-close from the Notes screen, and all four are API 7's; book-change is API 9's
  const EVENTS = ['book-open', 'book-close', 'chapter-change', 'chapter-saved', 'selection', 'rendered', 'column-open', 'column-close', 'notes-open', 'notes-close', 'book-change'];
  const known = (event, apiVersion) => EVENTS.includes(event) && (apiVersion >= 7 || !/^(?:column|notes)-/.test(event)) && (apiVersion >= 9 || event !== 'book-change');

  // One entry per plugin that registered: { id, listeners, panes, commands,
  // highlights, status, told, disposed }. listeners maps an event name to a
  // Set of functions, panes a pane id to its tab and element, commands a
  // command id to its handler, highlights a highlight's name to its places;
  // status is its slot among the counters, and told the last opening it
  // heard (see tellOpen). Everything a plugin adds to NEO hangs off its
  // entry, so disposal can take it all away.
  const registry = new Map();
  // each listed plugin's stylesheet <link>, by id, put in before its script
  // runs; it leaves again if the plugin is refused, fails or never loads
  const styles = new Map();
  // each listed plugin's id, by the URL its script was loaded from (see
  // onScriptError)
  const scriptIds = new Map();
  // this file's own URL, as a script's errors name it
  const hostUrl = document.currentScript && document.currentScript.src;
  let get = null; // app.js's getters, from attach()
  // The book the plugins last heard open, until they hear it close. A shelf
  // export borrows app.js's `book` without opening it, and an openBook can
  // finish while the export still runs: only the book announced is read.
  let openId = null;
  let openings = 0; // book-opens sent so far
  function openedBook() {
    const book = get && get.book();
    return book && book.id === openId ? book : null;
  }
  // The book the page was last drawn for, until the next book-open or
  // book-close. The shelf leaves the last book's chapters in #chapters, and
  // book-open goes out before openBook draws the book anew: until the
  // rendered that follows, the page is not the open book's.
  let drawnId = null;
  const drawn = () => openId !== null && drawnId === openId;
  // true when app.js holds this book but the plugins never heard it open,
  // which happens only while a shelf export borrows it
  function borrowed(bookId) {
    const book = get && get.book();
    return !!book && book.id === bookId && bookId !== openId;
  }

  // the plugins main.js found, each with an id; Pocket and a failed
  // discovery have none
  function listed() {
    const list = window.neo && window.neo.plugins;
    return Array.isArray(list) ? list.filter((m) => m && typeof m.id === 'string' && m.id) : [];
  }

  // A plugin can throw anything, and a Symbol or an object with no prototype
  // has no text form. Logging must not throw: it runs inside NEO's saves and
  // book opening.
  function text(what) {
    try {
      return String((what && what.stack) || what);
    } catch {
      return `(a value of type ${typeof what} with no text form)`;
    }
  }

  // The log is written through IPC. If that throws or rejects, the line
  // goes to the console: a failed log must not reach the save or the book
  // opening that a plugin's failure was logged from.
  function log(id, what) {
    const line = `plugin ${text(id)}: ${text(what)}`;
    try {
      Promise.resolve(window.neo.logError(line)).catch((err) => console.error(line, err));
    } catch (err) {
      console.error(line, err);
    }
  }

  // The listeners a plugin added for an event, as { entry, fn, event }, in the
  // order the plugins registered
  function listenersOf(event, entries = registry.values()) {
    const out = [];
    for (const entry of entries) {
      for (const fn of entry.listeners.get(event) || []) out.push({ entry, fn, event });
    }
    return out;
  }

  // A listener that fails every time it is called would add a line to
  // neo-errors.log, a file in the synced library, every frame the caret
  // moves; so would a plugin's script that errors on every tick of a timer.
  // The first failure is logged, then one a minute at most, with a count of
  // those left out. key is what fails (the listener, or an object standing
  // for a plugin's script), and what names it in the line. A listener that
  // is on two events fails on each, with its own minute and its event named.
  const QUIET_MS = 60000;
  const failures = new WeakMap(); // key -> Map of event -> { at, untold }
  function logFailure(id, key, err, what = 'listener', event = '') {
    const now = performance.now();
    if (!failures.has(key)) failures.set(key, new Map());
    const byEvent = failures.get(key);
    const last = byEvent.get(event);
    if (last && now - last.at < QUIET_MS) {
      last.untold++;
      return;
    }
    byEvent.set(event, { at: now, untold: 0 });
    const more = last && last.untold ? `${last.untold} more failures of this ${what} since its last line; the latest: ` : '';
    log(id, (event ? event + ': ' : '') + more + text(err));
  }

  // Calls a plugin's function. What it throws, or what its promise rejects
  // with, goes to failed and never reaches NEO.
  function call(fn, arg, failed) {
    try {
      const r = fn(arg);
      if (r && typeof r.then === 'function') r.then(null, failed);
    } catch (err) {
      failed(err);
    }
  }

  // Calls each listener with the detail. One that throws, or whose promise
  // rejects, is logged and the rest still run. The detail is frozen, as
  // every listener is handed the same object.
  function dispatch(listeners, detail) {
    if (!listeners.length) return;
    if (detail.place) Object.freeze(detail.place);
    Object.freeze(detail);
    for (const { entry, fn, event } of listeners) {
      if (!entry.disposed) call(fn, detail, (err) => logFailure(entry.id, fn, err, 'listener', event));
    }
  }

  const heard = (event) => listenersOf(event).length > 0;

  // Typing changes a chapter, and moves the selection, many times a frame.
  // Both reach the plugins once a frame: a change once per chapter, the
  // selection as it stands when the frame comes.
  const changes = new Map(); // 'bookId/chId' -> detail
  let selectionMoved = false;
  let frame = 0;
  function nextFrame() {
    if (!frame) frame = requestAnimationFrame(onFrame);
  }
  function onFrame() {
    frame = 0;
    sendChanges();
    if (selectionMoved) {
      selectionMoved = false;
      dispatch(listenersOf('selection'), { place: where() });
    }
  }
  function sendChanges() {
    const due = [...changes.values()];
    changes.clear();
    for (const detail of due) dispatch(listenersOf('chapter-change'), detail);
  }

  // book-open for some plugins' listeners. Each plugin is told of an
  // opening once: one that activates late is caught up only if it has not
  // heard this opening already.
  function tellOpen(entries, detail) {
    const listeners = listenersOf('book-open', entries);
    for (const { entry } of listeners) entry.told = openings;
    dispatch(listeners, detail);
  }

  // app.js's hooks. Anything but a change goes out at once, after the
  // changes still waiting for the frame, so a change is heard before its
  // save and before its book closes. Nothing done to a book a shelf export
  // borrowed goes out (a paperback's dedication draws and saves it); a save
  // that lands after its open book has closed still does.
  //
  // true from the start of a book-close until it is sent: app.js saves
  // before it says the book closes, and a save asked for after that is
  // dropped, so replace refuses to edit meanwhile, for the listeners of the
  // changes sent first as for those of the close itself
  let closing = false;
  function emit(event, detail) {
    if (event !== 'book-close') return send(event, detail);
    closing = true;
    try {
      send(event, detail);
    } finally {
      closing = false;
    }
  }
  function send(event, detail) {
    if (event !== 'book-open' && borrowed(detail.bookId)) return;
    if (event === 'chapter-change') {
      if (!heard(event)) return;
      changes.set(detail.bookId + '/' + detail.chId, detail);
      nextFrame();
      return;
    }
    sendChanges();
    if (event === 'book-open') {
      openId = detail.bookId;
      drawnId = null;
      openings++;
      tellOpen(registry.values(), detail);
      return;
    }
    // the chapters were drawn anew, and every Range into them ended: the
    // highlights are built again before the plugins hear of it
    if (event === 'rendered') {
      drawnId = detail.bookId;
      repaint();
      markHolds();
    }
    dispatch(listenersOf(event), detail);
    // its listeners could still read the closing book; a place names no
    // book, so the highlights go with it
    if (event === 'book-close') {
      openId = null;
      drawnId = null;
      for (const entry of registry.values()) {
        unpaintAll(entry);
        entry.holds.clear();
      }
      drawCaret();
    }
  }

  // A place is { chId, pIdx, off, len, scroll? }, counted as captureCaret
  // (app.js) counts: pIdx indexes the chapter's paragraphs on the page, off
  // and len are UTF-16 units of their text across any inline elements, and
  // a place lies inside one paragraph. scroll, when given, is the page's
  // scrollTop.
  const PLACE_KEYS = ['chId', 'pIdx', 'off', 'len', 'scroll'];
  const whole = (n) => Number.isInteger(n) && n >= 0;
  function validPlace(place) {
    if (!place || typeof place !== 'object' || Array.isArray(place)) return false;
    if (Object.keys(place).some((key) => !PLACE_KEYS.includes(key))) return false;
    if (typeof place.chId !== 'string' || !place.chId) return false;
    if (!whole(place.pIdx) || !whole(place.off) || !whole(place.len)) return false;
    return place.scroll === undefined || (typeof place.scroll === 'number' && Number.isFinite(place.scroll) && place.scroll >= 0);
  }

  // a value as a message can show it, whatever it is
  function shown(value) {
    try {
      return JSON.stringify(value) || text(value);
    } catch {
      return text(value);
    }
  }

  // a chapter of the open book as the page shows it, or null when it is
  // not drawn (the page is the open book's only once it has been drawn)
  function bodyOf(chId) {
    if (!drawn()) return null;
    for (const chapter of document.querySelectorAll('#chapters .chapter')) {
      if (chapter.dataset.id === chId) return chapter.querySelector('.chapter-body');
    }
    return null;
  }

  // true when `off` falls between the two halves of a surrogate pair, the
  // two UTF-16 units of one character such as an emoji
  function splitsPair(text, off) {
    const before = text.charCodeAt(off - 1);
    const after = text.charCodeAt(off);
    return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
  }

  // The node and offset `off` UTF-16 units into a paragraph's text, found
  // as restoreCaret (app.js) finds a caret: in the first text node the
  // offset falls inside or at the end of, except that the end of text the
  // writer cannot type in (a placeholder's flag) is the point just after
  // the element holding it, where an edit can begin. null past the
  // paragraph's end, and inside a character: a boundary there would cut it
  // in two.
  function pointIn(p, off) {
    if (splitsPair(p.textContent, off)) return null;
    const walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    let pos = 0;
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const to = pos + n.data.length;
      if (off < to || (off === to && (n.parentElement === p || n.parentElement.isContentEditable))) return [n, off - pos];
      if (off === to) {
        let el = n.parentElement;
        while (el.parentElement !== p && !el.parentElement.isContentEditable) el = el.parentElement;
        return [el.parentNode, [...el.parentNode.childNodes].indexOf(el) + 1];
      }
      pos = to;
    }
    return off === 0 ? [p, 0] : null; // a paragraph with no text
  }

  // The Range one place covers, or null where rangesOfPlaces leaves it out.
  // go and replace take their place through it and a highlight its places
  // through rangesOfPlaces, so all three follow one set of rules.
  function rangeOfPlace(place) {
    return rangesOfPlaces([place]).ranges[0] || null;
  }

  // The one way from places to the page: the Range each place covers in the
  // open book's chapter on the page. A place is left out when its chapter
  // is not drawn or not in the book's order, its paragraph is not there, or
  // either end is refused by pointIn (past the paragraph's end, or inside a
  // character). Each chapter's paragraphs are looked up once for all its
  // places: a highlight can hold hundreds, and is built again on every
  // rendered. paras keeps those lookups, by chId, for the caller to share
  // while the page stays as it is. missed counts the places left out.
  function rangesOfPlaces(places, paras = new Map()) {
    const book = openedBook();
    const ranges = [];
    let missed = 0;
    for (const place of places) {
      if (!paras.has(place.chId)) {
        const body = book && book.chapterOrder.includes(place.chId) ? bodyOf(place.chId) : null;
        paras.set(place.chId, body ? body.querySelectorAll('p') : []);
      }
      const p = paras.get(place.chId)[place.pIdx];
      const start = p && pointIn(p, place.off);
      const end = start && pointIn(p, place.off + place.len);
      if (!end) {
        missed++;
        continue;
      }
      const range = document.createRange();
      range.setStart(...start);
      range.setEnd(...end);
      ranges.push(range);
    }
    return { ranges, missed };
  }

  // The writer taken to a place: the manuscript, the place selected, and
  // the scroll given, else the place a third of the way down the page, as
  // resumePosition (app.js) puts the caret when a book opens. False, with
  // nothing moved, when the place is not in the open book or the plugin
  // asking has been disposed; false, with nothing selected, when the place
  // is gone once the manuscript is up.
  function go(place, entry) {
    if (!validPlace(place)) throw new TypeError(`go takes a place, { chId, pIdx, off, len, scroll? } with whole numbers, not ${shown(place)}`);
    if (entry.disposed || !rangeOfPlace(place)) return false;
    // switchTab puts down an open Outline card, and saving its note can
    // rewrite a ghost line or add lines: the place is found again after it
    if (get.currentTab() !== 'manuscript') get.switchTab('manuscript');
    const range = rangeOfPlace(place);
    if (!range) return false;
    // the caret at the place's start, with the focus and the chapter NEO
    // counts as current: at the scroll given, else a third of the way down
    if (place.scroll === undefined) get.resumePosition({ chapterId: place.chId, pIdx: place.pIdx, off: place.off });
    else get.restoreCaret({ chId: place.chId, pIdx: place.pIdx, off: place.off, scroll: place.scroll });
    // then the whole place selected over it, which scrolls nothing
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    return true;
  }

  // Where the writer is, as a place: captureCaret's (chId, pIdx, off,
  // scroll) plus len, the length selected when the selection starts and
  // ends in one paragraph, else 0. null off the manuscript, and before the
  // open book is drawn.
  function where() {
    if (!openedBook() || !drawn() || get.currentTab() !== 'manuscript') return null;
    const caret = get.captureCaret();
    if (!caret) return null;
    const range = getSelection().getRangeAt(0);
    const para = (node) => {
      const el = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
      return el && el.closest ? el.closest('p') : null;
    };
    const p = para(range.startContainer);
    const len = p && p === para(range.endContainer) ? range.toString().length : 0;
    return { chId: caret.chId, pIdx: caret.pIdx, off: caret.off, len, scroll: caret.scroll };
  }

  // An input method composing a word owns the page until it ends, as it
  // owns the keys in app.js; attach listens for it
  let composing = false;

  // A selection boundary as the paragraph of a chapter it lies in and its
  // offset there, counted as captureCaret counts; null anywhere else
  function spotOf(node, offset) {
    const el = node && node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    const p = el && el.closest ? el.closest('#chapters .chapter-body p') : null;
    if (!p) return null;
    const pre = document.createRange();
    pre.selectNodeContents(p);
    pre.setEnd(node, offset);
    return { p, off: pre.toString().length };
  }

  // Where an offset in a paragraph lands once a change rewrote len units at
  // off as text: before the change it stays, after it it moves by the
  // change in length, and inside it it stays, within the new text
  function moved({ off, len, text }, at) {
    if (at <= off) return at;
    return at >= off + len ? at + text.length - len : Math.min(at, off + text.length);
  }

  // the types of input with nothing to type in, so no caret of their own
  const NO_CARET = ['checkbox', 'radio', 'range', 'color', 'button', 'submit', 'reset', 'file', 'image'];

  // Runs edit() with the selection and the focus free for it, then gives
  // the writer back the selection, focus and scroll they had, even when
  // edit throws. edit returns what it changed, { p, off, len, text }: len
  // units at off in paragraph p now read text. The writer's ends later in
  // p move with the words after it; null, for nothing changed, moves none.
  // An edit that puts new paragraphs in the place of others returns
  // { spotOf }, which says where an end in one of the old ones goes.
  function withWriterCaret(edit) {
    const sel = getSelection();
    const scroller = document.getElementById('paper-scroll');
    const scroll = scroller.scrollTop;
    const focused = document.activeElement;
    const ends = sel.rangeCount
      ? [[sel.anchorNode, sel.anchorOffset], [sel.focusNode, sel.focusOffset]].map(([node, offset]) => ({ node, offset, spot: spotOf(node, offset) }))
      : null;
    // A text control keeps its own selection across a blur, and the page's
    // selection only names the control's container there: setting it again
    // would put the control's caret at its start. The page's selection is
    // the control's when the control has the focus and no end lies in a
    // chapter (a number input has no selectionStart to ask, but a caret).
    // A checkbox or a button has no caret: the selection is the page's.
    const control = focused instanceof HTMLTextAreaElement || (focused instanceof HTMLInputElement && !NO_CARET.includes(focused.type));
    const ownSelection = control && (!ends || ends.every(({ spot }) => !spot));
    let change = null;
    try {
      change = edit();
    } finally {
      const back = ({ node, offset, spot }) => {
        const instead = spot && change && change.spotOf ? change.spotOf(spot) : null;
        if (instead) return pointIn(instead.p, instead.off) || [instead.p, 0];
        if (!spot || !spot.p.isConnected) return [node, offset];
        const here = change && spot.p === change.p;
        const off = here ? moved(change, spot.off) : spot.off;
        // An end that fell inside a character of the new text steps back a
        // unit, to the start of the character: each end stays as near as it
        // was, and the selection keeps its direction.
        return pointIn(spot.p, off) || (here && pointIn(spot.p, off - 1)) || [spot.p, 0];
      };
      if (focused && focused !== document.body && focused.isConnected) focused.focus({ preventScroll: true });
      else if (document.activeElement) document.activeElement.blur();
      if (!ownSelection) {
        if (ends) sel.setBaseAndExtent(...back(ends[0]), ...back(ends[1]));
        else sel.removeAllRanges();
      }
      scroller.scrollTop = scroll;
      // the selection changed and changed back, and in typewriter mode the
      // page would glide to the caret for it, away from where the writer
      // scrolled to
      get.typewriterRest();
    }
    return change;
  }

  // The text at a place rewritten through the editor, as typing writes it:
  // the engine's undo takes it back, and the input event saves it by NEO's
  // own path. Refused, with nothing changed: busy while an input method
  // composes, hidden off the manuscript and while the book closes, missing
  // when the place is not on the page, blocked on a ghost line (an outline
  // note, app.js), in a chapter the writer cannot type in that no plugin
  // holds, or when the editor would not take it, stale when the text
  // there is not expectedText. A refusal is final; nothing queues or retries
  // it. The place's scroll plays no part: the writer's caret and scroll stay.
  async function replace(entry, place, expectedText, newText) {
    // these reject the plugin's promise: made for it, whether or not it catches
    const bad = (message) => madeFor(entry.id, new TypeError(message));
    if (!validPlace(place)) throw bad(`replace takes a place, { chId, pIdx, off, len, scroll? } with whole numbers, not ${shown(place)}`);
    if (typeof expectedText !== 'string' || expectedText.length !== place.len) {
      throw bad(`replace takes the text at the place, ${place.len} UTF-16 units long, as expectedText, not ${shown(expectedText)}`);
    }
    if (typeof newText !== 'string' || /[\r\n]/.test(newText)) {
      throw bad(`replace writes within one paragraph, so newText is a string with no line break, not ${shown(newText)}`);
    }
    const refused = (reason) => ({ ok: false, reason });
    // a plugin that failed to activate writes nothing
    if (entry.disposed) return refused('blocked');
    if (composing) return refused('busy');
    if (closing || !openedBook() || get.currentTab() !== 'manuscript') return refused('hidden');
    const range = rangeOfPlace(place);
    if (!range) return refused('missing');
    const body = bodyOf(place.chId);
    const p = body.querySelectorAll('p')[place.pIdx];
    const lifted = isHeld(place.chId) && !body.isContentEditable;
    if ((!body.isContentEditable && !lifted) || p.classList.contains('ghost')) return refused('blocked');
    const was = p.textContent;
    if (was.slice(place.off, place.off + place.len) !== expectedText) return refused('stale');
    const want = was.slice(0, place.off) + newText + was.slice(place.off + place.len);
    // a held chapter takes the edit with its hold lifted for it, and put
    // back however the edit ends; the engine's undo then has nothing of it
    // to take back, so the writer's ⌘Z leaves it alone
    if (lifted) body.contentEditable = 'true';
    let change = null;
    try {
      change = withWriterCaret(() => {
        body.focus({ preventScroll: true });
        const sel = getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        // execCommand fires no beforeinput, so NEO's filters on typing hear
        // one first and can refuse it as they refuse a key (vim keys' moving
        // mode refuses every insertText, app.js)
        const asked = new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: newText });
        const inserted = body.dispatchEvent(asked) && document.execCommand('insertText', false, newText);
        const now = body.querySelectorAll('p')[place.pIdx];
        const got = now ? now.textContent : null;
        if (got === want) return { p, off: place.off, len: place.len, text: newText };
        // text left as it was is an insert the editor refused; an insert that
        // came out otherwise is taken back. A refused insert put nothing on
        // the engine's undo stack, so its undo would take the writer's last
        // typing: what changed the line then is the listener's own.
        if (got !== was && inserted) {
          document.execCommand('undo');
          log(entry.id, `replace was undone: the paragraph read ${shown(got)} where ${shown(want)} was meant`);
        } else if (got !== was) {
          log(entry.id, `replace was refused, and nothing undone: the paragraph read ${shown(got)} where ${shown(was)} was`);
        }
        return null;
      });
    } finally {
      if (lifted) body.contentEditable = 'false';
    }
    return change ? { ok: true } : refused('blocked');
  }

  // What a paragraph may hold: the elements NEO's own chapters are made of,
  // with the attributes they carry. Anything else in the HTML a plugin gives
  // loses its tags and keeps its words, or goes whole where it holds none to
  // read. null for HTML that is not one paragraph.
  const INLINE = new Set(['B', 'I', 'EM', 'STRONG', 'U', 'S', 'STRIKE', 'SUB', 'SUP', 'BR', 'SPAN']);
  const ATTRIBUTE = /^(?:class|style|dir|lang|contenteditable|data-[a-z0-9-]+)$/;
  function cleanParagraph(html) {
    const holder = document.createElement('template'); // parsed, never run or loaded
    holder.innerHTML = html;
    const p = holder.content.firstElementChild;
    if (!p || p.tagName !== 'P' || holder.content.childElementCount !== 1 || holder.content.textContent.trim() !== p.textContent.trim()) return null;
    for (const el of p.querySelectorAll('script, style, template, iframe, object, embed, noscript')) el.remove();
    for (const el of [p, ...p.querySelectorAll('*')]) {
      if (el !== p && !INLINE.has(el.tagName)) { el.replaceWith(...el.childNodes); continue; }
      for (const { name } of [...el.attributes]) if (!ATTRIBUTE.test(name)) el.removeAttribute(name);
    }
    if (!p.firstChild) p.append(document.createElement('br')); // an empty line, as NEO writes one
    return p.outerHTML;
  }

  // the HTML inside each paragraph of a chapter, indexed as a place's pIdx
  // counts them and read where readChapter reads their text
  function paragraphHTML(chId) {
    const root = rootOf(chId);
    return root && [...root.querySelectorAll('p')].map((p) => p.innerHTML);
  }

  // The chapter's words are in its file once this resolves. A write that failed
  // rejects, and NEO tries it again as it does any other.
  async function saveChapter(entry, chId) {
    if (typeof chId !== 'string' || !chId) throw madeFor(entry.id, new TypeError(`saveChapter takes a chapter's id, not ${shown(chId)}`));
    const open = openedBook();
    if (entry.disposed || !open || !open.chapterOrder.includes(chId)) throw madeFor(entry.id, new Error(`saveChapter: ${chId} is not in the open book`));
    try {
      await get.saveChapter(chId);
    } catch (err) {
      throw madeFor(entry.id, err instanceof Error ? err : new Error(String(err)));
    }
  }

  // Whole paragraphs put in the place of count others, from pIdx on, through
  // the editor, so the engine's undo takes all of it back at once; with a
  // count of 0 they go in before pIdx, and with none to put in the others go.
  // Refused as replace refuses, with nothing changed: stale when what is
  // inside the count paragraphs is not `expected`, missing when they are not
  // on the page or something that is not a paragraph stands between them.
  async function replaceParagraphs(entry, at, expected, paragraphs) {
    const bad = (message) => madeFor(entry.id, new TypeError(message));
    const whole = (n) => Number.isInteger(n) && n >= 0;
    if (!at || typeof at.chId !== 'string' || !at.chId || !whole(at.pIdx) || !whole(at.count)) throw bad(`replaceParagraphs takes { chId, pIdx, count } with whole numbers, not ${shown(at)}`);
    if (!Array.isArray(expected) || expected.length !== at.count || expected.some((html) => typeof html !== 'string')) throw bad(`replaceParagraphs takes the HTML inside each of the ${at.count} paragraphs as expected, not ${shown(expected)}`);
    const wanted = Array.isArray(paragraphs) ? paragraphs.map((html) => (typeof html === 'string' ? cleanParagraph(html) : null)) : [null];
    if (wanted.includes(null)) throw bad(`replaceParagraphs puts in <p> elements, one to a string, not ${shown(paragraphs)}`);
    if (at.count === 0 && wanted.length === 0) throw bad('replaceParagraphs was given nothing to take out and nothing to put in');
    const refused = (reason) => ({ ok: false, reason });
    if (entry.disposed) return refused('blocked');
    if (composing) return refused('busy');
    if (closing || !openedBook() || get.currentTab() !== 'manuscript') return refused('hidden');
    const body = openedBook().chapterOrder.includes(at.chId) ? bodyOf(at.chId) : null;
    const all = body ? [...body.querySelectorAll('p')] : [];
    if (at.pIdx + at.count > all.length || all.length === 0) return refused('missing');
    const follows = (a, b) => a && b && a.nextElementSibling === b;
    const old = all.slice(at.pIdx, at.pIdx + at.count);
    if (old.some((p, i) => i > 0 && !follows(old[i - 1], p))) return refused('missing');
    if (old.some((p, i) => p.innerHTML !== expected[i])) return refused('stale');
    // The editor replaces what is inside a selection, so where paragraphs
    // only come or only go, one beside them is written again as it is.
    let kept = null;
    if (at.count === 0 || wanted.length === 0) {
      const [before, after] = [all[at.pIdx - 1], all[at.pIdx + at.count]];
      if (before && (at.count === 0 || follows(before, old[0]))) { kept = { p: before, i: 0 }; old.unshift(before); wanted.unshift(before.outerHTML); }
      else if (after && (at.count === 0 || follows(old[old.length - 1], after))) { kept = { p: after, i: wanted.length }; old.push(after); wanted.push(after.outerHTML); }
      else wanted.push('<p><br></p>');
    }
    const lifted = isHeld(at.chId) && !body.isContentEditable;
    if ((!body.isContentEditable && !lifted) || old.some((p) => p.classList.contains('ghost'))) return refused('blocked');
    const first = all.indexOf(old[0]);
    const read = (p) => [p.getAttribute('class') || '', p.innerHTML].join('\n');
    const readHTML = (html) => { const t = document.createElement('template'); t.innerHTML = html; return read(t.content.firstElementChild); };
    const want = [...all.slice(0, first).map(read), ...wanted.map(readHTML), ...all.slice(first + old.length).map(read)];
    const was = body.innerHTML;
    if (lifted) body.contentEditable = 'true';
    let change = null;
    try {
      change = withWriterCaret(() => {
        body.focus({ preventScroll: true });
        const range = document.createRange();
        range.setStart(old[0], 0);
        range.setEnd(old[old.length - 1], old[old.length - 1].childNodes.length);
        const sel = getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        // as in replace: NEO's filters on typing can refuse it
        const asked = new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: null });
        const inserted = body.dispatchEvent(asked) && document.execCommand('insertHTML', false, wanted.join(''));
        const now = [...body.querySelectorAll('p')];
        if (now.length === want.length && now.every((p, i) => read(p) === want[i])) {
          const spots = (spot) => {
            if (!old.includes(spot.p)) return null;
            if (kept && spot.p === kept.p) return { p: now[first + kept.i], off: spot.off };
            return { p: now[Math.min(first + (kept && kept.i === 0 ? 1 : 0), now.length - 1)], off: 0 };
          };
          return { spotOf: spots };
        }
        if (inserted && body.innerHTML !== was) {
          document.execCommand('undo');
          log(entry.id, `replaceParagraphs was undone: ${now.length} paragraphs came out where ${want.length} were meant, or one of them reads otherwise`);
        }
        return null;
      });
    } finally {
      if (lifted) body.contentEditable = 'false';
    }
    return change ? { ok: true } : refused('blocked');
  }

  // Highlights. A plugin marks places under a name of its own, which the
  // page's CSS highlights hold as plugin-<id>-<name>, and the plugin's own
  // stylesheet styles with ::highlight(plugin-<id>-<name>). The CSS
  // Highlight API marks text without touching the page, so nothing reaches
  // the chapter's HTML, its file or the writer's undo. The host keeps the
  // places: drawing the chapters anew ends every Range into them, so on each
  // rendered they are built again (see emit). Between drawings the Ranges
  // move with the writer's typing, but the places kept do not.
  const HIGHLIGHT_NAME = /^[a-z][a-z0-9-]{0,31}$/;
  const keyOf = (entry, name) => `plugin-${entry.id}-${name}`;
  // Each key in use, by the plugin using it. Plugin ab's c-d and plugin
  // ab-c's d are one key, plugin-ab-c-d: it is the first one's until it
  // clears it.
  const keyHolders = new Map(); // key -> entry

  // the page's CSS highlights; null where there is no CSS Highlight API
  function cssHighlights() {
    return window.CSS && CSS.highlights && window.Highlight ? CSS.highlights : null;
  }

  // One of a plugin's highlights built from its places. A place not on the
  // page is left out, and counted on the console rather than in
  // neo-errors.log, a file in the synced library: this runs on every
  // rendered. paras is rangesOfPlaces' own.
  function paint(entry, name, paras) {
    const store = cssHighlights();
    const places = entry.highlights.get(name);
    if (!store || !places) return;
    const { ranges, missed } = rangesOfPlaces(places, paras);
    if (missed) console.debug(`plugin ${entry.id}: highlight ${name}: ${missed} of ${places.length} places are not on the page, so they are left out`);
    const marks = new Highlight();
    for (const range of ranges) marks.add(range);
    store.set(keyOf(entry, name), marks);
  }

  // every plugin's highlights built again, with each chapter's paragraphs
  // looked up once
  function repaint() {
    const paras = new Map();
    for (const entry of registry.values()) {
      for (const name of entry.highlights.keys()) paint(entry, name, paras);
    }
  }

  function unpaint(entry, name) {
    const key = keyOf(entry, name);
    entry.highlights.delete(name);
    if (keyHolders.get(key) === entry) keyHolders.delete(key);
    const store = cssHighlights();
    if (store) store.delete(key);
  }

  function unpaintAll(entry) {
    for (const name of [...entry.highlights.keys()]) unpaint(entry, name);
  }

  // highlight(name, places): the places marked under the name, in place of
  // what it marked before; an empty list clears it. Only the open book's
  // chapters can be marked, so with no book open nothing is kept.
  function highlight(entry, name, places) {
    if (typeof name !== 'string' || !HIGHLIGHT_NAME.test(name)) throw new TypeError(`a highlight's name is a lower-case name such as "claims", not ${shown(name)}`);
    if (!Array.isArray(places)) throw new TypeError(`highlight('${name}') takes a list of places, not ${shown(places)}`);
    const bad = places.findIndex((place) => !validPlace(place));
    if (bad >= 0) throw new TypeError(`highlight('${name}') takes a list of places, and item ${bad} is not a place, { chId, pIdx, off, len, scroll? } with whole numbers: ${shown(places[bad])}`);
    const key = keyOf(entry, name);
    const holder = keyHolders.get(key);
    if (holder && holder !== entry) throw new TypeError(`the highlight ${key} is plugin ${holder.id}'s; plugin ${entry.id} needs another name`);
    if (entry.disposed) return;
    if (!places.length || !openedBook()) {
      unpaint(entry, name);
      return;
    }
    // copies, so the plugin changing its own objects later changes nothing
    entry.highlights.set(name, places.map(({ chId, pIdx, off, len }) => ({ chId, pIdx, off, len })));
    keyHolders.set(key, entry);
    paint(entry, name, new Map());
  }

  // Holds. A plugin holds chapters of the open book that the writer can
  // read, select and copy but not type in: a page that takes suggestions
  // rather than edits. A held chapter's body is not editable, as NEO's own
  // contents page is not, so no key, paste, cut, drop, spelling fix or input
  // method reaches it. Chapters drawn anew are held again on rendered, and
  // resetNativeUndo (app.js) asks held() when it makes a body editable once
  // more. Only typing stops: NEO's other ways into a chapter (Find and
  // Replace, moving outline cards, a chapter from another device) still
  // reach it. A page that cannot be typed in draws no caret and moves none
  // for the keys, so the host does both (see moveIn and drawCaret). A
  // chapter is held while any plugin holds it; a hold names no book, so it
  // goes when the book closes, as highlights do.
  function isHeld(chId) {
    if (!openedBook()) return false;
    for (const entry of registry.values()) if (!entry.disposed && entry.holds.has(chId)) return true;
    return false;
  }

  // Each chapter on the page made editable or not, and marked data-held on
  // its section (outside the body, so captureBody never saves it), as the
  // holds now say. Only a body the writer could type in is held, and only a
  // held one let go: a contents page is never made editable.
  let marked = false; // whether any chapter on the page is marked held
  function markHolds() {
    if (!marked && ![...registry.values()].some((entry) => entry.holds.size)) return;
    if (!drawn()) return;
    marked = false;
    for (const chapter of document.querySelectorAll('#chapters .chapter')) {
      const body = chapter.querySelector('.chapter-body');
      if (!body) continue;
      const held = isHeld(chapter.dataset.id);
      if (held) {
        marked = true;
        if (body.isContentEditable) {
          body.contentEditable = 'false';
          chapter.dataset.held = '';
        }
      } else if (chapter.hasAttribute('data-held')) {
        body.contentEditable = 'true';
        delete chapter.dataset.held;
      }
    }
    drawCaret();
  }

  // hold(chIds): the chapters this plugin holds, in place of those it held
  // before; an empty list lets them go. With no book open nothing is kept.
  function hold(entry, chIds) {
    if (!Array.isArray(chIds) || chIds.some((id) => typeof id !== 'string' || !id)) {
      throw new TypeError(`hold takes a list of chapter ids, not ${shown(chIds)}`);
    }
    if (entry.disposed) return;
    entry.holds = new Set(openedBook() ? chIds : []);
    markHolds();
  }

  // The held chapter body the selection's focus lies in, or null
  function heldBodyOfSelection() {
    const sel = getSelection();
    if (!sel.rangeCount) return null;
    const node = sel.focusNode;
    const el = node && node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    const body = el && el.closest ? el.closest('#chapters .chapter-body') : null;
    return body && !body.isContentEditable && body.closest('.chapter[data-held]') ? body : null;
  }

  // The keys that move the caret, on a held chapter, moved through
  // Selection.modify, which works where nothing is editable: arrows by
  // letter and line, with Alt (Ctrl off a Mac) by word, Home and End (⌘ and
  // an arrow on a Mac) to the line's ends, and Shift to select as it goes.
  function moveIn(e) {
    if (e.defaultPrevented || !heldBodyOfSelection()) return;
    const MAC = /Mac/.test(navigator.platform);
    const target = e.target;
    if (target && (target.isContentEditable || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement)) return;
    const wordMod = MAC ? e.altKey : e.ctrlKey;
    const lineMod = MAC && e.metaKey;
    let direction;
    let granularity;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      direction = e.key === 'ArrowLeft' ? 'backward' : 'forward';
      granularity = lineMod ? 'lineboundary' : wordMod ? 'word' : 'character';
      if ((MAC && e.ctrlKey) || (!MAC && (e.altKey || e.metaKey))) return;
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      direction = e.key === 'ArrowUp' ? 'backward' : 'forward';
      granularity = 'line';
    } else if (e.key === 'Home' || e.key === 'End') {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      direction = e.key === 'Home' ? 'backward' : 'forward';
      granularity = 'lineboundary';
    } else {
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    getSelection().modify(e.shiftKey ? 'extend' : 'move', direction, granularity);
  }

  // The caret on a held chapter, drawn as the host's own highlight,
  // neo-held-caret (styles.css), over the letter after it, or the one
  // before it at a paragraph's end. Only a collapsed selection is drawn.
  function drawCaret() {
    const store = cssHighlights();
    if (!store) return;
    const body = heldBodyOfSelection();
    const sel = getSelection();
    const spot = body && sel.isCollapsed ? spotOf(sel.focusNode, sel.focusOffset) : null;
    const text = spot ? spot.p.textContent : '';
    let from = spot ? spot.off : 0;
    let to = from + (splitsPair(text, from + 1) ? 2 : 1);
    if (spot && to > text.length) {
      to = from;
      from = Math.max(0, from - (splitsPair(text, from - 1) ? 2 : 1));
    }
    const start = spot && from < to ? pointIn(spot.p, from) : null;
    const end = start && pointIn(spot.p, to);
    if (!end) {
      store.delete('neo-held-caret');
      return;
    }
    const range = document.createRange();
    range.setStart(...start);
    range.setEnd(...end);
    store.set('neo-held-caret', new Highlight(range));
  }

  // the open book, a copy; null on the shelf and while a shelf export
  // borrows the book
  function readBook() {
    const book = openedBook();
    return book ? structuredClone(book) : null;
  }

  // a chapter of the open book: its HTML as NEO holds it, and the text of
  // each paragraph, indexed as a place's pIdx counts them. A chapter on the
  // page gives the page's paragraphs, which a place counts against: drawing
  // a chapter heals its text (stray no-break spaces, old placeholder marks),
  // and NEO holds the old HTML until the writer types there.
  function readChapter(chId) {
    const root = rootOf(chId);
    return root && { id: chId, html: get.chapterHTML(chId), paragraphs: [...root.querySelectorAll('p')].map((p) => p.textContent) };
  }

  // what holds a chapter's paragraphs: its body on the page, or its HTML
  // read aside; null for a chapter not in the open book
  function rootOf(chId) {
    const book = openedBook();
    const html = book && book.chapterOrder.includes(chId) ? get.chapterHTML(chId) : undefined;
    if (typeof html !== 'string') return null;
    const inert = document.createElement('template'); // parsed, never run or loaded
    inert.innerHTML = bodyOf(chId) ? '' : html;
    return bodyOf(chId) || inert.content;
  }

  // A pane is a plugin's own tab beside Notes, Outline and Darlings, named
  // plugin:<plugin>:<pane>, with an element on the same paper as theirs for
  // the plugin to fill. switchTab asks showTab first, so NEO never reads or
  // writes a file for a pane. For API 3, side: true makes it a section of
  // the right-hand pane instead, under its title after NEO's own lists:
  // styles.css shows it wherever NEO's Notes & Comments list shows, so it
  // sits beside the manuscript and goes on the Notes, Outline and Darlings
  // tabs, where that pane holds their own lists. Tabs and sections share
  // one set of ids.
  const PANE_ID = /^[a-z][a-z0-9-]{0,31}$/;
  const PANE_KEYS = ['id', 'title', 'side'];
  const PANE_KEYS_V7 = [...PANE_KEYS, 'nav'];
  function checkPane(entry, spec, apiVersion) {
    const { id, title } = spec || {};
    if (typeof id !== 'string' || !PANE_ID.test(id)) throw new TypeError(`a pane's id is a lower-case name such as "notes-index", not ${text(id)}`);
    if (typeof title !== 'string' || !title.trim()) throw new TypeError(`pane ${id} needs a title`);
    if (entry.panes.has(id)) throw new TypeError(`pane ${id} is added already`);
    // API 1 and 2 took any other keys and ignored them, and still do
    if (apiVersion >= 3) checkPlace(spec, apiVersion);
  }
  // where a pane goes: its side (API 3) and nav (API 7), and no other key
  function checkPlace(spec, apiVersion) {
    const { id, side, nav } = spec;
    const odd = Object.keys(spec).find((key) => !(apiVersion >= 7 ? PANE_KEYS_V7 : PANE_KEYS).includes(key));
    if (odd !== undefined) throw new TypeError(`pane ${id} takes ${apiVersion >= 7 ? 'id, title, side and nav' : 'id, title and side'}, not ${text(odd)}`);
    if (side !== undefined && typeof side !== 'boolean') throw new TypeError(`pane ${id}'s side is true or false, not ${shown(side)}`);
    // API 7: nav: true makes the pane a tab of the left-hand pane, beside Chapters
    if (apiVersion >= 7) {
      if (nav !== undefined && typeof nav !== 'boolean') throw new TypeError(`pane ${id}'s nav is true or false, not ${shown(nav)}`);
      if (nav && side) throw new TypeError(`pane ${id} is either a nav tab or a side section, not both`);
    }
  }
  function addPane(entry, spec, apiVersion) {
    checkPane(entry, spec, apiVersion);
    const { id, title, side } = spec;
    const v3 = apiVersion >= 3;
    const nav = apiVersion >= 7 && spec.nav; // an older plugin's nav is a key it was always free to pass
    const element = document.createElement('div');
    const pane = { name: `plugin:${entry.id}:${id}`, title, element, tab: null, section: null, nav: null };
    const show = () => showPane(entry, pane);
    const made = apiVersion >= 5 ? Object.freeze({ element, show, wide: (on) => wide(entry, pane, on) })
      : v3 ? Object.freeze({ element, show }) : Object.freeze({ element });
    if (entry.disposed) return made;
    if (nav) {
      element.className = 'plugin-nav-body';
      pane.nav = get.navTabs.add({ id: `${entry.id}-${id}`, label: title, panel: element });
    } else if (v3 && side) {
      const section = document.createElement('section');
      section.className = 'plugin-side';
      section.dataset.plugin = entry.id;
      section.dataset.pane = id;
      const head = document.createElement('h2');
      head.className = 'plugin-side-title';
      head.id = `plugin-side-${entry.id}-${id}`;
      head.textContent = title;
      section.setAttribute('aria-labelledby', head.id);
      element.className = 'plugin-side-body';
      section.append(head, element);
      document.getElementById('side-pane').appendChild(section);
      pane.section = section;
    } else {
      const tab = document.createElement('div');
      tab.className = 'tab';
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', 'false');
      tab.tabIndex = 0;
      tab.dataset.tab = pane.name;
      tab.textContent = title;
      tab.addEventListener('click', () => get.switchTab(pane.name));
      // Enter or Space opens it, as they open NEO's own tabs
      tab.addEventListener('keydown', (e) => {
        if (e.metaKey || e.ctrlKey || e.altKey || (e.key !== 'Enter' && e.key !== ' ')) return;
        e.preventDefault();
        tab.click();
      });
      element.className = 'plugin-pane';
      element.hidden = true;
      document.getElementById('tabs').appendChild(tab);
      document.getElementById('aux-paper').appendChild(element);
      pane.tab = tab;
    }
    entry.panes.set(id, pane);
    return made;
  }

  // A pane brought in front of the writer, for a plugin answering the
  // writer's own action (a click on its highlight, a command): a tab is
  // switched to, and a section's pane opened with the section scrolled into
  // view. A section is shown only where styles.css shows it, so on the
  // Notes, Outline and Darlings tabs nothing moves and the answer is false;
  // so too with no book open, or once the plugin is disposed. A nav tab
  // (API 7) opens the left-hand pane and selects the tab.
  function showPane(entry, pane) {
    if (entry.disposed || !openedBook()) return false;
    if (pane.tab) {
      get.switchTab(pane.name);
      return true;
    }
    if (pane.nav) {
      document.getElementById('nav-pane').classList.add('open');
      pane.nav.select();
      return true;
    }
    if (getComputedStyle(pane.section).display === 'none') return false;
    document.getElementById('side-pane').classList.add('open');
    pane.section.scrollIntoView({ block: 'nearest' });
    return true;
  }

  // API 5: a side section asks for a wider right-hand pane (#side-pane.wide
  // in styles.css) while the writer works in it, and lets it go when done.
  // The pane is wide while any section asks; an ask is undone by one
  // wide(false), however often it was made, and goes with its plugin. A tab
  // has no width of its own to give, so asking for one is a TypeError.
  const wideAsks = new Set();
  const markWide = () => document.getElementById('side-pane').classList.toggle('wide', wideAsks.size > 0);
  function wide(entry, pane, on) {
    if (typeof on !== 'boolean') throw new TypeError(`wide takes true or false, not ${shown(on)}`);
    if (!pane.section && !entry.disposed) throw new TypeError(`pane ${pane.name} is a tab; only a side section widens the right-hand pane`);
    if (entry.disposed) return;
    if (on) wideAsks.add(pane);
    else wideAsks.delete(pane);
    markWide();
  }

  // switchTab's hook, on every switch away from the manuscript: every pane
  // is hidden but the one named, which is shown under its title. False when
  // the tab is not a pane, for switchTab to go on with its own.
  function showTab(name) {
    let shown = null;
    for (const entry of registry.values()) {
      for (const pane of entry.panes.values()) {
        if (!pane.tab) continue; // a section of the right-hand pane
        pane.element.hidden = pane.name !== name;
        if (pane.name === name) shown = pane;
      }
    }
    if (!shown) return false;
    document.getElementById('aux-title').textContent = shown.title;
    return true;
  }

  // Commands: the Plugins menu (plugins-main.js) lists those each plugin.json
  // declares, and the plugin binds one handler to each
  function addCommand(entry, commandId, run) {
    const manifest = listed().find((m) => m.id === entry.id);
    const commands = manifest && Array.isArray(manifest.commands) ? manifest.commands : [];
    if (!commands.some((c) => c && c.id === commandId)) {
      throw new TypeError(`the plugin.json of ${entry.id} declares no command ${text(commandId)}`);
    }
    if (typeof run !== 'function') throw new TypeError(`addCommand('${commandId}') needs a function`);
    if (entry.disposed) return;
    if (entry.commands.has(commandId)) throw new TypeError(`command ${commandId} is bound already`);
    entry.commands.set(commandId, run);
  }

  // for the command palette: the commands with something bound to them now
  function commands() {
    return listed().flatMap((m) => (Array.isArray(m.commands) ? m.commands : [])
      .filter((c) => c && registry.has(m.id) && registry.get(m.id).commands.has(c.id))
      .map((c) => ({ plugin: m.id, id: c.id, title: c.title })));
  }

  // onMenu's hook: a click in the Plugins menu. A handler that throws or
  // rejects is logged, every time, since the writer asked for each run, and
  // handed to whoever asked to hear of it.
  function runCommand(pluginId, commandId, failed = () => {}) {
    const entry = registry.get(pluginId);
    const run = entry && entry.commands.get(commandId);
    if (!run) {
      log(pluginId, `the Plugins menu asked for ${text(commandId)}, and nothing is bound to it`);
      return;
    }
    call(run, undefined, (err) => { log(pluginId, err); failed(err); });
  }

  // A plugin's status: one quiet line among the counters, in a slot of its
  // own, made the first time it has something to say. '' hides it.
  function setStatus(entry, value) {
    if (typeof value !== 'string') throw new TypeError(`status takes a string, not ${text(value)}`);
    if (entry.disposed) return;
    let slot = entry.status;
    if (!slot) {
      if (!value) return;
      slot = entry.status = document.createElement('div');
      slot.className = 'plugin-status';
      slot.dataset.plugin = entry.id;
      statusPlace().appendChild(slot);
    }
    // the text node's own text changes, as app.js's setText does for the
    // counters: a new node would end the writer's undo run
    const node = slot.firstChild;
    if (node && node.nodeType === Node.TEXT_NODE && !node.nextSibling) {
      if (node.data !== value) node.data = value;
    } else {
      slot.textContent = value;
    }
    slot.hidden = !value;
  }

  // the counters are the book's, so the Notes screen has a line of its own
  const onNotes = () => !!window.NeoNotes && window.NeoNotes.isOpen();
  const statusPlace = () => document.getElementById(onNotes() ? 'notes-status' : 'counters');

  // what activate(neo) receives: API 1, and where, go, replace and
  // highlight from API 2 on
  function apiFor(entry, apiVersion) {
    const api = {
      // a call to this plugin's own main half (plugins-main.js), answered
      // by the handler it took for the channel. The id filled in here keeps
      // a plugin from reaching another's half by mistake. It is no wall:
      // every plugin's script runs in this page and can call
      // window.neo.pluginInvoke with any id.
      async invoke(channel, payload) {
        if (entry.disposed) throw madeFor(entry.id, new Error(`plugin ${entry.id} is not active, so it cannot invoke ${channel}`));
        try {
          return await window.neo.pluginInvoke(entry.id, channel, payload);
        } catch (err) {
          // The Error that crosses the bridge belongs to no plugin. One made
          // here, with its message, is this plugin's (see madeFor).
          throw madeFor(entry.id, new Error(err && err.message !== undefined ? err.message : text(err)));
        }
      },
      on(event, fn) {
        if (!known(event, apiVersion)) throw new TypeError(`no plugin event is called ${event}`);
        if (typeof fn !== 'function') throw new TypeError(`on('${event}') needs a function`);
        if (entry.disposed) return () => {};
        if (!entry.listeners.has(event)) entry.listeners.set(event, new Set());
        entry.listeners.get(event).add(fn);
        return () => {
          const set = entry.listeners.get(event);
          if (set) set.delete(fn);
        };
      },
      book: readBook,
      chapter: readChapter,
      addPane: (spec) => addPane(entry, spec, apiVersion),
      addCommand: (commandId, run) => addCommand(entry, commandId, run),
      status: (value) => setStatus(entry, value)
    };
    if (apiVersion >= 2) {
      api.where = where;
      // a plugin that failed to activate moves the writer nowhere
      api.go = (place) => go(place, entry);
      api.replace = (place, expectedText, newText) => replace(entry, place, expectedText, newText);
      // nor marks anything
      api.highlight = (name, places) => highlight(entry, name, places);
    }
    // nor holds anything
    if (apiVersion >= 3) api.hold = (chIds) => hold(entry, chIds);
    // nor opens anything
    if (apiVersion >= 4) api.open = (bookId) => open(entry, bookId);
    if (apiVersion >= 6) {
      api.paragraphHTML = paragraphHTML;
      api.saveChapter = (chId) => saveChapter(entry, chId);
      api.replaceParagraphs = (at, expected, paragraphs) => replaceParagraphs(entry, at, expected, paragraphs);
    }
    // nor takes the page column
    if (apiVersion >= 7) {
      api.column = () => columnOf(entry);
      api.notes = () => notesOf(entry);
    }
    // nor makes a book
    if (apiVersion >= 8) api.addBook = (draft) => addBook(entry, draft);
    // nor changes one
    if (apiVersion >= 9) api.setHub = (id) => setHub(entry, id);
    return Object.freeze(api);
  }

  // Opens a book of the library, on a shelf or not, as the writer would:
  // back to the shelf, which saves and closes the open book, then the book.
  // Resolves true once it is the open book (at once when it already is),
  // false when it did not open (it does not read, or the plugin failed to
  // activate), which leaves the writer on the shelf.
  function open(entry, bookId) {
    if (typeof bookId !== 'string' || !bookId) throw new TypeError(`open takes a book's id, not ${shown(bookId)}`);
    if (entry.disposed || !get || typeof get.openBook !== 'function') return Promise.resolve(false);
    return Promise.resolve(get.openBook(bookId)).then((opened) => opened === true, (err) => {
      log(entry.id, `open ${bookId} failed: ${err && err.message !== undefined ? err.message : text(err)}`);
      return false;
    });
  }

  // Makes a whole book from a draft (BookDraft, src/store/types.ts), by the
  // writer's current name, and puts it on that name's first shelf. Resolves
  // with { id, shelved } once the book is on the disk: shelved is false when
  // the shelf would not take it, and the book is there all the same, so a
  // plugin that asks again makes a second one. Rejects when no book was made.
  async function addBook(entry, draft) {
    if (!draft || typeof draft !== 'object' || Array.isArray(draft)) throw madeFor(entry.id, new TypeError(`addBook takes a book, not ${shown(draft)}`));
    if (entry.disposed) throw madeFor(entry.id, new Error('addBook: the plugin failed to activate'));
    try {
      const { id, shelved } = await get.addBook(draft);
      return { id, shelved };
    } catch (err) {
      throw madeFor(entry.id, err instanceof Error ? err : new Error(String(err)));
    }
  }

  // a page under projects/ whose path stays there, as the page store takes one (src/hoard/pages/identity.ts)
  function isHub(id) {
    if (typeof id !== 'string' || !id.endsWith('.html') || /[\\\p{Cc}]/u.test(id)) return false;
    const [tree, ...path] = id.split('/');
    return tree === 'projects' && path.length > 0 && path.every((s) => s && !s.startsWith('.'));
  }

  // Names the open book's hub, or takes it off with null, and resolves once
  // the book is saved so. It is the one field of a book a plugin can set.
  // Rejects, with the book as it was, when no book is open or it did not save.
  async function setHub(entry, id) {
    if (id !== null && !isHub(id)) throw madeFor(entry.id, new TypeError(`setHub takes a page under projects/, or null, not ${shown(id)}`));
    if (entry.disposed) throw madeFor(entry.id, new Error('setHub: the plugin failed to activate'));
    if (!openedBook()) throw madeFor(entry.id, new Error('setHub: no book is open'));
    try {
      await get.setHub(id);
    } catch (err) {
      throw madeFor(entry.id, err instanceof Error ? err : new Error(String(err)));
    }
  }

  // API 7: the page column, a region of the host's beside the manuscript (split-column.js).
  // There is one, so every plugin's column() answers with its handle on the same element; a plugin
  // that takes it makes the column's shortcut work, and gives the column back (closed, emptied)
  // when it is disposed. onClose and onResize hang off the plugin's entry and go with it.
  function columnOf(entry) {
    if (entry.column) return entry.column.handle;
    const split = window.NeoSplit;
    if (!split || !split.element) throw new TypeError('this window has no page column');
    const watch = { closers: new Set(), resizers: new Set() };
    const listener = (set, name) => (fn) => {
      if (typeof fn !== 'function') throw new TypeError(`${name} takes a function, not ${shown(fn)}`);
      if (entry.disposed) return () => {};
      set.add(fn);
      return () => { set.delete(fn); };
    };
    const handle = Object.freeze({
      element: split.element,
      open() {
        if (entry.disposed) return false;
        split.open();
        return split.isOpen();
      },
      close() { if (!entry.disposed) split.close(); },
      isOpen: () => !entry.disposed && split.isOpen(),
      onClose: listener(watch.closers, 'onClose'),
      onResize: listener(watch.resizers, 'onResize')
    });
    entry.column = { handle, ...watch };
    if (!entry.disposed) split.setAvailable(true);
    return handle;
  }

  // What the column tells the plugins that took it, and every plugin that listens for the events
  function columnHeard(kind, detail) {
    for (const entry of registry.values()) {
      if (entry.disposed || !entry.column) continue;
      const set = kind === 'close' ? entry.column.closers : entry.column.resizers;
      for (const fn of [...set]) call(fn, detail, (err) => logFailure(entry.id, fn, err, 'listener', `column-${kind}`));
    }
  }
  function watchColumn() {
    const split = window.NeoSplit;
    if (!split || !split.on) return;
    split.on('open', () => dispatch(listenersOf('column-open'), {}));
    split.on('close', () => {
      dispatch(listenersOf('column-close'), {});
      columnHeard('close', {});
    });
    split.on('resize', (detail) => columnHeard('resize', { width: detail.width }));
  }

  // A disposed plugin that held the column hands it back: when no live plugin holds it, it is
  // closed, emptied and its shortcut does nothing.
  function releaseColumn(entry) {
    if (!entry.column) return;
    entry.column.closers.clear();
    entry.column.resizers.clear();
    if ([...registry.values()].some((e) => e !== entry && !e.disposed && e.column)) return;
    const split = window.NeoSplit;
    split.setAvailable(false);
    split.element.replaceChildren();
  }

  // API 7: the Notes screen, the host's other region (notes-screen.js), which shows when no book
  // is open. As with the column there is one, every plugin's notes() answers with it, and a plugin
  // that takes it makes the Books | Notes switch show until it is disposed.
  function notesOf(entry) {
    if (entry.notes) return entry.notes;
    const notes = window.NeoNotes;
    if (!notes) throw new TypeError('this window has no Notes screen');
    entry.notes = Object.freeze({ list: notes.list, page: notes.page, isOpen: () => !entry.disposed && notes.isOpen(),
      showPage: () => { if (!entry.disposed) notes.showPage(); }, showList: () => { if (!entry.disposed) notes.showList(); } });
    if (!entry.disposed) notes.setFilled(true);
    return entry.notes;
  }
  function watchNotes() {
    if (!window.NeoNotes) return;
    for (const kind of ['open', 'close']) {
      window.NeoNotes.on(kind, () => {
        for (const entry of registry.values()) if (entry.status) statusPlace().appendChild(entry.status);
        dispatch(listenersOf(`notes-${kind}`), {});
      });
    }
  }
  function releaseNotes(entry) {
    if (!entry.notes || [...registry.values()].some((e) => e !== entry && !e.disposed && e.notes)) return;
    window.NeoNotes.list.replaceChildren();
    window.NeoNotes.page.replaceChildren();
    window.NeoNotes.setFilled(false);
  }
  // Tells the Notes screen, which may be waiting for a plugin to fill it, that every one has had its
  // turn: its script has run, or would not load, and its activate has settled
  function tellLoaded(turns) {
    if (!window.NeoNotes) return;
    Promise.all(turns).then(() => Promise.allSettled([...registry.values()].map((entry) => entry.activated)))
      .then(() => window.NeoNotes.pluginsLoaded());
  }

  function dropStyle(id) {
    const link = styles.get(id);
    if (link) link.remove();
    styles.delete(id);
  }

  function dispose(entry) {
    entry.disposed = true;
    entry.listeners.clear();
    entry.commands.clear();
    unpaintAll(entry);
    if (entry.holds.size) {
      entry.holds.clear();
      markHolds();
    }
    for (const pane of entry.panes.values()) {
      if (pane.nav) {
        pane.nav.remove(); // back to Chapters if the writer was on it
        continue;
      }
      if (pane.section) {
        pane.section.remove();
        if (wideAsks.delete(pane)) markWide();
        continue;
      }
      pane.tab.remove();
      pane.element.remove();
      // the writer was looking at it: back to the page. Should that fail,
      // it is logged and the rest of the plugin's things still go.
      if (openedBook() && get.currentTab() === pane.name) {
        try {
          get.switchTab('manuscript');
        } catch (err) {
          log(entry.id, `its pane could not give way to the manuscript: ${text(err)}`);
        }
      }
    }
    entry.panes.clear();
    releaseColumn(entry);
    releaseNotes(entry);
    if (entry.status) entry.status.remove();
    entry.status = null;
    dropStyle(entry.id);
  }

  // A plugin that fails to activate loses whatever it added, and the error
  // goes to the log, never in front of the writer. The error is logged
  // first, so nothing that goes wrong while its things are taken away can
  // lose it.
  function fail(entry, err) {
    log(entry.id, err);
    dispose(entry);
  }

  function register(plugin) {
    const id = plugin && plugin.id;
    const manifest = listed().find((m) => m.id === id);
    // A refused plugin's stylesheet goes too, unless the plugin is already
    // working and this was a stray second register. The script calling
    // register is the plugin listed under its URL, whatever id it gives: its
    // stylesheet goes too if that plugin has not registered.
    const refuse = (why) => {
      if (!registry.has(id)) dropStyle(id);
      const own = document.currentScript && scriptIds.get(document.currentScript.src);
      if (own !== undefined && !registry.has(own)) dropStyle(own);
      log(id, `${why}, so it is not activated`);
    };
    if (!manifest) return refuse('not among the plugins NEO found at launch');
    if (plugin.apiVersion !== manifest.apiVersion || !API_VERSIONS.includes(plugin.apiVersion)) {
      return refuse(`apiVersion ${plugin.apiVersion}, where its plugin.json says ${manifest.apiVersion} and this NEO knows ${API_VERSIONS.join(', ')}`);
    }
    if (typeof plugin.activate !== 'function') return refuse('no activate function');
    if (registry.has(id)) return refuse('registered already');
    const entry = { id, listeners: new Map(), panes: new Map(), commands: new Map(), highlights: new Map(), holds: new Set(), status: null, told: 0, disposed: false };
    registry.set(id, entry);
    let result;
    try {
      result = plugin.activate(apiFor(entry, plugin.apiVersion));
    } catch (err) {
      fail(entry, err);
      return;
    }
    // A plugin whose script came after the book opened still hears of it,
    // once activate has settled: an async one may subscribe after an await
    const catchUp = () => {
      const book = openedBook();
      if (book && entry.told !== openings) tellOpen([entry], { bookId: book.id });
    };
    if (result && typeof result.then === 'function') entry.activated = result.then(catchUp, (err) => fail(entry, err));
    else catchUp();
  }

  // Runs once, at the end of app.js: from here on the host can read NEO, so
  // the plugins' stylesheets and scripts go in, the scripts run in the
  // order they were listed. One that will not load is logged and skipped.
  function attach(getters) {
    if (get) return;
    get = getters;
    watchColumn();
    watchNotes();
    const turns = [];
    document.addEventListener('selectionchange', () => {
      if (!heard('selection')) return;
      selectionMoved = true;
      nextFrame();
    });
    document.addEventListener('compositionstart', () => { composing = true; }, true);
    // the caret on a held chapter: moved by the host, and drawn
    window.addEventListener('keydown', moveIn, true);
    document.addEventListener('selectionchange', () => {
      if (cssHighlights() && (CSS.highlights.has('neo-held-caret') || heldBodyOfSelection())) drawCaret();
    });
    document.addEventListener('compositionend', () => { composing = false; }, true);
    for (const m of listed()) {
      if (m.styleUrl) {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = m.styleUrl;
        link.onerror = () => log(m.id, `could not load ${m.styleUrl}`);
        document.head.appendChild(link);
        styles.set(m.id, link);
      }
      const script = document.createElement('script');
      script.src = m.rendererUrl;
      script.async = false;
      scriptIds.set(script.src, m.id);
      turns.push(new Promise((resolve) => {
        script.onload = resolve;
        // a plugin whose script will not load never registers
        script.onerror = () => {
          dropStyle(m.id);
          log(m.id, `could not load ${m.rendererUrl}`);
          resolve();
        };
      }));
      document.body.appendChild(script);
    }
    tellLoaded(turns);
  }

  // The id of the plugin an error comes from, or undefined. An error in a
  // plugin's script is that plugin's. One thrown in this file, as when the
  // host refuses what a plugin's own later callback (a timer, an event
  // handler) called it with, is the plugin of the first frame of its stack
  // that lies in a plugin's script. Any other is NEO's.
  function pluginOfError(e) {
    if (scriptIds.has(e.filename)) return scriptIds.get(e.filename);
    return hostUrl && e.filename === hostUrl && e.error ? pluginOfStack(e.error.stack) : undefined;
  }

  // The id of the plugin a stack belongs to, or undefined. Its frames that
  // name a script are read from the top: a plugin's script is that plugin's,
  // and this file is the host answering a call, so the stack goes on to the
  // plugin's script below. Any other script before the plugin's (NEO's own
  // code, whether it awaits the plugin or the plugin's call reached it) makes
  // the stack NEO's.
  function pluginOfStack(stack) {
    if (typeof stack !== 'string') return undefined;
    // a frame is "at fn (url:line:col)", "at url:line:col" or, for an
    // anonymous async function, "at async url:line:col"; one that names no
    // script ("at new Promise (<anonymous>)") has no url to give
    const urls = [];
    for (const line of stack.split('\n')) {
      const frame = /^\s*at (?:async )?(?:.*? \()?(.*?):\d+:\d+\)?$/.exec(line);
      if (frame && !frame[1].startsWith('<')) urls.push(frame[1]);
    }
    for (const url of urls) {
      if (scriptIds.has(url)) return scriptIds.get(url);
      if (url !== hostUrl) return undefined;
    }
    return undefined;
  }

  // An error thrown in a plugin's script outside the host's calls, such as
  // from its top level before it registers. It is logged under the plugin's
  // name and goes no further, so NEO's net for errors (app.js, which listens
  // after this file) does not tell the writer. A plugin that never
  // registered loses its stylesheet, as one that fails to activate does.
  // Only the first of a plugin's errors in a minute is logged (logFailure).
  const scriptKeys = new Map(); // plugin id -> the key its script's errors count under
  function logStray(id, err) {
    if (!scriptKeys.has(id)) scriptKeys.set(id, {});
    logFailure(id, scriptKeys.get(id), err, "plugin's script");
  }
  function onScriptError(e) {
    const id = pluginOfError(e);
    if (id === undefined) return;
    e.stopImmediatePropagation();
    if (!registry.has(id)) dropStyle(id);
    logStray(id, e.error || `${e.message} @ ${e.filename}:${e.lineno}`);
  }
  window.addEventListener('error', onScriptError);

  // The Errors the host rejects a plugin's call with (invoke, replace), by the
  // id of the plugin it was called for. A plugin that drops the promise, as
  // in a listener that does not await its invoke, leaves the rejection to the
  // page, where NEO's net would log it every time and tell the writer.
  const reasons = new WeakMap();
  function madeFor(id, err) {
    reasons.set(err, id);
    return err;
  }

  // A rejection nobody handles is a plugin's when the host made it for the
  // plugin, or its stack is the plugin's (pluginOfStack: a callback of its
  // own that throws). It is logged under the plugin's name, with the limit of
  // its script's errors, and goes no further. Any other is NEO's, left to its
  // net.
  function onRejection(e) {
    const reason = e.reason;
    const object = !!reason && (typeof reason === 'object' || typeof reason === 'function');
    const id = object && reasons.has(reason) ? reasons.get(reason) : object ? pluginOfStack(reason.stack) : undefined;
    if (id === undefined) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    logStray(id, reason);
  }
  window.addEventListener('unhandledrejection', onRejection);

  // validPlace, for a plugin to check a place before it hands it over
  // held, for app.js to ask when it makes a chapter editable
  window.NeoPlugins = Object.freeze({ apiVersions: API_VERSIONS, register, emit, attach, showTab, runCommand, commands, validPlace, held: isHeld });
})();
