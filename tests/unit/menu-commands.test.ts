import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

// Rules for the menu as the command palette has it (menu-commands.js), over the whole menu of the
// real main.js, on every platform, and wherever the writer is:
// - every item that does something is one command, once, in its own words, and can be run just when
//   the item can;
// - running it by its id does what a click on the item does;
// - its id does not change with the language, with where the writer is, or between versions;
// - it shows the key the writer gave it, and leaves that key to the window, which answers it (src/palette).

const root = fileURLToPath(new URL('../../', import.meta.url));
const source = readFileSync(path.join(root, 'main.js'), 'utf8');
const fromMain = createRequire(path.join(root, 'main.js'));
const FEATURES = Object.fromEntries(['cards', 'notesPages', 'poetry', 'footnotes', 'formatting', 'penNames', 'covers', 'pages', 'focus', 'readAloud', 'vim', 'exports'].map((key) => [key, true]));
const PLATFORMS = ['darwin', 'win32', 'linux'];
const PLACES = {
  shelf: {}, book: { book: true }, notes: { notes: true },
  script: { book: true, on: true, element: 'action' },
};

interface Item { label?: string; role?: string; type?: string; id?: string; enabled?: boolean; visible?: boolean; accelerator?: string; registerAccelerator?: boolean; click?(...args: unknown[]): void; submenu?: Item[] }
interface Listed { id: string; words: string; key: string | null; enabled: boolean; place: string; role?: string }

/** main.js on a platform with every feature on. `done` hears what is sent to the window and what is asked of Electron. */
function main(platform: string) {
  const on = new Map<string, (...args: any[]) => void>();
  const handlers = new Map<string, (...args: any[]) => unknown>();
  const done: unknown[] = [];
  let template: Item[] = [];
  // whatever is called on a window, its page or the app is heard by its name
  const hears = (name: string): any => new Proxy(function () {}, {
    get: (_t, key) => (key === 'webContents' ? hears('page') : key === 'send' ? (_ch: string, msg: unknown) => { done.push(msg); }
      : key === 'isMaximized' || key === 'isFullScreen' ? () => false : (...args: unknown[]) => { done.push([name, String(key), ...args]); }),
  });
  const win = hears('window');
  const electron = {
    app: new Proxy({ commandLine: { appendSwitch() {} }, getPath: () => path.join(os.tmpdir(), 'neo-menu-commands'), getLocale: () => 'en', requestSingleInstanceLock: () => true, whenReady: () => ({ then() {} }), on() {} } as any,
      { get: (t, key) => t[key] ?? ((...args: unknown[]) => { done.push(['app', String(key), ...args]); }) }),
    ipcMain: { on: (name: string, fn: any) => on.set(name, fn), handle: (name: string, fn: any) => handlers.set(name, fn) },
    BrowserWindow: { getFocusedWindow: () => win, getAllWindows: () => [win], fromWebContents: () => win },
    Menu: {
      buildFromTemplate: (items: Item[]) => { template = items; return { items: [] }; },
      setApplicationMenu() {},
      sendActionToFirstResponder: (action: string) => { done.push(['system', action]); },
    },
    dialog: { showOpenDialog: async () => { done.push('folder'); return { canceled: true }; }, showMessageBox: async () => { done.push('message'); return { response: 0 }; } },
    utilityProcess: { fork: () => ({ on() {}, postMessage() {} }) }, shell: {}, screen: {},
  };
  const context = vm.createContext({
    require: (name: string) => (name === 'electron' ? electron : fromMain(name)), __dirname: root,
    process: { platform, on() {}, env: {} }, console, Buffer, setImmediate: (fn: () => void) => fn(),
  });
  vm.runInContext(source, context, { filename: path.join(root, 'main.js') });
  on.get('features:state')!(null, FEATURES);
  return {
    at(state: object) { on.get('script:state')!(null, { book: false, notes: false, on: false, ...state }); vm.runInContext('buildMenu()', context); },
    keys(own: object) { on.get('menu:keys')!(null, own); },
    language(dict: Record<string, string> | null) { vm.runInContext('NeoI18n', context).setLocale(dict ? 'fr' : 'en', dict ?? {}, {}); vm.runInContext('buildMenu()', context); },
    template: () => template,
    list(): Listed[] { const e: { returnValue?: string } = {}; on.get('menu:commands')!(e); return JSON.parse(JSON.stringify(e.returnValue)); },
    run: async (id: string) => handlers.get('menu:run')!({ sender: {} }, id) as unknown[],
    heard: () => JSON.parse(JSON.stringify(done.splice(0))) as unknown[],
  };
}

/** The items a click on which does something, as the writer sees them: a grey submenu can't be opened. */
function leaves(items: Item[], above: string[] = [], open = true): { item: Item; path: string[]; open: boolean }[] {
  return items.filter((item) => item.visible !== false && item.type !== 'separator').flatMap((item) => {
    const [path, on] = [[...above, item.label ?? ''], open && item.enabled !== false];
    return item.submenu ? leaves(item.submenu, path, on) : [{ item, path, open: on }];
  });
}
/** The Mac's own menu of what other apps offer, and its own About, which Help has NEO's of. */
const LEFT_OUT = new Set(['services', 'about']);
/** Words that don't say on their own what they act on, which their menu's name does. */
const UNCLEAR = new Set(['Close', 'Zoom']);
const wanted = (items: Item[]) => Array.from(leaves(items)).filter(({ item }) => !LEFT_OUT.has(item.role ?? ''));

after(() => { createRequire(import.meta.url)('../../i18n.js').setLocale('en', {}, {}); });

for (const platform of PLATFORMS) {
  for (const [place, state] of Object.entries(PLACES)) {
    test(`${platform}, ${place}: each item is one command, in its words, that can be run when the item can and does what it does`, async () => {
      const neo = main(platform);
      neo.at(state);
      const [items, commands] = [wanted(neo.template()), neo.list()];
      assert.ok(items.length > 50, `${items.length} items`);
      assert.deepEqual(commands.map((c) => c.words), items.map(({ path }) => (UNCLEAR.has(path.at(-1)!) ? path : path.slice(1)).join(': ').replace(/&&/g, '&')));
      assert.deepEqual(commands.map((c) => c.enabled), items.map(({ open }) => open));
      assert.equal(new Set(commands.map((c) => c.id)).size, commands.length, 'an id is used once');
      neo.heard();
      for (const [i, { item }] of items.entries()) {
        const { id, words, enabled } = commands[i]!;
        if (!enabled) {
          await assert.rejects(() => neo.run(id), words);
          assert.deepEqual(neo.heard(), [], `${words} did something`);
          continue;
        }
        const answered = await neo.run(id);
        const ran = [...JSON.parse(JSON.stringify(answered)), ...neo.heard()];
        assert.ok(ran.length > 0, `${words} did nothing`);
        if (!item.click) continue; // Electron's own: what each does is below
        item.click({}, null, {});
        assert.deepEqual(ran, neo.heard(), words);
      }
    });
  }
  test(`${platform}: Electron's own items do what they are called`, async () => {
    const neo = main(platform);
    neo.at(PLACES.book);
    const roles = Object.fromEntries(neo.list().filter((c) => c.role).map((c) => [c.role!, c.id]));
    const page = { undo: 'undo', redo: 'redo', cut: 'cut', copy: 'copy', paste: 'paste', pasteAndMatchStyle: 'pasteAndMatchStyle', selectAll: 'selectAll' };
    const mac = { hide: ['app', 'hide'], hideOthers: ['system', 'hideOtherApplications:'], unhide: ['app', 'show'], front: ['system', 'arrangeInFront:'] };
    const does = { ...Object.fromEntries(Object.entries(page).map(([role, name]) => [role, ['page', name]])), minimize: ['window', 'minimize'], zoom: ['window', 'maximize'], close: ['window', 'close'], quit: ['app', 'quit'], ...(platform === 'darwin' ? mac : {}) };
    assert.deepEqual(Object.keys(roles).sort(), Object.keys(does).sort());
    neo.heard();
    for (const [role, what] of Object.entries(does)) {
      await neo.run(roles[role]!);
      assert.deepEqual(neo.heard(), [what], role);
    }
  });
}

for (const platform of PLATFORMS) {
  test(`${platform}: each item shows the writer's key, or none where it was taken off, and Electron answers neither`, () => {
    const neo = main(platform);
    // hidden ones too: a key of theirs is answered whether they show or not
    const every = (items: Item[]): Item[] => Array.from(items).flatMap((item) => (item.submenu ? every(item.submenu) : item.type === 'separator' ? [] : [item]));
    const seen = (): Record<string, unknown[]> => Object.fromEntries(every(neo.template()).map(({ id, accelerator, registerAccelerator }) => [id, [accelerator, registerAccelerator]]));
    for (const [place, state] of Object.entries(PLACES)) {
      neo.at(state);
      const [first, listed] = [seen(), neo.list()];
      const ids = Object.keys(first);
      assert.ok(ids.length > 60 && Object.values(first).some(([key]) => key) && Object.values(first).some(([key]) => !key), place);
      neo.keys(Object.fromEntries([...ids.map((id, i) => [id, i % 3 ? `CmdOrCtrl+Alt+F${i}` : null]), ['File/Gone', 'Alt+G']]));
      assert.deepEqual(seen(), Object.fromEntries(ids.map((id, i) => [id, [i % 3 ? `CmdOrCtrl+Alt+F${i}` : '', false]])), place);
      assert.deepEqual(neo.list(), listed, 'the palette still hears which key is NEO\'s');
      neo.keys({});
      assert.deepEqual(seen(), first);
      assert.deepEqual(neo.list(), listed);
    }
  });
}

test('an id is the same in another language and wherever the writer is, and the words are that language\'s', () => {
  const neo = main('linux');
  const byPlace = Object.values(PLACES).map((state) => { neo.at(state); return new Map(neo.list().map((c) => [c.id, c.words])); });
  // Left and Right are in two menus, so an id that forgot the menu above would name two
  for (const ids of byPlace) for (const [id, words] of ids) for (const other of byPlace) assert.equal(other.get(id) ?? words, words);
  neo.at(PLACES.book);
  const english = neo.list();
  neo.language({ File: 'Fichier', Export: 'Exporter', Left: 'Gauche', 'Take Snapshot': 'Prendre un instantané', 'Email Draft to Myself': 'M’envoyer le brouillon' });
  const french = neo.list();
  neo.language(null);
  assert.deepEqual(french.map((c) => [c.id, c.place]), english.map((c) => [c.id, c.place]));
  assert.ok(french.some((c) => c.words === 'Prendre un instantané') && french.some((c) => c.words === 'Exporter: PDF (.pdf)'));
});

// A key of the writer's own and what was used lately are kept by the id. An item given other words
// upstream must say `id: '<the old one>'` in main.js; one that is gone for good leaves this list by hand.
test('no id NEO has had is lost', () => {
  const kept = readFileSync(new URL('../fixtures/menu-command-ids.txt', import.meta.url), 'utf8').trim().split(/\r?\n/);
  const now = new Set(PLATFORMS.flatMap((platform) => {
    const neo = main(platform);
    return Object.values(PLACES).flatMap((state) => { neo.at(state); return neo.list().map((c) => c.id); });
  }));
  assert.ok(kept.length > 90, `${kept.length} ids`);
  assert.deepEqual(kept.filter((id) => !now.has(id)), []);
  assert.deepEqual([...now].filter((id) => !id.startsWith('plugin:') && !kept.includes(id)), [], 'new ids to add to the list');
});

// Written by hand, for what an item does with no book open is in the page. One missing here or there is
// offered on the shelf and does nothing, or is refused in a book.
const FOR_A_BOOK = [
  /^File\/(?:Export\/.+|Email Draft to Myself|Take Snapshot|Import Chapters…)$/, /^Edit\/Find & Replace$/,
  /^Format\/(?:Align Paragraph|Align Book Prose)\/.+$/, /^Format\/(?:Flush|Poetry) Paragraph$/,
  /^Format\/(?:Scene Heading|Action|Character|Parenthetical|Dialogue|Transition|Shot|Underline Scene Headings|\(CONT'D\) for a Returning Speaker)$/,
];
test('each item that works on the open book, and no other, says that it needs one', () => {
  const met = new Set<RegExp>();
  for (const platform of PLATFORMS) {
    const neo = main(platform);
    for (const state of Object.values(PLACES)) {
      neo.at(state);
      for (const { id, place } of neo.list()) {
        const rule = FOR_A_BOOK.find((one) => one.test(id));
        if (rule) met.add(rule);
        assert.equal(place === 'book', !!rule, `${id} on ${platform}`);
      }
    }
  }
  assert.equal(met.size, FOR_A_BOOK.length);
});

test('what a book has to be open for says so, and so does what the notes grey', () => {
  const neo = main('linux');
  neo.at(PLACES.notes);
  for (const { words, enabled, place } of neo.list()) if (!enabled) assert.notEqual(place, '', `${words} is grey over the notes and does not say where it works`);
  const place = Object.fromEntries(neo.list().map((c) => [c.words, c.place]));
  assert.deepEqual([place['Take Snapshot'], place['Export: PDF (.pdf)'], place['Goals…'], place['Import Manuscripts…'], place['Copy']], ['book', 'book', 'books', '', 'text']);
});
