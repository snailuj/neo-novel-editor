// Rule: words typed into a chapter whose saves the disk refuses are on disk after the
// writer quits NEO. They go to the library's Unsaved folder, and if the library refuses
// that too, to the app's own Unsaved folder. The save is refused for real: a folder stands
// where the chapter file should be, as an antivirus lock would refuse it. The quit is real
// too: app.quit() closes the window, which runs the window's own beforeunload.
// Run with `xvfb-run -a electron --no-sandbox scripts/refused-save-quit.e2e.js`. It runs the
// fallback case first, in a second NEO of its own, because a quit ends the process.

'use strict';

const { app, BrowserWindow } = require('electron');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const FALLBACK = process.env.NEO_E2E_KEEP_FALLBACK === '1';
const CASE = FALLBACK ? 'the library refuses the keep too' : 'the library keeps them';
let fallbackRun = null;
if (!FALLBACK) {
  fallbackRun = spawnSync(process.execPath, process.argv.slice(1), {
    env: { ...process.env, NEO_E2E_KEEP_FALLBACK: '1' }, encoding: 'utf8', timeout: 300000,
  });
}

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
// every file under a folder whose text holds the words, as paths relative to it
const holding = (dir) => !fs.existsSync(dir) ? [] : fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && fs.readFileSync(path.join(e.parentPath, e.name), 'utf8').includes(WORDS))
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

async function main() {
  await app.whenReady();
  if (fallbackRun) {
    process.stdout.write((fallbackRun.stdout || '').replace(/^\d+ passed, \d+ failed\n?$/m, '') + (fallbackRun.stderr || ''));
    check('the fallback run passed', () => assert.equal(fallbackRun.status, 0, `exit ${fallbackRun.status} ${fallbackRun.signal || ''}`));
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
  // the chapter is open and loaded; now its file is locked against every write
  const file = path.join(dir, 'chapters', A + '.html');
  fs.rmSync(file);
  fs.mkdirSync(file);
  if (FALLBACK) fs.writeFileSync(path.join(LIB, 'Unsaved'), 'a file where the Unsaved folder would go');

  await js(`(() => {
    const body = document.querySelector('.chapter-body');
    body.focus();
    const r = document.createRange();
    r.selectNodeContents(body.lastElementChild);
    r.collapse(false);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
  })()`);
  wc.insertText(' ' + WORDS + '.');
  await tick(2000); // past the save's 800 ms wait, and its refusal

  const refused = await js('Object.keys(refusedSaves)');
  const onPage = await js(`chapterHTML[${JSON.stringify(A)}]`);
  check('baseline: the save was refused and the words are on the page only', () => {
    assert.deepEqual(refused, [bookId + '/' + A]);
    assert.ok(onPage.includes(WORDS), 'the words reached the page');
    assert.deepEqual([...holding(LIB), ...holding(USER_DATA)], []);
  });

  app.once('will-quit', (e) => {
    e.preventDefault();
    const inLibrary = holding(LIB);
    const inApp = holding(USER_DATA);
    check('after the quit the words are in one file', () => assert.equal(inLibrary.length + inApp.length, 1, JSON.stringify({ inLibrary, inApp })));
    if (FALLBACK) {
      check('in the app\'s Unsaved folder', () => assert.match(inApp[0] || '', /^Unsaved[\\/]/));
    } else {
      check('in the library\'s Unsaved folder', () => assert.match(inLibrary[0] || '', /^Unsaved[\\/]/));
    }
    check('no uncaught error on the way', () => assert.deepEqual(errors, []));
    finish();
  });
  app.quit();
}
main().catch((err) => { failed++; console.error(err); finish(); });
