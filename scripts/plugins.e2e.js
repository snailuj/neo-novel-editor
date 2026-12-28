// End-to-end tests for the plugin host in the window (plugins.js), on a
// throwaway library, with the fixture plugins in scripts/fixtures/plugins:
// probe writes down every event and adds a pane, a command and a status;
// broken adds the same and throws while it activates; late registers only
// when asked; missing-script has no script at all; old-api, written for
// API 1, adds nothing (scripts/plugin-edits.e2e.js reads what it was handed);
// maker, written for API 9, makes books and names their hubs;
// and fleeting registers only when scripts/plugin-edits.e2e.js asks.
// Run with `npm run test:plugins`.

'use strict';

const { app, BrowserWindow, Menu } = require('electron');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { isolate } = require('./isolate-test-app.js');

// A folder of its own for each run. Chromium writes to its profile until
// the process is gone, so a run can't remove its own; it removes those of
// earlier runs whose process has ended instead, leaving any still running.
for (const name of fs.readdirSync(os.tmpdir())) {
  const pid = /^neo-plugins-test-(\d+)-/.exec(name);
  if (!pid || +pid[1] === process.pid) continue;
  try { process.kill(+pid[1], 0); continue; } catch (err) { if (err.code === 'EPERM') continue; }
  fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true });
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `neo-plugins-test-${process.pid}-`));
const LIBRARY = path.join(tmp, 'NEO Library');
// before main.js loads: nothing the run does reaches the developer's folders, library,
// programs or network (see isolate-test-app.js)
isolate(tmp, { userData: path.join(tmp, 'app'), documents: tmp });
fs.mkdirSync(LIBRARY);
// hintShown: the once-per-library Enter hint would otherwise fill #hint
fs.writeFileSync(path.join(LIBRARY, 'library.json'), JSON.stringify({
  authorName: '', penNames: [], firstRunDone: true, moreFeatures: true, pageTheme: 'night', hintShown: true,
  shelves: [{ id: 'shelf-1', name: 'Works in Progress', bookIds: [] }]
}));
// Windows stops a window's animation frames while it counts the window as
// covered, even a focused one, and the selection and chapter-change events
// come once a frame: the test window counts as uncovered whatever lies on it
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
// the fixture plugins, found the way a developer's own would be
process.env.NEO_PLUGIN_DIRS = 'scripts/fixtures/plugins';
// everything the window writes to its console, where Chromium reports a
// script the CSP refused
const consoleLines = [];
app.on('web-contents-created', (_e, contents) => {
  contents.on('console-message', (e) => consoleLines.push(String(e.message)));
});
// run from scripts/, NEO's window would look for scripts/index.html
const loadFile = BrowserWindow.prototype.loadFile;
BrowserWindow.prototype.loadFile = function (file, opts) {
  return loadFile.call(this, path.resolve(__dirname, '..', file), opts);
};
require('../main.js');

let wc;
const js = (code) => wc.executeJavaScript(code, true);
const tick = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
const str = JSON.stringify;

// the books imported in main(), each { id, chapters }
let owls;
let other;
// #hint as the plugins left it at launch, before anything else spoke
let hintAtLaunch;

const errorLog = () => {
  try { return fs.readFileSync(path.join(LIBRARY, 'neo-errors.log'), 'utf8'); } catch { return ''; }
};
// the window logs through IPC, so a line lands a moment after it is sent
async function logWith(text) {
  for (let i = 0; i < 60 && !errorLog().includes(text); i++) await tick(50);
  return errorLog();
}
// waits for check() to hold, up to ms
async function until(check, what, ms = 4000) {
  for (const end = Date.now() + ms; Date.now() < end; await tick(50)) if (await check()) return;
  assert.fail(`waited ${ms} ms for ${what}`);
}
// the window's next frame, once anything the host holds for a frame has gone out
const frame = () => js('new Promise((resolve) => requestAnimationFrame(() => resolve()))');
// Two frames: a tab switch is synchronous but for what it leaves to the next
// frame (the side cards), and that can leave more.
const frames = async () => { await frame(); await frame(); };
const chapterFile = (bookId, chId) => fs.readFileSync(path.join(LIBRARY, bookId, 'chapters', chId + '.html'), 'utf8');
// what the probe heard, by event name; selection comes every frame the
// caret moves, so it is left out unless asked for
const heard = (...names) => js(`window.__probe.events.filter(([name]) => ${names.length
  ? `${str(names)}.includes(name)` : `name !== 'selection'`})`);
const forget = () => js('window.__probe.events.length = 0');
// Owls open, for a test that needs it: a test that fails partway can leave
// the shelf or another book, and the tests after it would fail for that. The
// caret goes back to its last place a frame after openBook, so that frame
// is waited for too.
async function owlsOpen() {
  if (await js(`!!book && book.id === ${str(owls.id)}`)) return;
  await js(`openBook(${str(owls.id)})`);
  await frame();
}

// typed as keys
async function type(keys) {
  for (const k of keys) {
    wc.sendInputEvent({ type: 'keyDown', keyCode: k });
    wc.sendInputEvent({ type: 'char', keyCode: k });
    wc.sendInputEvent({ type: 'keyUp', keyCode: k });
  }
  await tick(300);
}

// the caret at the end of a chapter, as a click after its last word leaves it
async function caretAtEnd(chId) {
  await js(`(() => {
    const body = document.querySelector('.chapter[data-id="${chId}"] .chapter-body');
    body.focus();
    const r = document.createRange();
    r.selectNodeContents(body.lastElementChild);
    r.collapse(false);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
  })()`);
  await tick(100);
}

// letters `from` to `to` of a chapter's paragraph `pIdx` selected
async function select(chId, pIdx, from, to) {
  await js(`(() => {
    const body = document.querySelector('.chapter[data-id="${chId}"] .chapter-body');
    body.focus();
    const text = body.querySelectorAll('p')[${pIdx}].firstChild;
    const r = document.createRange();
    r.setStart(text, ${from});
    r.setEnd(text, ${to});
    getSelection().removeAllRanges();
    getSelection().addRange(r);
  })()`);
  await tick(200);
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('registers', async () => {
  assert.notEqual(await js('typeof window.__probe'), 'undefined', 'window.__probe is undefined: the probe never loaded');
  assert.equal(await js('window.__probe.activated'), true);
});

test('refusals', async () => {
  await js(`(() => {
    window.__refused = [];
    NeoPlugins.register({ id: 'stranger', apiVersion: 1, activate() { window.__refused.push('stranger'); } });
    NeoPlugins.register({ id: 'probe', apiVersion: 99, activate() { window.__refused.push('probe'); } });
  })()`);
  const log = await logWith('plugin probe:');
  assert.match(log, /plugin stranger: .*not activated/);
  assert.match(log, /plugin probe: apiVersion 99\b.*not activated/);
  assert.deepEqual(await js('window.__refused'), []);
});

test('a plugin whose script does not load is logged and the rest carry on', async () => {
  const log = await logWith('plugin missing-script:');
  assert.match(log, /plugin missing-script: .*scripts\/fixtures\/plugins\/missing-script\/renderer\.js/);
  assert.equal(await js('window.__probe.activated'), true);
});

test('events', async () => {
  await forget();
  await js(`openBook(${str(owls.id)})`);
  await tick(300);
  await caretAtEnd(owls.chapters[0]);
  await type('Owl');
  await tick(2000);
  const events = await heard();
  const order = events.map(([name]) => name).filter((name, i, all) => name !== all[i - 1]);
  assert.deepEqual(order, ['book-open', 'rendered', 'chapter-change', 'chapter-saved']);
  const first = (name) => events.find(([n]) => n === name)[1];
  assert.deepEqual(first('book-open'), { bookId: owls.id });
  assert.deepEqual(first('rendered'), { bookId: owls.id });
  assert.deepEqual(first('chapter-change'), { bookId: owls.id, chId: owls.chapters[0] });
  const { html, previous, ...ids } = first('chapter-saved');
  assert.deepEqual(ids, { bookId: owls.id, chId: owls.chapters[0] });
  assert.equal(typeof html, 'string');
  assert.equal(typeof previous, 'string');
  assert.match(chapterFile(owls.id, owls.chapters[0]), /Owl/);
});

test('selection', async () => {
  await owlsOpen();
  await forget();
  await select(owls.chapters[0], 0, 4, 13); // "paragraph" in "One paragraph."
  const [, { place }] = (await heard('selection')).pop();
  const { scroll, ...at } = place;
  assert.deepEqual(at, { chId: owls.chapters[0], pIdx: 0, off: 4, len: 9 });
  assert.equal(typeof scroll, 'number');
  // off the manuscript, the place is null
  await js(`switchTab('notes')`);
  await js(`(() => {
    const notes = document.getElementById('aux-editor');
    notes.focus();
    getSelection().selectAllChildren(notes);
  })()`);
  await tick(200);
  assert.deepEqual((await heard('selection')).pop(), ['selection', { place: null }]);
  await js(`switchTab('manuscript')`);
  await tick(200);
});

test('book-close on the shelf', async () => {
  await owlsOpen();
  await forget();
  await js('backToShelf()');
  await tick(200);
  assert.deepEqual(await heard('book-open', 'book-close'), [['book-close', { bookId: owls.id }]]);
});

test('book switch', async () => {
  await js(`openBook(${str(owls.id)})`);
  await tick(300);
  await forget();
  await js(`openBook(${str(other.id)})`);
  await tick(300);
  assert.deepEqual(await heard('book-open', 'book-close'), [
    ['book-close', { bookId: owls.id }],
    ['book-open', { bookId: other.id }]
  ]);
  await js('backToShelf()');
  await tick(200);
  // a shelf export borrows `book` while an openBook waits on its reads:
  // that book was never open, so nothing closes. The book that opens is
  // open, and readable, though the export has not finished.
  await forget();
  const order = await js(`(async () => {
    const order = [];
    const neo = window.__probe.neo;
    const reads = () => (neo.book() && neo.book().id) + (neo.chapter(${str(owls.chapters[0])}) ? ' and its chapter' : '');
    const off = neo.on('book-open', () => order.push('book-open reads ' + reads()));
    const realExport = doExport;
    let release = null;
    doExport = () => {
      order.push('export holds the book');
      return new Promise((resolve) => { release = resolve; });
    };
    try {
      const opening = openBook(${str(owls.id)}).then(() => order.push('opened'));
      const exporting = exportFromShelf(${str(other.id)}, 'txt');
      await opening;
      order.push('then reads ' + reads());
      if (release) release();
      await exporting;
    } finally {
      doExport = realExport;
      off();
    }
    return order;
  })()`);
  assert.deepEqual(order, [
    'export holds the book',
    `book-open reads ${owls.id} and its chapter`,
    'opened',
    `then reads ${owls.id} and its chapter`
  ], 'the export held the book while openBook read, and the opened book reads as open');
  await tick(300);
  assert.deepEqual(await heard('book-open', 'book-close'), [['book-open', { bookId: owls.id }]]);
});

test('late activation', async () => {
  await owlsOpen();
  assert.equal(await js('book && book.id'), owls.id);
  await js('window.__registerLate()');
  assert.deepEqual(await js('window.__late.events'), [['book-open', { bookId: owls.id }]]);
});

test('coalescing', async () => {
  await owlsOpen();
  await caretAtEnd(owls.chapters[0]);
  // twenty inputs in one burst, each marked in the probe's list as it lands
  const names = await js(`(async () => {
    const body = document.querySelector('.chapter[data-id="${owls.chapters[0]}"] .chapter-body');
    const mark = () => window.__probe.events.push(['input']);
    window.__probe.events.length = 0;
    body.addEventListener('input', mark);
    try {
      for (let i = 0; i < 20; i++) document.execCommand('insertText', false, 'z');
    } finally {
      body.removeEventListener('input', mark);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    return window.__probe.events.map(([name]) => name).filter((name) => name === 'input' || name === 'chapter-change');
  })()`);
  const changes = names.filter((name) => name === 'chapter-change').length;
  assert.equal(names.filter((name) => name === 'input').length, 20);
  assert.ok(changes >= 1 && changes <= 3, `${changes} chapter-change events for 20 inputs`);
  assert.equal(names[names.length - 1], 'chapter-change', 'the last chapter-change comes after the final input');
  await tick(1500); // the save lands before the next test
});

test('reads', async () => {
  await owlsOpen();
  const chId = owls.chapters[0];
  const read = await js(`(() => {
    const neo = window.__probe.neo;
    const copy = neo.book();
    const same = JSON.stringify(copy) === JSON.stringify(book);
    copy.title = 'Changed by a plugin';
    copy.chapterOrder.push('ch-made-up');
    return {
      same,
      untouched: book.title !== copy.title && !book.chapterOrder.includes('ch-made-up'),
      chapter: neo.chapter(${str(chId)}),
      html: chapterHTML[${str(chId)}],
      page: [...document.querySelectorAll('.chapter[data-id="${chId}"] .chapter-body p')].map((p) => p.textContent),
      missing: neo.chapter('ch-nope')
    };
  })()`);
  assert.ok(read.same, 'book() holds the open book');
  assert.ok(read.untouched, 'book() is a copy: changing it leaves the open book alone');
  assert.equal(read.chapter.id, chId);
  assert.equal(read.chapter.html, read.html);
  assert.deepEqual(read.chapter.paragraphs, read.page);
  assert.ok(read.page.length >= 2 && read.page[0] === 'One paragraph.', read.page.join(' | '));
  assert.equal(read.missing, null);

  await js('backToShelf()');
  await tick(200);
  assert.deepEqual(await js(`[window.__probe.neo.book(), window.__probe.neo.chapter(${str(chId)})]`), [null, null]);

  // a shelf export borrows `book` for a moment: still nothing to read
  const during = await js(`(async () => {
    const realExport = doExport;
    let seen = null;
    doExport = async () => {
      seen = { borrowed: book && book.id, book: window.__probe.neo.book(), chapter: window.__probe.neo.chapter(${str(other.chapters[0])}) };
    };
    try {
      await exportFromShelf(${str(other.id)}, 'txt');
    } finally {
      doExport = realExport;
    }
    return seen;
  })()`);
  assert.deepEqual(during, { borrowed: other.id, book: null, chapter: null });
  await js(`openBook(${str(owls.id)})`);
  await tick(300);
});

// The shelf leaves the last book's page in #chapters, and a book-open
// listener runs before openBook draws the book anew: what it reads is the
// chapter just read from the file, never that page, and nothing is found on
// the page until it is drawn.
test('a book-open listener reads the chapter as read from the file, not the page left behind', async () => {
  const chId = owls.chapters[2];
  await js('backToShelf()');
  await tick(200);
  // a sync that changed the chapter while the book was shut
  fs.writeFileSync(path.join(LIBRARY, owls.id, 'chapters', chId + '.html'), '<p>New text from the other device.</p>');
  const seen = await js(`(async () => {
    const neo = window.__probe.neo;
    const place = { chId: ${str(chId)}, pIdx: 0, off: 0, len: 3 };
    let seen = null;
    const off = neo.on('book-open', () => {
      seen = {
        chapter: neo.chapter(${str(chId)}),
        where: neo.where(),
        went: neo.go(place),
        replaced: neo.replace(place, 'New', 'Old')
      };
    });
    try {
      await openBook(${str(owls.id)});
    } finally {
      off();
    }
    seen.replaced = await seen.replaced;
    return seen;
  })()`);
  assert.deepEqual(seen.chapter.paragraphs, ['New text from the other device.']);
  assert.equal(seen.chapter.html, '<p>New text from the other device.</p>');
  assert.deepEqual([seen.where, seen.went, seen.replaced], [null, false, { ok: false, reason: 'missing' }], 'nothing is on the page yet');
  // drawn, the page and the read agree
  assert.deepEqual(await js(`window.__probe.neo.chapter(${str(chId)}).paragraphs`), ['New text from the other device.']);
  assert.equal(await js(`document.querySelector('.chapter[data-id="${chId}"] .chapter-body').textContent`), 'New text from the other device.');
  await tick(300);
});

test('a shelf export tells the plugins nothing; the save flushed on the way to the shelf is heard', async () => {
  await owlsOpen();
  // typed just before the shelf: the flush lands after the book has closed.
  // The typing and backToShelf run in one task. Between keys sent and a later
  // call, a blur (another window taking the focus), the save's own 800 ms
  // wait or the 20 s tick could save the book first, and the plugins would
  // then rightly hear the save before the close.
  await forget();
  await js(`(() => {
    const body = document.querySelector('.chapter[data-id="${owls.chapters[0]}"] .chapter-body');
    body.focus();
    getSelection().collapse(body.lastElementChild, body.lastElementChild.childNodes.length);
    document.execCommand('insertText', false, 'Gnu');
    backToShelf();
  })()`);
  await until(async () => (await heard('chapter-saved')).length, 'the save flushed on the way to the shelf');
  const order = (await heard()).map(([name]) => name).filter((name, i, all) => name !== all[i - 1]);
  assert.deepEqual(order, ['chapter-change', 'book-close', 'chapter-saved']);
  assert.match(chapterFile(owls.id, owls.chapters[0]), /Gnu/);
  // an export that draws and saves the book it borrowed, as printPaperback
  // does with a dedication typed in its dialog
  await forget();
  await js(`(async () => {
    const realExport = doExport;
    doExport = async () => {
      renderChapters();
      await persistChapter(book.chapterOrder[0]);
    };
    try {
      await exportFromShelf(${str(other.id)}, 'txt');
    } finally {
      doExport = realExport;
    }
  })()`);
  // the export waited for its own save, so all that could still come is a
  // change held for the frame
  await frame();
  assert.deepEqual(await heard(), []);
  await owlsOpen();
});

// what the writer sees of the probe's pane, and of the tabs around it
const paneView = () => js(`(() => {
  const tab = document.querySelector('.tab[data-tab="plugin:probe:pane"]');
  const pane = window.__probe.pane.element;
  const editor = document.getElementById('aux-editor');
  return {
    tab: tab && tab.textContent,
    active: !!tab && tab.classList.contains('active') && tab.getAttribute('aria-selected') === 'true',
    pane: pane.checkVisibility() ? pane.textContent : null,
    title: document.getElementById('aux-title').checkVisibility() ? document.getElementById('aux-title').textContent : null,
    notes: editor.checkVisibility() ? editor.textContent : null,
    manuscript: document.getElementById('paper').checkVisibility()
  };
})()`);
// `ms` pauses that long instead, for a tab that reads its file
const clickTab = async (name, ms) => {
  await js(`document.querySelector('.tab[data-tab="${name}"]').click()`);
  if (ms === undefined) await frames(); else await tick(ms);
};
// Notes opens on the chapter being written; the book's own page (what these
// tests mean by Notes) is one click on the page list
const clickBookNotes = async (ms) => {
  await clickTab('notes', ms);
  await js(`document.querySelector('.notes-book').click()`);
  if (ms === undefined) await frames(); else await tick(ms);
};

// What the writer sees of the editor, read from the DOM alone, so any view or
// mark that a tab leaves behind shows, whichever it is. Scroll and caret are
// left out.
const sight = () => js(`(() => {
  const by = (id) => document.getElementById(id);
  const label = (el) => el.id || el.localName + (el.classList[0] ? '.' + el.classList[0] : '');
  const seen = (el) => [...el.children].filter((c) => c.checkVisibility()).map(label);
  return {
    body: [...document.body.classList].sort(),
    manuscript: by('paper').checkVisibility(),
    paper: seen(by('aux-paper')),
    title: by('aux-title').textContent,
    editor: [...by('editor-view').classList].sort(),
    side: { open: by('side-pane').classList.contains('open'), seen: seen(by('side-pane')) },
    highlights: [...CSS.highlights.keys()].sort(),
    tabs: [...document.querySelectorAll('.tab.active')].map((tab) => tab.dataset.tab),
    snapShown: snapShown && snapShown.name
  };
})()`);

const PANE = 'plugin:probe:pane';
const auxKind = () => js(`document.getElementById('aux-editor').dataset.kind`);
// NEO's tabs besides the manuscript, each with its data-tab and how to open
// it. Notes reads its file, so it is open once that lands. The Outline's two
// views are the library's setting (`library.outlineView`; unset means cards),
// set directly because the List/Cards switch writes library.json.
const openOutline = (view) => async () => {
  await js(`library.outlineView = ${str(view)}`);
  await clickTab('outline');
};
const NEO_TABS = [
  { name: 'Notes', tab: 'notes', open: async () => {
    await clickBookNotes();
    for (let i = 0; i < 40 && (await auxKind()) !== 'notes'; i++) await tick(50);
    assert.equal(await auxKind(), 'notes', 'the notes never loaded');
    await frames();
  } },
  { name: 'Outline as a list', tab: 'outline', open: openOutline('list') },
  { name: 'Outline as cards', tab: 'outline', open: openOutline('cards') },
  { name: 'Darlings', tab: 'darlings', open: () => clickTab('darlings') }
];
// what the writer sees once `open` has opened a tab, coming from the tab `from`
const arrive = async (from, open) => {
  await clickTab(from);
  await open();
  return sight();
};
// a view reached is a view of its own: it looks like none reached before it
const distinctViews = (...seen) => {
  const keys = new Set(seen.map((view) => str(view)));
  return (view, name) => {
    assert.ok(!keys.has(str(view)), `${name} was not reached: it looks like a view reached before`);
    keys.add(str(view));
  };
};
// the library's outline view as a test found it, put back afterwards
const keepOutlineView = async (run) => {
  const was = await js('library.outlineView');
  try { await run(); } finally {
    await js(`library.outlineView = ${str(was)}`);
    await clickTab('manuscript');
  }
};

// A failed assertion in a pane or Find test must not leave the Notes tab or
// an open find bar for the tests after it
const leaveWritingView = async (run) => {
  try { await run(); } finally {
    await js(`document.getElementById('searchbar').hidden || closeSearch()`);
    await clickTab('manuscript');
  }
};

// A pane leaves nothing behind: a tab of NEO's opened after it, or after it
// and the manuscript, looks as it did before any pane showed. This comes
// before the other pane tests because no earlier test shows a pane; one
// after them would find a pane shown already.
test("a pane leaves nothing behind on NEO's tabs", () => keepOutlineView(async () => {
  await owlsOpen();
  const bar = await js(`[...document.querySelectorAll('#tabs .tab')].map((tab) => tab.dataset.tab).filter((tab) => !tab.startsWith('plugin:'))`);
  assert.deepEqual(bar.sort(), ['manuscript', ...new Set(NEO_TABS.map((t) => t.tab))].sort(),
    'the tab bar and NEO_TABS differ: add a new tab of NEO to NEO_TABS, with how to open it');
  assert.equal(await js(`[...document.querySelectorAll('.plugin-pane')].every((el) => el.hidden)`), true, 'a pane has shown already');
  const reached = distinctViews();
  const before = [];
  for (const { name, open } of NEO_TABS) {
    before.push(await arrive('manuscript', open));
    reached(before.at(-1), name);
  }
  const pane = await arrive('manuscript', () => clickTab(PANE));
  reached(pane, 'the pane');
  for (const [i, { name, open }] of NEO_TABS.entries()) {
    for (const via of ['', 'manuscript']) {
      await clickTab(PANE);
      // were the click to fail, this would compare one tab opened after another
      assert.deepEqual(await sight(), pane, `the pane, before ${name}`);
      if (via) await clickTab(via);
      await open();
      assert.deepEqual(await sight(), before[i], `${name} after the pane${via ? ' and the manuscript' : ''}`);
    }
  }
}));

// Whatever was open before a pane, the writer sees the pane and nothing left
// from it. That includes a snapshot shown on Darlings (SNAPSHOTS in app.js)
// with its gone words marked: it goes when another tab opens, a pane among
// them, as it does for NEO's own tabs.
test('a pane looks the same whatever was open before it', () => keepOutlineView(async () => {
  await owlsOpen();
  // a snapshot with one word the book has since lost, for something to mark
  const snap = await js(`takeSnapshot('k', (c) => (chapterHTML[c] || '').replace('</p>', ' gone</p>')).then((r) => r.snap.name)`);
  const origins = [
    { name: 'the manuscript', open: async () => {} },
    ...NEO_TABS,
    { name: 'Darlings with a snapshot shown', open: async () => {
      await clickTab('darlings');
      await js(`showSnapshot(${str(snap)})`);
      assert.equal(await js('snapShown && snapShown.name'), snap, 'the snapshot never showed');
      assert.equal(await js(`CSS.highlights.has('neo-snap-gone')`), true, 'no words are marked gone');
    } }
  ];
  const pane = await arrive('manuscript', () => clickTab(PANE));
  // a view an earlier test left showing would be part of the baseline, and
  // every pane below would match it
  assert.deepEqual(pane.paper, ['aux-title', 'div.plugin-pane'], 'the pane shows more than itself');
  const reached = distinctViews(pane);
  for (const { name, open } of origins) {
    reached(await arrive('manuscript', open), name);
    await clickTab(PANE);
    assert.deepEqual(await sight(), pane, `the pane after ${name}`);
  }
}));

test('pane', () => leaveWritingView(async () => {
  await owlsOpen();
  await js(`window.neo.writeAux(${str(owls.id)}, 'notes', '<p>Notes about owls.</p>')`);
  await clickTab('plugin:probe:pane');
  assert.equal(await js('currentTab'), 'plugin:probe:pane');
  assert.deepEqual(await paneView(), {
    tab: 'Probe Pane', active: true, pane: 'What the probe shows.', title: 'Probe Pane', notes: null, manuscript: false
  });
  assert.equal(await js(`window.__probe.pane.element.parentElement.id`), 'aux-paper');
  // Notes hides the pane and shows its own title and text
  await clickBookNotes(600);
  assert.deepEqual(await paneView(), {
    tab: 'Probe Pane', active: false, pane: null, title: 'Book notes', notes: 'Notes about owls.', manuscript: false
  });
  // and so does the manuscript
  await clickTab('plugin:probe:pane');
  assert.equal((await paneView()).pane, 'What the probe shows.');
  await clickTab('manuscript');
  assert.deepEqual(await paneView(), {
    tab: 'Probe Pane', active: false, pane: null, title: null, notes: null, manuscript: true
  });
  // NEO never read or wrote a file for the pane
  await js('flushAllSaves()');
  await tick(300);
  assert.deepEqual(fs.readdirSync(path.join(LIBRARY, owls.id)).filter((name) => /^plugin/i.test(name)), []);
  // an id that is not a lower-case name, no title, or an id used already
  const refused = await js(`[{ id: 'Bad', title: 'Bad' }, { id: 'a:b', title: 'Colon' }, { id: 'untitled' }, { id: 'pane', title: 'Again' }, null]
    .map((spec) => { try { window.__probe.neo.addPane(spec); return 'added'; } catch (err) { return err.name; } })`);
  assert.deepEqual(refused, ['TypeError', 'TypeError', 'TypeError', 'TypeError', 'TypeError']);
  assert.equal(await js(`document.querySelectorAll('.tab[data-tab^="plugin:probe:"]').length`), 1);
}));

// what Find shows: its count, the matches it holds and the ones it paints
const findView = () => js(`({
  count: document.getElementById('search-count').textContent,
  matches: searchState.matches.length,
  painted: CSS.highlights.has('neo-search') ? CSS.highlights.get('neo-search').size : 0
})`);
// typed into the find bar; the bar searches 250 ms after the last key
const findFor = async (q) => {
  await js(`(() => {
    const input = document.getElementById('search-input');
    input.value = ${str(q)};
    input.dispatchEvent(new Event('input'));
  })()`);
  await tick(400);
};

test('Find on a pane counts nothing in the Notes behind it', () => leaveWritingView(async () => {
  await owlsOpen();
  await clickBookNotes(600);
  await js('openSearch()');
  await findFor('owls');
  assert.deepEqual(await findView(), { count: '1 found', matches: 1, painted: 1 });
  // the open Find follows the writer to the pane, where NEO has no words
  await clickTab('plugin:probe:pane');
  assert.deepEqual(await findView(), { count: 'none', matches: 0, painted: 0 });
  // a search typed on the pane finds nothing either, and Next scrolls nowhere
  await findFor('notes');
  const scroll = await js(`document.getElementById('paper-scroll').scrollTop`);
  await js(`document.getElementById('search-next').click()`);
  assert.deepEqual(await findView(), { count: 'none', matches: 0, painted: 0 });
  assert.equal(await js(`document.getElementById('paper-scroll').scrollTop`), scroll);
  await js('closeSearch()');
  await clickTab('manuscript');
}));

// a command in the Plugins menu, clicked as the writer would
async function menuCommand(title) {
  const plugins = Menu.getApplicationMenu().items.find((item) => item.label === 'Plugins');
  plugins.submenu.items.find((item) => item.label === title).click();
  await tick(200);
}
const said = () => js('window.__probe.said');
// what addCommand does with these arguments: 'bound', or the error's name and message
const bind = (id, fn = '() => {}') => js(`(() => {
  try { window.__probe.neo.addCommand(${str(id)}, ${fn}); return 'bound'; } catch (err) { return err.name + ': ' + err.message; }
})()`);

// A plugin's section of the right-hand pane shows exactly where NEO's own
// Notes & Comments list shows, on every tab, and nowhere else.
const sideView = () => js(`(() => {
  const shown = (el) => !!el && getComputedStyle(el).display !== 'none';
  const section = window.__probe.side.element.closest('.plugin-side');
  return {
    side: shown(section),
    stickies: shown(document.getElementById('sticky-list')),
    pane: section.parentElement.id,
    title: section.querySelector('.plugin-side-title').textContent,
    text: window.__probe.side.element.textContent
  };
})()`);

test('a side section shows where the placeholders show', () => leaveWritingView(async () => {
  await owlsOpen();
  const views = {};
  for (const tab of ['manuscript', 'notes', 'outline', 'darlings', 'plugin:probe:pane', 'manuscript']) {
    await clickTab(tab, 300);
    views[tab] = await sideView();
  }
  const all = Object.values(views);
  assert.ok(all.some((v) => v.stickies) && all.some((v) => !v.stickies), `the placeholders list is shown on some tabs and hidden on others: ${str(views)}`);
  for (const [tab, view] of Object.entries(views)) {
    assert.equal(view.side, view.stickies, `on ${tab}`);
    assert.deepEqual([view.pane, view.title, view.text], ['side-pane', 'Probe Side', 'What the probe shows beside the page.'], `on ${tab}`);
  }
}));

test("show opens the right-hand pane on the page, and moves the writer nowhere else", () => leaveWritingView(async () => {
  await owlsOpen();
  const pane = () => js(`document.getElementById('side-pane').classList.contains('open')`);
  const close = () => js(`(() => { const p = document.getElementById('side-pane'); if (p.dataset.pinned === '1') pinPane('side', false); p.classList.remove('open'); })()`);
  await clickTab('manuscript');
  await close();
  assert.equal(await pane(), false);
  assert.equal(await js('window.__probe.side.show()'), true);
  assert.equal(await pane(), true);
  await clickTab('outline', 300);
  await close();
  assert.equal(await js('window.__probe.side.show()'), false);
  assert.equal(await js('currentTab'), 'outline');
  assert.equal(await pane(), false);
  // a tab pane's show is the click on its tab
  assert.equal(await js('window.__probe.pane.show()'), true);
  assert.equal(await js('currentTab'), 'plugin:probe:pane');
}));

test('side sections and tabs share ids, and API 3 takes only the keys it knows', async () => {
  const refused = await js(`[{ id: 'pane', title: 'Again', side: true }, { id: 'side', title: 'Again' }, { id: 'odd', title: 'Odd', where: 'side' }, { id: 'odd', title: 'Odd', side: 'yes' }]
    .map((spec) => { try { window.__probe.neo.addPane(spec); return 'added'; } catch (err) { return err.name; } })`);
  assert.deepEqual(refused, ['TypeError', 'TypeError', 'TypeError', 'TypeError']);
  assert.equal(await js(`document.querySelectorAll('.plugin-side[data-plugin="probe"]').length`), 1);
});

test('wide widens the right-hand pane while on, and the page pinned beside it moves over', async () => {
  // where an element is once it has stopped moving: under Reduce Motion, which
  // GitHub's Macs have on, every move is a transition of 0.01 ms (styles.css)
  const settled = (id, side) => js(`(async () => {
    const el = document.getElementById(${str(id)});
    el.getBoundingClientRect();
    await Promise.allSettled(el.getAnimations().map((a) => a.finished));
    return el.getBoundingClientRect()[${str(side)}];
  })()`);
  const width = () => settled('side-pane', 'width');
  // the page's right edge: in a narrow window it shrinks to its room, so its left hardly moves
  const right = () => settled('paper-scroll', 'right');
  const clear = async (what) => {
    const [page, pane] = [await right(), await settled('side-pane', 'left')];
    assert.ok(page <= pane, `the page is clear of the ${what} pane: ${page} against ${pane}`);
  };
  const pinned = () => js(`document.getElementById('editor-view').classList.contains('side-pinned')`);
  const narrow = await width();
  assert.equal(await pinned(), false, 'the pane is pinned before the test pins it');
  try {
    await js(`window.__probe.side.wide(true)`);
    assert.equal(await js(`document.getElementById('side-pane').classList.contains('wide')`), true);
    assert.ok(await width() > narrow + 100, `${await width()} against ${narrow}`);
    await js(`document.getElementById('side-pin').click()`);
    assert.equal(await pinned(), true, 'the pin button pins the pane');
    const pinnedWide = await right();
    await clear('wide');
    await js(`window.__probe.side.wide(false)`);
    assert.ok(pinnedWide < await right() - 50, `the page moves over further for the pinned wide pane: ${pinnedWide} against ${await right()}`);
    await clear('narrow');
    await js(`document.getElementById('side-pin').click()`);
    assert.equal(await width(), narrow);
    assert.equal(await js(`(() => { try { window.__probe.pane.wide(true); return 'widened'; } catch (err) { return err.name; } })()`), 'TypeError');
  } finally {
    await js(`window.__probe.side.wide(false)`);
  }
});

test('an API 1 plugin asking for a side section gets a tab, as before', async () => {
  try {
    const got = await js(`(() => { const p = window.__oldSide = window.__oldApi.neo.addPane({ id: 'old-side', title: 'Old Side', side: true }); return { keys: Object.keys(p), parent: p.element.parentElement.id }; })()`);
    assert.deepEqual(got, { keys: ['element'], parent: 'aux-paper' });
    assert.equal(await js(`!!document.querySelector('.tab[data-tab="plugin:old-api:old-side"]')`), true);
  } finally {
    // the tab and its element go again, for the tests that count panes
    await js(`(() => { const tab = document.querySelector('.tab[data-tab="plugin:old-api:old-side"]'); if (tab) tab.remove(); if (window.__oldSide) window.__oldSide.element.remove(); })()`);
  }
});

test('command', async () => {
  const before = await said();
  await menuCommand('Say Hello');
  assert.equal(await said(), before + 1);
});

test('undeclared', async () => {
  assert.match(await bind('nope'), /^TypeError: .*\bnope\b/);
  // a declared command with no function to run is refused too
  assert.match(await bind('hello', 'null'), /^TypeError: .*function/);
});

test('already bound', async () => {
  await js('window.__again = 0');
  assert.match(await bind('hello', '() => { window.__again++; }'), /^TypeError: .*\bhello\b/);
  const before = await said();
  await menuCommand('Say Hello');
  assert.equal(await said(), before + 1, 'the first handler still runs');
  assert.equal(await js('window.__again'), 0);
});

test('throwing command', async () => {
  await owlsOpen();
  await js(`document.getElementById('hint').textContent = ''`);
  try {
    await js(`void (window.__probe.sayFails = () => { throw new Error('a command throws on purpose'); })`);
    await menuCommand('Say Hello');
    await js(`void (window.__probe.sayFails = async () => { throw new Error('a command rejects on purpose'); })`);
    await menuCommand('Say Hello');
  } finally {
    await js('window.__probe.sayFails = null');
  }
  const log = await logWith('a command rejects on purpose');
  assert.match(log, /plugin probe: Error: a command throws on purpose\r?\n\s+at /);
  assert.match(log, /plugin probe: Error: a command rejects on purpose\r?\n\s+at /);
  assert.doesNotMatch(log, /Unhandled: .*on purpose/);
  assert.equal(await js(`document.getElementById('hint').textContent`), '', 'nothing was shown to the writer');
  // writing goes on
  await caretAtEnd(owls.chapters[0]);
  await type('Cat');
  await tick(1500);
  assert.match(chapterFile(owls.id, owls.chapters[0]), /Cat/);
});

// the probe's status slot among the counters: its text, and whether it shows
const statusSlot = () => js(`(() => {
  const el = document.querySelector('#counters .plugin-status[data-plugin="probe"]');
  return el && { text: el.textContent, shown: el.checkVisibility() };
})()`);

test('status', async () => {
  await owlsOpen();
  assert.deepEqual(await statusSlot(), { text: 'Indexed', shown: true });
  await js(`window.__probe.neo.status('')`);
  assert.deepEqual(await statusSlot(), { text: '', shown: false });
  // A new status changes the slot's text node in place: a new node would
  // end the writer's undo run, as NEO's own counters know (app.js setText)
  const kept = await js(`(() => {
    const el = document.querySelector('#counters .plugin-status[data-plugin="probe"]');
    window.__probe.neo.status('Indexed 1');
    const node = el.firstChild;
    window.__probe.neo.status('Indexed 2');
    return node === el.firstChild && el.childNodes.length === 1;
  })()`);
  assert.equal(kept, true, 'the same text node');
  assert.deepEqual(await statusSlot(), { text: 'Indexed 2', shown: true });
  assert.equal(await js(`document.querySelectorAll('#counters .plugin-status').length`), 1, 'one slot per plugin');
  assert.equal(await js(`(() => { try { window.__probe.neo.status(42); return 'set'; } catch (err) { return err.name; } })()`), 'TypeError');
});

test('broken plugin', async () => {
  await owlsOpen();
  assert.equal(hintAtLaunch, '', 'nothing was shown to the writer');
  const log = await logWith('plugin broken:');
  assert.match(log, /plugin broken: Error: broken on purpose\r?\n\s+at /);
  // writing goes on, and the listener it added before it threw never runs
  await forget();
  await caretAtEnd(owls.chapters[0]);
  await type('Fox');
  await tick(1500);
  const [name, { bookId, chId }] = (await heard('chapter-saved')).pop();
  assert.deepEqual([name, { bookId, chId }], ['chapter-saved', { bookId: owls.id, chId: owls.chapters[0] }]);
  assert.match(chapterFile(owls.id, owls.chapters[0]), /Fox/);
  assert.equal(await js('window.__brokenHeard'), 0);
  // nor is the pane it added before it threw anywhere to be seen
  assert.equal(await js(`document.querySelector('.tab[data-tab^="plugin:broken:"]')`), null);
  assert.deepEqual(await js(`[...document.querySelectorAll('.plugin-pane')].map((el) => el === window.__probe.pane.element)`), [true]);
  // (a bundled plugin may add side sections of its own)
  const sides = await js(`[...document.querySelectorAll('.plugin-side')].map((el) => el.dataset.plugin)`);
  assert.ok(sides.includes('probe') && !sides.includes('broken'), String(sides));
  // nor its status
  assert.equal(await js(`document.querySelector('#counters .plugin-status[data-plugin="broken"]')`), null);
  // and its command, still in the menu from its plugin.json, runs nothing
  await menuCommand('Fix Broken');
  assert.equal(await js('window.__brokenFixed'), 0);
  assert.match(await logWith('plugin broken: the Plugins menu'), /plugin broken: the Plugins menu asked for fix, and nothing is bound to it/);
});

// whether a plugin's stylesheet is still linked in the page
const linked = (name) => js(`[...document.querySelectorAll('link[rel="stylesheet"]')].some((link) => link.href.endsWith('/${name}/style.css'))`);

// A script that throws before it registers never becomes a plugin: the
// stylesheet linked for it goes, its error is logged under its name, and
// NEO's own net for errors, which would tell the writer, does not hear of it.
// A working plugin's stylesheet stays.
test('a plugin whose script throws before it registers leaves no stylesheet behind', async () => {
  const log = await logWith('plugin throws-early:');
  assert.match(log, /plugin throws-early: Error: throws early on purpose\r?\n\s+at /);
  assert.doesNotMatch(log, /Uncaught Error: throws early/);
  assert.equal(await linked('throws-early'), false);
  assert.equal(await linked('probe'), true);
  assert.equal(await js('errorToastShown'), false, 'nothing was shown to the writer');
});

// A script that registers under another id than its plugin.json gives is
// refused under the id it gave, and its own stylesheet goes with it
test('a plugin whose script registers under another id leaves no stylesheet behind', async () => {
  const log = await logWith('plugin some-other-id:');
  assert.match(log, /plugin some-other-id: not among the plugins NEO found at launch, so it is not activated/);
  assert.equal(await linked('wrong-id'), false);
  assert.equal(await linked('probe'), true);
});

// What a plugin's own callback throws, from a timer or an event, reaches the
// page and not the host. The host throws too, from its own file, when the
// callback calls it with the wrong thing: the error is credited to the
// plugin whose script is in its stack, and NEO's net does not hear of it.
test('a TypeError the host throws for a plugin\'s timer is logged under the plugin', async () => {
  await js('window.__timerBadStatus()');
  const log = await logWith('plugin timer:');
  assert.match(log, /plugin timer: TypeError: status takes a string, not 42\r?\n\s+at /);
  assert.doesNotMatch(log, /Uncaught TypeError: status takes/);
  assert.equal(await js('errorToastShown'), false, 'nothing was shown to the writer');
});

// A callback that throws on every tick of a timer would add a line to
// neo-errors.log, a file in the synced library, for each. The first error of
// a plugin's script is logged, and the rest of that minute only counted (the
// timer test above logged this plugin's first); the writer is told nothing.
test('a plugin script that errors again and again adds no line a tick', async () => {
  const lines = () => (errorLog().match(/\] \[renderer\] plugin timer: /g) || []).length;
  const before = lines();
  const runs = await js('window.__timerRuns');
  await js('(() => { window.__timerBadStatus(20); window.__timerThrows(20); })()');
  for (let i = 0; i < 100 && (await js('window.__timerRuns')) < runs + 40; i++) await tick(50);
  assert.equal(await js('window.__timerRuns'), runs + 40, 'all forty ran');
  await tick(500); // the log is written through IPC
  assert.ok(lines() - before <= 1, `${lines() - before} lines for forty errors`);
  assert.equal(await js('errorToastShown'), false, 'nothing was shown to the writer');
});

// A promise a plugin drops, and that rejects, reaches the page as an
// unhandled rejection: an invoke its main half refuses, in a listener that
// does not await it. NEO's net would log "Unhandled:" for each and tell the
// writer. The host credits the rejection to the plugin, and it is logged
// under its name, once a minute. The dropper plugin is used by no other test,
// so its quiet minute is this test's own: its first refusal is logged, and
// the other nineteen only counted.
test('an invoke a plugin does not await, and that is refused, is logged under the plugin and not shown', async () => {
  await js('window.__dropperInvoke(20)');
  for (let i = 0; i < 100 && (await js('window.__dropperRefused')) < 20; i++) await tick(50);
  assert.equal(await js('window.__dropperRefused'), 20, 'all twenty were refused');
  await tick(500); // the page reports a dropped rejection a turn later; the log is written through IPC
  assert.doesNotMatch(errorLog(), /Unhandled:/);
  assert.equal(errorLog().split('has a main half to answer index').length - 1, 1, 'one line for twenty refusals');
  assert.match(errorLog(), /\] \[renderer\] plugin dropper: Error: no plugin called dropper has a main half to answer index\r?\n\s+at /);
  assert.equal(await js('errorToastShown'), false, 'nothing was shown to the writer');
});

test('a pane whose plugin fails while it shows gives way to the manuscript', async () => {
  await owlsOpen();
  // missing-script is listed, but its script never loaded: its id is free
  await js(`NeoPlugins.register({ id: 'missing-script', apiVersion: 1, async activate(neo) {
    neo.addPane({ id: 'later', title: 'Fails Later' });
    await new Promise((resolve, reject) => { window.__failLater = reject; });
  } })`);
  await clickTab('plugin:missing-script:later');
  assert.equal(await js('currentTab'), 'plugin:missing-script:later');
  await js(`window.__failLater(new Error('fails while its pane shows'))`);
  await tick(300);
  assert.match(await logWith('fails while its pane shows'), /plugin missing-script: Error: fails while its pane shows/);
  assert.equal(await js('currentTab'), 'manuscript');
  assert.equal(await js(`document.querySelector('.tab[data-tab="plugin:missing-script:later"]')`), null);
  assert.equal(await js(`document.querySelector('.tab[data-tab="manuscript"]').classList.contains('active')`), true);
  assert.equal((await paneView()).manuscript, true);
});

test('listeners that throw or reject', async () => {
  await owlsOpen();
  const chId = owls.chapters[0];
  // the probe adds listeners as any plugin might: one throws, the next
  // one's promise rejects, and one comes after them. chapter-saved goes out
  // from inside the save itself. A Symbol has no text form.
  await js(`(() => {
    const neo = window.__probe.neo;
    window.__calls = [];
    window.__off = [
      neo.on('chapter-saved', () => { window.__calls.push('throws'); throw new Error('a listener throws on purpose'); }),
      neo.on('chapter-saved', async () => { window.__calls.push('rejects'); throw new Error('a listener rejects on purpose'); }),
      neo.on('chapter-saved', () => { window.__calls.push('after'); }),
      neo.on('book-close', () => { throw Symbol('boom'); })
    ];
    document.getElementById('hint').textContent = '';
  })()`);
  await caretAtEnd(chId);
  await type('Elk');
  await tick(1500);
  assert.match(chapterFile(owls.id, chId), /Elk/);
  assert.deepEqual((await js('window.__calls')).slice(0, 3), ['throws', 'rejects', 'after']);
  const log = await logWith('a listener rejects on purpose');
  assert.match(log, /plugin probe: chapter-saved: Error: a listener throws on purpose\r?\n\s+at /);
  assert.match(log, /plugin probe: chapter-saved: Error: a listener rejects on purpose\r?\n\s+at /);
  // nothing reached NEO's own net for errors, which would tell the writer
  assert.doesNotMatch(log, /Unhandled: .*on purpose/);
  assert.equal(await js(`document.getElementById('hint').textContent`), '', 'nothing was shown to the writer');
  // the Symbol thrown as the book closes is logged, and the writer reaches the shelf
  await js('backToShelf()');
  await tick(200);
  assert.equal(await js(`book === null && !document.getElementById('bookshelf-view').hidden`), true, 'back on the shelf');
  assert.match(await logWith('Symbol(boom)'), /plugin probe: book-close: Symbol\(boom\)/);
  await js(`openBook(${str(owls.id)})`);
  await tick(300);
  // unsubscribed, they are not called again
  await js('window.__off.forEach((off) => off())');
  const calls = (await js('window.__calls')).length;
  await caretAtEnd(chId);
  await type('Yak');
  await tick(1500);
  assert.match(chapterFile(owls.id, chId), /Yak/);
  assert.equal((await js('window.__calls')).length, calls);
});

test('a main half\'s failure rejects the window\'s invoke naming the plugin and the channel, is logged once and opens no dialog', async () => {
  // the probe's main half runs in this process, so the test can add to it
  const { host } = require('./fixtures/plugins/probe/main.js');
  host.handle('refused', () => {
    // what a plugin's own write in the library looks like when the system refuses it
    throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM', path: path.join(LIBRARY, 'probe.json') });
  });
  // an answer Electron cannot clone (a function) once left the invoke waiting for ever
  host.handle('unclonable', () => () => 1);
  const { dialog } = require('electron');
  const { showMessageBox } = dialog;
  const shown = [];
  dialog.showMessageBox = async (...args) => { shown.push(args); return {}; };
  const before = errorLog();
  try {
    const answers = await js(`Promise.all(['echo', 'fail', 'refused', 'unclonable'].map((channel) => Promise.race([
      window.__probe.neo.invoke(channel, 'sent').then((answer) => ({ answer }), (err) => ({ isError: err instanceof Error, message: err.message })),
      new Promise((resolve) => setTimeout(() => resolve({ waiting: true }), 3000))
    ])))`);
    assert.deepEqual(answers[0], { answer: 'sent' });
    assert.equal(answers[1].isError, true);
    assert.match(answers[1].message, /\bprobe\b.*\bfail\b.*failed on purpose/);
    assert.match(answers[2].message, /\bprobe\b.*\brefused\b.*EPERM/);
    assert.match(answers[3].message, /\bprobe\b.*\bunclonable\b.*could not be cloned/, 'the invoke is rejected, not left waiting');
  } finally {
    dialog.showMessageBox = showMessageBox;
  }
  assert.deepEqual(shown, [], 'no dialog');
  const added = errorLog().slice(before.length);
  assert.equal(added.match(/\[plugin probe: invoke (fail|refused|unclonable)\]/g).length, 3, added);
  assert.doesNotMatch(added, /\[ipc plugin:invoke\]/);
});

// Every chapter-saved carries the text that write put in the file, and the
// text the file held just before it as this window knew it (null when it
// never knew one).
const savesOf = async (chId) => (await heard('chapter-saved')).map(([, d]) => d).filter((d) => d.chId === chId);
const settled = () => js('(async () => { flushAllSaves(); await Promise.allSettled(Object.values(chapterChain)); })()');

test('chapter-saved carries the file it wrote and the file it replaced', async () => {
  await owlsOpen();
  const chId = owls.chapters[0];
  await settled();
  const before = chapterFile(owls.id, chId);
  await forget();
  await caretAtEnd(chId);
  await type('Kit');
  await until(async () => (await savesOf(chId)).length > 0, 'a chapter-saved for the chapter');
  const [saved] = await savesOf(chId);
  assert.notEqual(saved.html, before, 'the save wrote something new');
  assert.equal(saved.html, chapterFile(owls.id, chId));
  assert.equal(saved.previous, before);
});

test("each save's previous is the text the save before it wrote", async () => {
  await owlsOpen();
  const chId = owls.chapters[0];
  await settled();
  await forget();
  await caretAtEnd(chId);
  for (const k of ['x', 'y', 'z']) {
    const n = (await savesOf(chId)).length;
    await type(k);
    await until(async () => (await savesOf(chId)).length > n, `the save after ${k}`);
  }
  const saves = await savesOf(chId);
  assert.ok(saves.length >= 3, `three saves heard, not ${saves.length}`);
  assert.ok(saves.every((d) => typeof d.html === 'string' && d.html.length > 0), 'each save carries its text');
  for (let i = 1; i < saves.length; i++) assert.equal(saves[i].previous, saves[i - 1].html, `save ${i}`);
});

test('a chapter this window made has no previous on its first save', async () => {
  await js(`openBook(${str(other.id)})`);
  await frame();
  try {
    await forget();
    const ids = await js('book.chapterOrder.slice()');
    await js(`document.getElementById('nav-add').click()`);
    await tick(200);
    const made = (await js('book.chapterOrder.slice()')).find((id) => !ids.includes(id));
    assert.ok(made, 'a chapter was made');
    await caretAtEnd(made);
    await type('New');
    await until(async () => (await savesOf(made)).some((d) => d.html.includes('New')), 'the new chapter saved with its words');
    const saves = await savesOf(made);
    assert.equal(saves[0].previous, null);
    for (let i = 1; i < saves.length; i++) assert.equal(saves[i].previous, saves[i - 1].html, `save ${i}`);
  } finally {
    await owlsOpen();
  }
});

test("another device's words are what the save replaced", async () => {
  await js(`openBook(${str(other.id)})`);
  await frame();
  try {
    const chId = other.chapters[0];
    await settled();
    const theirs = '<p>Words from the other device, quite different.</p>';
    fs.writeFileSync(path.join(LIBRARY, other.id, 'chapters', chId + '.html'), theirs);
    await forget();
    await caretAtEnd(chId);
    await type('Q');
    await until(async () => (await savesOf(chId)).length > 0, 'the save over the other device\'s words');
    const [saved] = await savesOf(chId);
    assert.equal(saved.previous, theirs);
    assert.equal(saved.html, chapterFile(other.id, chId));
  } finally {
    await owlsOpen();
  }
});

// what addBook takes: a book of one chapter
const draftOf = (title, meta = {}) => ({
  meta: { title, chapterOrder: ['ch-made'], chapterTitles: { 'ch-made': 'One' }, chapterKinds: {}, wordCount: 3, madeFrom: 'writing/Moths.html', ...meta },
  chapters: { 'ch-made': '<p>Moths at noon.</p>' },
  stickies: []
});
const madeOnDisk = () => fs.readdirSync(LIBRARY).filter((name) => fs.existsSync(path.join(LIBRARY, name, 'book.json')))
  .map((name) => JSON.parse(fs.readFileSync(path.join(LIBRARY, name, 'book.json'), 'utf8'))).filter((meta) => meta.madeFrom);
const shelvesOnDisk = () => JSON.parse(fs.readFileSync(path.join(LIBRARY, 'library.json'), 'utf8')).shelves;

test('a book a plugin makes is on the current name\'s first shelf, by that name, with the library\'s tab names', async () => {
  await js('backToShelf()');
  await js(`(() => { library.tabDefaults = { notes: 'Scraps' }; const at = library.authors.length; library.authors.push({ id: 'a-wren', name: 'Wren Ash' });
    library.shelves.push({ id: 'shelf-wren', name: 'Wren', authorId: 'a-wren', bookIds: [${str(other.id)}] }, { id: 'shelf-wren-2', name: 'Later', authorId: 'a-wren', bookIds: [] });
    window.__before = library.currentAuthorId; library.currentAuthorId = 'a-wren'; renderShelves(); return at; })()`);
  try {
    const made = await js(`window.__maker.addBook(${str(draftOf('Moths'))})`);
    assert.equal(made.shelved, true);
    const meta = madeOnDisk().find((m) => m.id === made.id);
    assert.equal(meta.title, 'Moths');
    assert.equal(meta.author, 'Wren Ash');
    assert.deepEqual(meta.tabNames, { notes: 'Scraps', outline: 'Outline' });
    assert.equal(chapterFile(made.id, 'ch-made'), '<p>Moths at noon.</p>');
    const shelves = shelvesOnDisk();
    assert.deepEqual(shelves.find((s) => s.id === 'shelf-wren').bookIds, [other.id, made.id], 'last on the first shelf');
    assert.ok(!shelves.some((s) => s.id !== 'shelf-wren' && s.bookIds.includes(made.id)), 'and on no other');
    await until(() => js(`!!document.querySelector('#shelves .book[data-book-id="${made.id}"]')`), 'the new book to show on the shelf');
  } finally {
    await js(`(async () => { library.currentAuthorId = window.__before; delete library.tabDefaults; await writeLibrary(library); renderShelves(); })()`);
  }
});

test('a book the shelf would not take is made once, says so, and Reshelve finds it', async () => {
  const before = madeOnDisk().length;
  const { ipcMain } = require('electron');
  const write = ipcMain._invokeHandlers.get('library:write');
  ipcMain._invokeHandlers.set('library:write', async () => { throw new Error('no room on the disk'); });
  let made;
  try {
    made = await js(`window.__maker.addBook(${str(draftOf('Beetles'))})`);
  } finally {
    ipcMain._invokeHandlers.set('library:write', write);
  }
  assert.equal(made.shelved, false);
  assert.equal(madeOnDisk().length, before + 1);
  assert.match(await logWith('no room on the disk'), /Beetles|book-/);
  // what Reshelve lists: the books on no shelf of the library this window holds
  assert.equal(await js(`library.shelves.some((s) => s.bookIds.includes(${str(made.id)}))`), false);
  await js('writeLibrary(library)');
  assert.ok(!shelvesOnDisk().some((s) => s.bookIds.includes(made.id)));
});

test('a draft the library refuses makes no book and tells the plugin why', async () => {
  const before = madeOnDisk().length;
  const shelves = str(shelvesOnDisk());
  const said = await js(`window.__maker.addBook(${str(draftOf('  '))}).then(() => 'made', (err) => err.message)`);
  assert.match(said, /could not be made/);
  assert.equal(madeOnDisk().length, before);
  assert.equal(str(shelvesOnDisk()), shelves);
});

const metaOnDisk = (id) => JSON.parse(fs.readFileSync(path.join(LIBRARY, id, 'book.json'), 'utf8'));
// NEO's own tallies move with every save, so they say nothing of what the plugin changed
const facts = ({ modified, lastPosition, wordCount, dailyCounts, ...rest }) => rest;

test('a plugin names the open book\'s hub: book.json changes there alone, at once, and null takes it off', async () => {
  await owlsOpen();
  await js('saveMeta()');
  const before = facts(metaOnDisk(owls.id));
  assert.equal(before.hub, undefined);
  await js(`window.__changes = []; window.__unhear = window.__maker.on('book-change', ({ bookId }) => { window.__changes.push([bookId, window.__maker.book().hub, window.__maker.book().title]); }); null`);
  try {
    await js('window.__maker.setHub("projects/Owls.html")');
    assert.deepEqual(facts(metaOnDisk(owls.id)), { ...before, hub: 'projects/Owls.html' }, 'on the disk by the time it is answered');
    assert.equal(await js('window.__maker.book().hub'), 'projects/Owls.html');
    assert.deepEqual(await js('window.__changes'), [[owls.id, 'projects/Owls.html', before.title]]);
    await js('window.__maker.setHub(null)');
    assert.deepEqual(facts(metaOnDisk(owls.id)), before);
    assert.equal((await js('window.__changes')).length, 2);

    // typed in the title, the change is heard with the new words in it
    await js(`(() => { const el = document.querySelector('#tp-title'); el.focus(); getSelection().selectAllChildren(el); getSelection().collapseToEnd(); })()`);
    await type('s');
    assert.deepEqual((await js('window.__changes')).at(-1), [owls.id, undefined, before.title + 's']);
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Backspace' });
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Backspace' });
    await until(() => js(`book.title === ${str(before.title)}`), 'the title to be as it was');
  } finally {
    await js('window.__unhear(); saveMeta()');
  }
});

test('a hub that does not save leaves the book as it was and tells the plugin why, on the shelf too', async () => {
  await owlsOpen();
  await js('window.__maker.setHub("projects/Owls.html")');
  const { ipcMain } = require('electron');
  const write = ipcMain._invokeHandlers.get('book:writeMeta');
  ipcMain._invokeHandlers.set('book:writeMeta', async () => { throw new Error('no room on the disk'); });
  try {
    assert.match(await js('window.__maker.setHub("projects/Moths.html").then(() => "set", (err) => err.message)'), /no room on the disk/);
    assert.equal(await js('window.__maker.book().hub'), 'projects/Owls.html');
  } finally {
    ipcMain._invokeHandlers.set('book:writeMeta', write);
  }
  assert.equal(metaOnDisk(owls.id).hub, 'projects/Owls.html');
  await js('window.__maker.setHub(null)');
  await js('backToShelf()');
  try {
    assert.match(await js('window.__maker.setHub("projects/Owls.html").then(() => "set", (err) => err.message)'), /no book is open/);
  } finally {
    await owlsOpen();
  }
  assert.equal(metaOnDisk(owls.id).hub, undefined);
});

test('CSP', async () => {
  const refused = () => consoleLines.filter((line) => /Content Security Policy/i.test(line));
  assert.deepEqual(refused(), []);
  assert.deepEqual(await js('window.__probe.csp'), []);
  // the check can fail: an inline script is refused, and both ways see it
  await js(`(() => {
    const s = document.createElement('script');
    s.textContent = 'window.__inline = true';
    document.body.appendChild(s);
  })()`);
  await tick(300);
  assert.equal(await js('window.__inline'), undefined);
  assert.ok(refused().length > 0, 'the console reports the refused inline script');
  assert.ok((await js('window.__probe.csp')).length > 0, 'securitypolicyviolation reports it too');
});

/* ---------- runner ---------- */

async function main() {
  await app.whenReady();
  let failed = 0;
  try {
    let win;
    while (!(win = BrowserWindow.getAllWindows()[0])) await tick(50);
    wc = win.webContents;
    while (!(await js(`typeof library !== 'undefined' && !!library`).catch(() => false))) await tick(50);
    // the plugin scripts load after app.js; without a host they never do
    for (let i = 0; i < 100 && !(await js('!!(window.__probe && window.__probe.activated)')); i++) await tick(50);
    await tick(300);
    hintAtLaunch = await js(`document.getElementById('hint').textContent`);
    const books = await js(`(async () => {
      document.getElementById('firstrun').hidden = true;
      await addImportedBooks([
        { name: 'Owls', chapters: [
          { title: 'One', paras: [{ text: 'One paragraph.' }, { text: 'Rain fell on the harbor.' }] },
          // more chapters than Other has, so opening this book takes longer
          // than reading Other for an export (the book switch test)
          ...Array.from({ length: 5 }, (_, i) => ({ title: 'More ' + i, paras: [{ text: 'Rain again.' }] }))
        ] },
        { name: 'Other', chapters: [{ title: 'Elsewhere', paras: [{ text: 'Another book.' }] }] }
      ], library.shelves[0]);
      const out = {};
      for (const id of library.shelves[0].bookIds) {
        const meta = await window.neo.readBookMeta(id);
        out[meta.title] = { id, chapters: meta.chapterOrder };
      }
      return out;
    })()`);
    owls = books.Owls;
    other = books.Other;
    await tick(300);
    win.focus();
    for (const t of tests) {
      try {
        await t.fn();
        console.log('ok   ' + t.name);
      } catch (err) {
        failed++;
        console.log('FAIL ' + t.name + '\n     ' + String(err.message).replace(/\n/g, '\n     '));
      }
    }
    console.log(`\n${tests.length - failed} passed, ${failed} failed`);
  } catch (err) {
    failed++;
    console.error(err);
  } finally {
    app.exit(failed ? 1 : 0);
  }
}
main();
