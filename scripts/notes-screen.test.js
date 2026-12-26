'use strict';

// The Notes screen's rules (notes-screen.js), without a window: which side NEO opens on, how wide
// the list may be, what the edge's keys do, and which menu commands act while the notes show. The
// widths are pixels at Interface size 1. The screen itself is looked at in
// tests/e2e/notes-screen.spec.mjs.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { test } = require('node:test');
const N = require('../notes-screen.js');

const rooms = [200, 466, 700, 743, 744, 879, 880, 1024, 1440, 3000];
const widths = [-50, 0, 299, 300, 344, 480, 481, 1e9, Infinity, -Infinity, NaN];

test('the list stays between 300 and 480 and leaves the note 400, whatever the width asked for, in any window with room for both', () => {
  let checked = 0;
  for (const room of rooms.filter((r) => r >= 700)) {
    for (const asked of widths) {
      const got = N.clamp(asked, N.limits(room));
      assert.ok(got >= 300 && got <= 480, `${asked} in ${room}: ${got}`);
      assert.ok(room - got >= 400, `${asked} in ${room} leaves the note ${room - got}`);
      checked++;
    }
  }
  assert.equal(checked, 8 * widths.length);
  assert.deepEqual([N.limits(700), N.limits(1440)], [{ min: 300, max: 300 }, { min: 300, max: 480 }]);
});

test('with no room for both, as at a large Interface size, neither side is ever wider than the window', () => {
  for (const room of rooms.filter((r) => r < 700)) {
    for (const asked of widths) {
      const got = N.clamp(asked, N.limits(room));
      assert.ok(got > 0 && got < room / 2, `${asked} in ${room}: ${got}`);
    }
  }
});

test('the edge moves 16 with an arrow and 64 with Shift, stops at its limits, and has no other keys', () => {
  const limits = N.limits(1440);
  const key = (key, width, shiftKey = false) => N.keyWidth({ key, shiftKey, width, limits });
  assert.deepEqual([key('ArrowRight', 344), key('ArrowLeft', 344), key('ArrowRight', 344, true), key('ArrowLeft', 400, true)], [360, 328, 408, 336]);
  assert.deepEqual([key('ArrowRight', 480), key('ArrowLeft', 300), key('Home', 344), key('End', 344)], [480, 300, 300, 480]);
  for (const other of ['Enter', 'a', 'Escape', 'ArrowUp', 'Tab', ' ']) assert.equal(key(other, 344), null, other);
});

test('NEO opens where the writer last was, on Notes when there are no books, and never on a Notes screen nothing fills', () => {
  const cases = [null, 'books', 'notes', 'nonsense'].flatMap((kept) => [null, 0, 1, 9].flatMap((books) => [null, true, false]
    .map((filled) => ({ kept, books, filled, place: N.startPlace({ kept, books, filled }) }))));
  for (const c of cases) {
    const want = c.filled === false ? 'books' : c.books === 0 || c.kept === 'notes' ? 'notes' : 'books';
    assert.equal(c.place, want, JSON.stringify(c));
  }
  assert.equal(cases.length, 48);
});

// Every message the window answers (app/print.js) is named here or by the screen, so one added
// later fails until someone says whether it is the open book's.
const BOOKS_ONLY = ['export', 'scriptElement', 'scriptStyle', 'scriptPageBreak', 'emailDraft', 'snapshot', 'find', 'spellcheck',
  'reshelve', 'typewriter', 'nbspMarks', 'pagedView', 'pageWidth', 'twoPageView', 'focus', 'focusCycle', 'importChapters', 'stats',
  'chapterStep', 'coverArt', 'align', 'alignBook', 'poetry', 'flush', 'fontSize', 'dropCap'];

test('each menu message either acts on the whole app or is the open book\'s, which the Notes screen refuses', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app', 'print.js'), 'utf8');
  const answered = new Set([...source.matchAll(/msg\.type === '([\w-]+)'/g)].map((m) => m[1]));
  assert.ok(answered.size > 40, `${answered.size} messages found`);
  assert.deepEqual([...answered].filter((type) => N.forWholeApp(type) === BOOKS_ONLY.includes(type)), []);
  assert.deepEqual(BOOKS_ONLY.filter((type) => !answered.has(type)), []);
});

test('a language that names the Notes tab names Book notes too', () => {
  const dir = path.join(__dirname, '..', 'locales');
  const named = fs.readdirSync(dir).filter((f) => f !== '_template.json')
    .map((f) => [f, JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))]).filter(([, d]) => d.Notes);
  assert.ok(named.length > 10, `${named.length} languages name the Notes tab`);
  assert.deepEqual(named.filter(([, d]) => !d['Book notes']).map(([f]) => f), []);
});

// The menu bar as main.js builds it while the Notes screen shows, every feature on, and what each
// item sends the window when chosen (main.js is loaded the way format-menu.test.js does).
function notesMenu(platform) {
  const root = path.join(__dirname, '..');
  const localRequire = createRequire(path.join(root, 'main.js'));
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-notes-menu-'));
  const listeners = new Map();
  const sent = [];
  let template = null;
  const window = { webContents: { send: (_ch, msg) => sent.push(msg.type) }, isFullScreen: () => false, setFullScreen() {} };
  const electron = {
    app: { commandLine: { appendSwitch() {} }, getPath: () => folder, getLocale: () => 'en', requestSingleInstanceLock: () => true, whenReady: () => ({ then() {} }), on() {} },
    ipcMain: { on: (name, fn) => listeners.set(name, fn), handle() {} },
    BrowserWindow: { getFocusedWindow: () => window, getAllWindows: () => [] },
    Menu: { buildFromTemplate: (items) => ({ items: [], template: items }), setApplicationMenu: (menu) => { template = menu.template; } },
    dialog: {},
    shell: {},
    utilityProcess: { fork: () => ({ on() {}, postMessage() {} }) },
    screen: {}
  };
  const context = vm.createContext({
    require: (name) => name === 'electron' ? electron : localRequire(name),
    __dirname: root,
    process: { platform, on() {} },
    console,
    Buffer,
    setImmediate: (fn) => fn()
  });
  vm.runInContext(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), context, { filename: path.join(root, 'main.js') });
  context.folder = folder;
  vm.runInContext('LIBRARY_DIR = folder;', context);
  listeners.get('features:state')(null, { formatting: true, pages: true, poetry: true, focus: true, exports: true, covers: true, penNames: true });
  // shown pages, so that no item is grey for a reason of its own
  listeners.get('pages:state')(null, { paged: true, twoUp: false });
  listeners.get('script:state')(null, { notes: true, book: false });
  return { template, sent, done: () => fs.rmSync(folder, { recursive: true, force: true }) };
}

test('while the Notes screen shows, the menu greys exactly the items the window would refuse', () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    const { template, sent, done } = notesMenu(platform);
    const wrong = [];
    const count = { grey: 0, live: 0 };
    const look = (items, greyAbove) => {
      for (const item of items || []) {
        const grey = greyAbove || item.enabled === false;
        sent.length = 0;
        if (item.click) item.click(item, null, { triggeredByAccelerator: false });
        const type = sent[0];
        if (type) {
          count[grey ? 'grey' : 'live']++;
          if (grey === N.forWholeApp(type)) wrong.push(`${item.label} (${type}) is ${grey ? 'grey' : 'live'}`);
        }
        look(item.submenu, grey);
      }
    };
    look(template, false);
    done();
    assert.deepEqual(wrong, [], platform);
    assert.ok(count.grey > 30 && count.live > 10, `${platform}: ${JSON.stringify(count)}`);
  }
});
