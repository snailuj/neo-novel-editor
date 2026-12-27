// Pocket has its own doorway to the library, so it saves a made book itself. The bridge is
// loaded as the page loads it, over a Filesystem plugin backed by a temp folder.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

function pocket(t, fail = () => false) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-pocket-make-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const real = (o) => path.join(home, o.path);
  const refuse = (what) => { if (fail(what)) throw new Error('EIO ' + what); };
  const Filesystem = {
    async mkdir(o) { fs.mkdirSync(real(o), { recursive: !!o.recursive }); },
    async readFile(o) { return { data: fs.readFileSync(real(o), 'utf8') }; },
    async writeFile(o) { refuse(o.path); fs.mkdirSync(path.dirname(real(o)), { recursive: true }); fs.writeFileSync(real(o), o.data); },
    async rename(o) { if (!o.from.endsWith('.tmp')) refuse('the folder'); fs.renameSync(path.join(home, o.from), path.join(home, o.to)); },
    async deleteFile(o) { fs.rmSync(real(o)); },
    async rmdir(o) { fs.rmSync(real(o), { recursive: !!o.recursive }); },
  };
  const window = { Capacitor: { Plugins: { Filesystem }, getPlatform: () => 'android' } };
  const node = () => ({ style: {}, appendChild() {}, addEventListener() {}, querySelector: () => null, classList: { add() {}, remove() {} } });
  const document = { addEventListener() {}, createElement: node, body: node(), documentElement: node(), querySelector: () => null, getElementById: () => null };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'pocket', 'www', 'pocket-bridge.js'), 'utf8'),
    { window, document, navigator: {}, console, setTimeout, clearTimeout });
  const lib = path.join(home, 'NEO Library');
  const under = (rel = '') => (fs.existsSync(path.join(lib, rel)) ? fs.readdirSync(path.join(lib, rel), { withFileTypes: true }) : [])
    .flatMap((e) => (e.isDirectory() ? [`${rel}${e.name}/`, ...under(`${rel}${e.name}/`)] : [rel + e.name])).sort();
  const read = (...p) => fs.readFileSync(path.join(lib, ...p), 'utf8');
  return { neo: window.neo, lib, under, read };
}

const draft = () => ({
  meta: { title: 'The Salt Ledger', wordGoal: 90000, chapterOrder: ['ch-b', 'ch-a'], chapterTitles: { 'ch-a': 'Low Water' }, chapterKinds: { 'ch-b': 'part' }, wordCount: 4, madeFrom: 'writing/salt.html' },
  chapters: { 'ch-a': '<p>Nobody came at all.</p>', 'ch-b': '<p>Act the First</p>' },
  stickies: [{ id: 's-1', chapterId: 'ch-a', text: 'the loft', resolved: false }],
});

test('Pocket saves a made book whole, with nothing left in the stage', async (t) => {
  const h = pocket(t);
  fs.mkdirSync(path.join(h.lib, '.making', 'book-left-behind'), { recursive: true });
  const book = await h.neo.makeBook(draft());
  const at = `${book.id}/`;
  assert.deepStrictEqual(h.under(), [at, ...['book.json', 'chapters/', 'chapters/ch-a.html', 'chapters/ch-b.html', 'darlings.json', 'notes.html', 'outline.html', 'stickies.json'].map((f) => at + f)]);
  assert.strictEqual(h.read(book.id, 'chapters', 'ch-a.html'), '<p>Nobody came at all.</p>');
  assert.deepStrictEqual(JSON.parse(h.read(book.id, 'stickies.json')), draft().stickies);
  const meta = JSON.parse(h.read(book.id, 'book.json'));
  assert.deepStrictEqual(
    [meta.id, meta.title, meta.author, meta.wordGoal, meta.chapterOrder, meta.chapterTitles, meta.chapterKinds, meta.wordCount, meta.madeFrom],
    [book.id, 'The Salt Ledger', 'Anonymous', 90000, ['ch-b', 'ch-a'], { 'ch-a': 'Low Water' }, { 'ch-b': 'part' }, 4, 'writing/salt.html']);
});

test('Pocket keeps the hub and tab names a made book is given', async (t) => {
  const h = pocket(t);
  const base = draft();
  const extra = { hub: 'projects/salt.html', tabNames: { notes: 'Jottings', outline: 'Plan' } };
  const book = await h.neo.makeBook({ ...base, meta: { ...base.meta, ...extra } });
  const meta = JSON.parse(h.read(book.id, 'book.json'));
  assert.deepStrictEqual({ hub: meta.hub, tabNames: meta.tabNames }, extra);
});

test('Pocket makes books asked for at once whole, each on its own, even when one of them fails', async (t) => {
  let writes = 0;
  const h = pocket(t, (what) => /ch-a\.html/.test(what) && ++writes === 2);
  const asked = await Promise.allSettled([1, 2, 3].map(() => h.neo.makeBook(draft())));
  assert.deepStrictEqual(asked.map((a) => a.status), ['fulfilled', 'rejected', 'fulfilled']);
  const ids = asked.flatMap((a) => (a.value ? [a.value.id] : [])).sort();
  const names = ['book.json', 'chapters/', 'chapters/ch-a.html', 'chapters/ch-b.html', 'darlings.json', 'notes.html', 'outline.html', 'stickies.json'];
  assert.deepStrictEqual(h.under(), ids.flatMap((id) => [`${id}/`, ...names.map((f) => `${id}/${f}`)]).sort());
});

test('Pocket leaves no book and no stage when a write or the rename fails', async (t) => {
  for (const failing of ['ch-b.html', 'ch-a.html', 'notes.html', 'outline.html', 'darlings.json', 'stickies.json', 'book.json', 'the folder']) {
    const h = pocket(t, (what) => what === failing || what.endsWith(`/${failing}.tmp`) || what.endsWith(`/${failing}`));
    await assert.rejects(h.neo.makeBook(draft()), /EIO/, failing);
    assert.deepStrictEqual(h.under(), [], failing);
  }
});

test('Pocket refuses a draft that is not a whole book, and writes nothing', async (t) => {
  const { badDrafts } = await import('../tests/support/bad-drafts.ts');
  const h = pocket(t);
  for (const [name, bad] of badDrafts(draft())) {
    await assert.rejects(h.neo.makeBook(bad), /\[store:unreadable/, name);
    assert.deepStrictEqual(h.under(), [], name);
  }
});
