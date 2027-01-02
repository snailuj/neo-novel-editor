// Rule: words typed into a chapter are on disk after the writer quits NEO, once and only
// once. If the chapter's saves are refused, they go to the library's Unsaved folder, or to
// the app's own when the library refuses that too, whether the refusal came before the quit
// or only in the last save the quit starts. If the save lands, they are in the chapter and
// no copy is left in Unsaved. A save is refused for real: a folder stands where the chapter
// file should be, as an antivirus lock would refuse it. The quit is real too: app.quit()
// closes the window, which runs the window's own beforeunload.
// A sticky note is held to the same: in stickies.json, or in Unsaved when that file refuses it.
// Run with `xvfb-run -a electron --no-sandbox scripts/refused-save-quit.e2e.js`. Each case
// runs in a NEO of its own, because a quit ends the process: this one starts the others.

'use strict';

const { app, BrowserWindow } = require('electron');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CASES = {
  refused: 'refused, then quit',
  fallback: 'refused, and the library refuses the keep too',
  atOnce: 'quit before the first save, which the quit starts and the disk refuses',
  saves: 'quit before the first save, which lands',
  note: 'a sticky note refused, then quit',
  noteAtOnce: 'a sticky note, quit before its save, which the disk refuses',
  noteSaves: 'a sticky note, quit before its save, which lands',
};
const KEY = process.env.NEO_E2E_KEEP_CASE || 'refused';
const CASE = CASES[KEY];
const FALLBACK = KEY === 'fallback';
const NOTE = KEY.startsWith('note'); // the words go into a sticky note, not the page
const LOCKED = KEY !== 'saves' && KEY !== 'noteSaves';
const WAIT = KEY === 'refused' || KEY === 'fallback' || KEY === 'note';
const others = KEY !== 'refused' ? [] : Object.keys(CASES).filter((k) => k !== KEY).map((k) => ({
  k, run: spawnSync(process.execPath, process.argv.slice(1), { env: { ...process.env, NEO_E2E_KEEP_CASE: k }, encoding: 'utf8', timeout: 300000 }),
}));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `neo-refused-quit-test-${process.pid}-`));
const USER_DATA = path.join(tmp, 'app');
app.setPath('userData', USER_DATA);
app.setPath('documents', tmp);
const LIB = path.join(tmp, 'NEO Library');
fs.mkdirSync(LIB);
fs.writeFileSync(path.join(LIB, 'library.json'), JSON.stringify({
  authorName: 'Ada', penNames: [], firstRunDone: true, hintShown: true,
  shelves: [{ id: 'shelf-1', name: 'Works in Progress', bookIds: [] }]
}));
const loadFile = BrowserWindow.prototype.loadFile;
BrowserWindow.prototype.loadFile = function (file, opts) {
  return loadFile.call(this, path.resolve(__dirname, '..', file), opts);
};
const errors = [];
app.on('web-contents-created', (_e, contents) => {
  contents.on('console-message', (...args) => {
    const msg = typeof args[0] === 'object' && args[0] && 'message' in args[0] ? args[0].message : args[2];
    if (/Uncaught|is not defined|before initialization/.test(String(msg))) errors.push(String(msg));
  });
});
require('./isolate-test-app.js').hideWindows();
require('../main.js');

const tick = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
const WORDS = 'words typed while every save is refused';
// Windows lets nobody read a file that Chromium keeps locked, such as its cookies. NEO locks none of its own.
const textOf = (file) => {
  try { return fs.readFileSync(file, 'utf8'); } catch (err) { if (err.code !== 'EBUSY') throw err; return ''; }
};
// every file under a folder whose text holds the words, as paths relative to it
const holding = (dir) => !fs.existsSync(dir) ? [] : fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && textOf(path.join(e.parentPath, e.name)).includes(WORDS))
  .map((e) => path.relative(dir, path.join(e.parentPath, e.name)));

let failed = 0;
let passed = 0;
const check = (name, fn) => {
  try { fn(); passed++; console.log(`ok   ${name} (${CASE})`); } catch (err) { failed++; console.log(`FAIL ${name} (${CASE})\n     ${err && err.message || err}`); }
};
const finish = () => {
  console.log(`\n${passed} passed, ${failed} failed`);
  app.exit(failed ? 1 : 0);
};

// the chapter is open and loaded; now what the words are bound for is locked against every write
function refuseSaves(dir, A) {
  const file = path.join(dir, 'chapters', A + '.html');
  const list = path.join(dir, 'stickies.json');
  // a folder where the list's next write would go: every save of it is refused
  if (LOCKED && NOTE) fs.mkdirSync(list + '.tmp');
  if (LOCKED && !NOTE) { fs.rmSync(file); fs.mkdirSync(file); }
  if (FALLBACK) fs.writeFileSync(path.join(LIB, 'Unsaved'), 'a file where the Unsaved folder would go');

}

async function typeWords(wc, js) {
  await js(`(() => {
    const body = document.querySelector('.chapter-body');
    body.focus();
    const r = document.createRange();
    r.selectNodeContents(body.lastElementChild);
    r.collapse(false);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
  })()`);
  if (NOTE) {
    await js('insertPlaceholder()'); // the caret goes into the new note
    await tick(1500); // the chapter holding its flag is saved
  }
  wc.insertText(' ' + WORDS + '.');
  if (WAIT) await tick(2000); // past the save's 800 ms wait, and its refusal
  else if (NOTE) await tick(100); // typed, and not yet saved
}

function checkAfterQuit(dir, A) {
  const file = path.join(dir, 'chapters', A + '.html');
  const list = path.join(dir, 'stickies.json');
  const inLibrary = holding(LIB);
  const inApp = holding(USER_DATA);
  check('after the quit the words are in one file', () => assert.equal(inLibrary.length + inApp.length, 1, JSON.stringify({ inLibrary, inApp })));
  if (FALLBACK) {
    check('in the app\'s Unsaved folder', () => assert.match(inApp[0] || '', /^Unsaved[\\/]/));
  } else if (LOCKED) {
    check('in the library\'s Unsaved folder', () => assert.match(inLibrary[0] || '', /^Unsaved[\\/]/));
  } else {
    check('in its own file, with no copy left in Unsaved', () => {
      assert.deepEqual(inLibrary, [path.relative(LIB, NOTE ? list : file)]);
      const unsaved = path.join(LIB, 'Unsaved');
      assert.deepEqual(fs.existsSync(unsaved) ? fs.readdirSync(unsaved) : [], []);
    });
  }
  // (a note's refused save is logged, and no caller of it catches the rejection)
  check('no uncaught error on the way', () => assert.deepEqual(errors.filter((m) => !(NOTE && LOCKED && m.includes('stickies.json.tmp'))), []));
}

async function main() {
  await app.whenReady();
  for (const { k, run } of others) {
    process.stdout.write((run.stdout || '').replace(/^\d+ passed, \d+ failed\n?$/m, '') + (run.stderr || ''));
    check(`the run for "${CASES[k]}" passed`, () => assert.equal(run.status, 0, `exit ${run.status} ${run.signal || ''}`));
  }
  let win;
  while (!(win = BrowserWindow.getAllWindows()[0])) await tick(50);
  const wc = win.webContents;
  const js = (code) => wc.executeJavaScript(code, true);
  while (!(await js(`typeof library !== 'undefined' && !!library && !!library.features`).catch(() => false))) await tick(50);
  await tick(600);

  const bookId = await js(`(async () => {
    await addImportedBooks([{ name: 'Locked Chapter', chapters: [
      { title: 'One', paras: [{ text: 'The first chapter.' }] },
      { title: 'Two', paras: [{ text: 'The second chapter.' }] }] }], library.shelves[0]);
    const ids = library.shelves[0].bookIds;
    return ids[ids.length - 1];
  })()`);
  const dir = path.join(LIB, bookId);
  const [A] = JSON.parse(fs.readFileSync(path.join(dir, 'book.json'), 'utf8')).chapterOrder;
  await js(`openBook(${JSON.stringify(bookId)})`);
  await tick(800);
  refuseSaves(dir, A);
  await typeWords(wc, js);

  const refused = await js(NOTE ? 'Object.keys(sidecarPending)' : 'Object.keys(refusedTold)');
  const onPage = await js(NOTE ? 'stickies[0].text' : `chapterHTML[${JSON.stringify(A)}]`);
  check('baseline: the save was refused only where it should be, and a file (one, in Unsaved) holds the words yet only if it was', () => {
    const waiting = NOTE ? (LOCKED ? [bookId + '/stickies'] : []) : (WAIT ? [bookId + '/' + A] : []);
    assert.deepEqual(refused, waiting);
    assert.ok(onPage.includes(WORDS), 'the words reached the page');
    const kept = [...holding(LIB), ...holding(USER_DATA)];
    assert.equal(kept.length, WAIT ? 1 : 0, JSON.stringify(kept));
    if (WAIT) assert.match(kept[0], /^Unsaved[\\/]/);
  });

  app.once('will-quit', (e) => {
    e.preventDefault();
    // the quit is stopped here, so a throw nobody caught would leave NEO running for ever
    try { checkAfterQuit(path.join(LIB, bookId), A); } catch (err) { failed++; console.error(err); }
    finish();
  });
  app.quit();
}
main().catch((err) => { failed++; console.error(err); finish(); });
