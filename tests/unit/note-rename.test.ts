// Rules for renaming and moving pages while ordinary HTML notes link by address:
// - Links-Lead-Where-They-Led: after any rename or move, every address in every note leads
//   to the file it led to before, under its new name if that is the one renamed;
// - Only-Addresses-Change: nothing in a note changes but its addresses, a <title> that
//   was its file's name, and a link's words that were exactly that name; every other word,
//   headings among them, is the writer's;
// - Half-Done-Is-Finished: a rename stopped at any step is finished by the next start, to
//   the same bytes as one that was not stopped;
// - Another-Note-Is-Never-Written-Over: whatever number the disk gives a file, a rename that
//   finds another note at its new place leaves both notes as they are.
import assert from 'node:assert/strict';
import fs, { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { openTags, pathFrom } from '../../src/librarian/html-note.ts';
import { movedNote, readdress } from '../../src/librarian/note-address.ts';
import { pagesLibrary } from './pages-support.ts';

const note = (title: string, body: string, head = '') => `<!doctype html>\n<title>${title}</title>\n${head}<body>\n<h1>${title}</h1>\n${body}\n</body>\n`;

const FILES: Record<string, string> = {
  'lore/Marel\'a & Co.html': note('Marel\'a &amp; Co', `<p>See <a href="People/Ada.html#Early%20years">Ada</a>, <a href='../projects/Tide.html'>the tide</a>, <a href="Marel'a%20%26%20Co.html#top">here</a>.</p>
<p><img src="../_attachments/map%20one.png" alt="a > b"> <a href="https://example.com/Ada.html">out</a> <a href="#top">up</a></p>`),
  'lore/People/Ada.html': note('Ada', `<ul><li>In <a class="x" href="../Marel'a%20%26%20Co.html">Marel'a &amp; Co</a>, or <a href='../Marel&#39;a%20&amp;%20Co.html?v=1#deep'>so</a>.</li></ul>
<p>Typed: href="../Marel'a%20%26%20Co.html"</p>
<!-- <a href="../Marel'a%20%26%20Co.html">hidden</a> -->`, '<link rel="topic" href="../Marel\'a%20%26%20Co.html">\n'),
  'projects/Tide.html': note('Tide', '<p title=\'href="../lore/People/Ada.html"\'>A <a href=../lore/People/Ada.html>friend</a> and [[Ada]].</p>'),
  'INDEX.html': note('Index', '<p><a href="lore/People/Ada.html">Ada</a> <a href="./lore/../lore/Marel\'a%20%26%20Co.html">N</a></p>'),
  'Daily/2026/One.html': note('One', '<p><a href="../../lore/People/Ada.html">Ada</a></p>'),
  '_deprecated/Old.html': note('Old', '<p><a href="../lore/People/Ada.html">Ada</a></p>'),
  'wiki/Kelp.html': '<p data-block="a1">[[Ada]] grows.</p>',
};

/** Each file's addresses, as the files in the library they lead to. */
function leads(library: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const walk = (rel: string) => {
    for (const d of readdirSync(path.join(library, rel), { withFileTypes: true })) {
      const at = rel ? `${rel}/${d.name}` : d.name;
      if (d.name.startsWith('.')) continue;
      if (d.isDirectory()) { walk(at); continue; }
      if (!d.name.endsWith('.html')) continue;
      out[at] = [...openTags(readFileSync(path.join(library, at), 'utf8'))].flatMap(({ attrs }) => (
        [...attrs.replace(/title='[^']*'/, '').matchAll(/\b(?:href|src)=(?:"([^"]*)"|'([^']*)'|(\S+))/g)].map((m) => {
          const address = (m[1] ?? m[2] ?? m[3]!).replace(/&amp;/g, '&').replace(/&#39;/g, "'");
          const [file, tail] = [address.replace(/[?#].*$/, ''), /[?#].*$/.exec(address)?.[0] ?? ''];
          return /^https:/.test(address) || !file ? address : pathFrom(at, decodeURIComponent(file)) + tail;
        })));
    }
  };
  walk('');
  return out;
}

// A picture's other sizes and an <object>'s file are addresses too.
test('Links-Lead-Where-They-Led: every address of a srcset and of an <object> moves with the note', () => {
  const cases: [was: string, now: string][] = [
    ['<img srcset="a.png 1x, b%20c.png 2x">', '<img srcset="../a.png 1x, ../b%20c.png 2x">'],
    ['<img srcset="a.png,b.png 2x">', '<img srcset="../a.png,b.png 2x">'], // no space: one address with a comma in it
    ['<img srcset="a.png, b.png 2x">', '<img srcset="../a.png, ../b.png 2x">'],
    ['<img srcset="a.png 100w,b.png 200w">', '<img srcset="../a.png 100w,../b.png 200w">'],
    ['<source srcset=\'\n  map,%20old.png 2x,\n  ../pics/a.png\n\'>', '<source srcset=\'\n  ../map,%20old.png 2x,\n  ../../pics/a.png\n\'>'],
    ['<img SRCSET="data:image/png;base64,AAAA 1x, https://example.org/a.png 2x, /a.png 3x, a.png 4x">',
      '<img SRCSET="data:image/png;base64,AAAA 1x, https://example.org/a.png 2x, /a.png 3x, ../a.png 4x">'],
    ['<object data="../pics/chart.svg" type="image/svg+xml"></object>', '<object data="../../pics/chart.svg" type="image/svg+xml"></object>'],
    ['<OBJECT DATA=chart.svg></OBJECT>', '<OBJECT DATA="../chart.svg"></OBJECT>'],
    ['<div data="chart.svg" data-src="a.png">x</div>', '<div data="chart.svg" data-src="a.png">x</div>'], // no addresses
  ];
  for (const [was, now] of cases) assert.equal(movedNote(was, 'lore/Page.html', 'lore/deep/Page.html'), now, was);
  const renamed = readdress('lore/X.html', '<img srcset="pics/a.png 1x, pics/b.png 2x, pics/a.png 3x"><object data="pics/a.png"></object>', 'lore/pics/a.png', 'lore/pics/z.png');
  assert.deepEqual(renamed, { html: '<img srcset="pics/z.png 1x, pics/b.png 2x, pics/z.png 3x"><object data="pics/z.png"></object>', changed: 3 });
});

const RENAMES: [from: string, to: string][] = [
  ['lore/People/Ada.html', 'People/Ada Lovell.html'], // a rename
  ['lore/People/Ada.html', 'Ada.html'], // a move up
  ['lore/Marel\'a & Co.html', 'Far/Off/Marel\'a & Co.html'], // a move down, with links of its own
  ['lore/Marel\'a & Co.html', 'Far/50% #1?.html'], // both, to a name an address must escape
];
const fill = (put: (rel: string, text: string) => void) => { for (const [rel, text] of Object.entries(FILES)) put(rel, text); };
const without = (html: string) => html.replace(/(\b(?:href|src)=)(?:"[^"]*"|'[^']*'|[^\s>]+)/g, '$1').replace(/<title>.*<\/title>/, '');

for (const [from, newPath] of RENAMES) {
  const to = `lore/${newPath}`;
  // the store refuses a title that no [[link]] can name
  const unlinkable = /#/.test(newPath);
  test(`Links-Lead-Where-They-Led: ${from} to ${to}`, async (t) => {
    const { library, store, put, get, has } = pagesLibrary(t);
    fill(put);
    if (unlinkable) {
      await assert.rejects(store.rename(from, newPath, null), /cannot be a page title/);
      const back = readdress('lore/People/Ada.html', readdress('lore/People/Ada.html', FILES['lore/People/Ada.html']!, from, to).html, to, from);
      assert.equal(back.changed, 3, 'an address of any name is read back as it was written');
      return;
    }
    const before = leads(library);
    assert.ok(Object.values(before).flat().filter((l) => l.startsWith(from)).length >= 4, 'the fixture links to it');
    const done = await store.rename(from, newPath, null);
    const is = (l: string) => (l.startsWith(from) ? to + l.slice(from.length) : l);
    const expected = Object.fromEntries(Object.entries(before).map(([rel, l]) => [is(rel), rel.startsWith('_deprecated') ? l : l.map(is)]));
    assert.deepEqual(leads(library), expected);
    assert.equal(has(from), false);
    const [was, now] = [from, to].map((id) => path.basename(id, '.html').replaceAll('&', '&amp;'));
    for (const [rel, text] of Object.entries(FILES)) {
      if (rel === 'wiki/Kelp.html' || rel === 'projects/Tide.html') continue;
      const worded = rel.startsWith('_deprecated') ? text : text.replaceAll(`>${was}</a>`, `>${now}</a>`);
      assert.equal(without(get(is(rel))), without(worded), `Only-Addresses-Change in ${rel}`);
    }
    assert.equal(done.headingLeft, path.basename(from) !== path.basename(to));
  });
}

test('Only-Addresses-Change: a rename writes the notes that link to the page, their addresses and the title, and no other byte', async (t) => {
  const { store, put, get } = pagesLibrary(t);
  fill(put);
  const done = await store.rename('lore/People/Ada.html', 'People/Bea.html', null);
  assert.equal(get('lore/People/Bea.html'), FILES['lore/People/Ada.html']!.replace('<title>Ada</title>', '<title>Bea</title>'));
  assert.equal(get('projects/Tide.html'), FILES['projects/Tide.html']!.replace('href=../lore/People/Ada.html>', 'href="../lore/People/Bea.html">').replace('[[Ada]]', '[[Bea]]'));
  assert.equal(get('INDEX.html'), FILES['INDEX.html']!.replace('lore/People/Ada', 'lore/People/Bea').replace('>Ada</a>', '>Bea</a>'));
  assert.equal(get('Daily/2026/One.html'), FILES['Daily/2026/One.html']!.replace('People/Ada', 'People/Bea').replace('>Ada</a>', '>Bea</a>'));
  assert.equal(get('_deprecated/Old.html'), FILES['_deprecated/Old.html']);
  assert.equal(get('wiki/Kelp.html'), '<p data-block="a1">[[Bea]] grows.</p>');
  assert.deepEqual([done.rewrittenFiles, done.rewrittenLinks], [5, 6]);
});

test('a saved copy of a clash keeps the links it was saved with, whichever way they are written, while an ordinary note in another folder has its own rewritten', async (t) => {
  const { store, put, get } = pagesLibrary(t);
  const links = note('Tides', '<p><a href="../../lore/Harbour.html">by address</a> and [[Harbour]]</p>');
  put('lore/Harbour.html', note('Harbour', '<p>x</p>'));
  const copies = ['Conflicts/notes/Tides (from GitHub 1a2b3c4).html', 'Conflicts/lore/Tides (from GitHub 1a2b3c4).html'];
  for (const rel of [...copies, 'Daily/notes/Tides.html']) put(rel, links);
  await store.rename('lore/Harbour.html', 'Quay.html', null);
  assert.equal(get('Daily/notes/Tides.html'), links.replace('Harbour.html', 'Quay.html').replace('[[Harbour]]', '[[Quay]]'), 'the baseline: the rename rewrites both kinds of link');
  for (const rel of copies) assert.equal(get(rel), links, rel);
});

test('a note whose title another page holds gives up its addresses and none of that page\'s [[links]]', async (t) => {
  const { store, put, get } = pagesLibrary(t);
  put('wiki/Ada.html', '<p>The one [[Ada]] means.</p>');
  put('lore/Ada.html', note('Ada', '<p>x</p>'));
  put('lore/Bay.html', note('Bay', '<p><a href="Ada.html">a</a> and [[Ada]]</p>'));
  await store.rename('lore/Ada.html', 'Bea.html', null);
  assert.equal(get('lore/Bay.html'), note('Bay', '<p><a href="Bea.html">a</a> and [[Ada]]</p>'));
  assert.equal(get('wiki/Ada.html'), '<p>The one [[Ada]] means.</p>');
});

for (const stopAt of ['journal', 'move', 'rewrite'] as const) {
  test(`Half-Done-Is-Finished: a note moved to another folder, stopped at ${stopAt}`, async (t) => {
    const [from, to] = ['lore/Marel\'a & Co.html', 'Far/Marel\'a & Co.html'];
    const whole = pagesLibrary(t);
    fill(whole.put);
    await whole.store.rename(from, to, null);
    let stop = true;
    const half = pagesLibrary(t, { onStep: (step) => { if (stop && step === stopAt) throw new Error('stopped'); } });
    fill(half.put);
    await assert.rejects(half.store.rename(from, to, null), /stopped/);
    stop = false;
    await half.store.recover(null);
    if (stopAt === 'journal') await half.store.rename(from, to, null);
    for (const rel of [...Object.keys(FILES).filter((f) => f !== from), `lore/${to}`]) assert.equal(half.get(rel), whole.get(rel), rel);
    assert.equal(half.has(from), false);
  });
}

test('Half-Done-Is-Finished: a stop between writing a moved note and removing the old one leaves one note', async (t) => {
  const { store, put, get, has } = pagesLibrary(t);
  fill(put);
  const [from, to] = ['lore/People/Ada.html', 'lore/Ada.html'];
  const next = movedNote(FILES[from]!, from, to);
  assert.notEqual(next, FILES[from], 'its addresses change with its folder');
  const journal = (files: string[]) => put('.neo/pages/.rename.json', JSON.stringify({ version: 1, from, to, titles: false, files, at: '2026-12-22T00:00:00.000Z' }));
  journal(['INDEX.html']);
  put(to, next);
  await store.recover(null);
  assert.equal(has(from), false);
  assert.equal(get(to), next);
  assert.equal(get('INDEX.html'), FILES['INDEX.html']!.replace('lore/People/Ada', 'lore/Ada'));
  // but another note at the new place is never written over
  put(from, FILES[from]!);
  put(to, note('Ada', '<p>Another.</p>'));
  journal([]);
  assert.equal(await store.recover(null), null, 'the rename is set aside');
  assert.equal(has('.neo/pages/.rename.json'), false);
  assert.equal(get(from), FILES[from]);
  assert.equal(get(to), note('Ada', '<p>Another.</p>'));
});

// Windows numbers files in 64 bits, more than a JavaScript number holds, so two files beside
// each other can round to one number. Only a stat that asks for a bigint tells them apart.
function numberFilesAsWindowsDoes(t: TestContext): (file: string) => { rounded: number; whole: bigint } {
  const real = fs.statSync;
  const given = new Map<bigint, bigint>();
  const wide = (file: fs.PathLike) => {
    const { ino } = real(file, { bigint: true });
    if (!given.has(ino)) given.set(ino, (4096n << 48n) + 500_000n + BigInt(given.size));
    return given.get(ino)!;
  };
  const mocked = t.mock.method(fs, 'statSync', (file: fs.PathLike, options?: fs.StatSyncOptions) => {
    const s = real(file, options);
    if (s) s.ino = typeof s.ino === 'bigint' ? wide(file) : Number(wide(file));
    return s;
  });
  syncBuiltinESMExports();
  t.after(() => { mocked.mock.restore(); syncBuiltinESMExports(); });
  return (file) => ({ rounded: statSync(file).ino, whole: statSync(file, { bigint: true }).ino });
}

for (const [from, to] of [['lore/People/Ada.html', 'lore/Ada.html'], ['lore/People/Ada.html', 'lore/People/Bea.html']] as const) {
  test(`Another-Note-Is-Never-Written-Over: ${from} to ${to}, where Windows numbers the two files alike`, async (t) => {
    const { library, store, put, get, has } = pagesLibrary(t);
    const numbers = numberFilesAsWindowsDoes(t);
    const another = note('Another', '<p>Another.</p>');
    put(from, FILES[from]!);
    put(to, another);
    const [a, b] = [numbers(path.join(library, from)), numbers(path.join(library, to))];
    assert.equal(a.rounded, b.rounded, 'the two numbers look alike');
    assert.notEqual(a.whole, b.whole, 'and are not');
    const journal = () => put('.neo/pages/.rename.json', JSON.stringify({ version: 1, from, to, titles: false, files: [], at: '2026-12-22T00:00:00.000Z' }));
    journal();
    assert.equal(await store.recover(null), null, 'the rename is set aside');
    assert.equal(get(to), another);
    assert.equal(get(from), FILES[from]);
    // and with nothing in its way the same rename is finished
    fs.rmSync(path.join(library, to));
    journal();
    assert.equal((await store.recover(null))?.id, to);
    assert.equal(has(from), false);
  });
}

test('a rename note naming a file it could not have planned is ignored', async (t) => {
  const { library, store, put, has, lines } = pagesLibrary(t);
  fill(put);
  for (const file of ['.git/config.html', '../out.html', '_deprecated/Old.html', 'Backups/x.html', 'INDEX.txt', 'a//b.html']) {
    put('.neo/pages/.rename.json', JSON.stringify({ version: 1, from: 'lore/People/Ada.html', to: 'lore/Ada.html', files: [file], at: '2026-12-22T00:00:00.000Z' }));
    assert.equal(await store.recover(null), null, file);
    assert.ok(has('lore/People/Ada.html'));
  }
  assert.equal(lines.filter((l) => /not a safe rename note/.test(l.message)).length, 6);
  writeFileSync(path.join(library, '.neo/pages/.rename.json'), JSON.stringify({ version: 1, from: 'lore/People/Ada.html', to: 'lore/Ada.html', files: ['INDEX.html'], at: '2026-12-22T00:00:00.000Z' }));
  assert.equal((await store.recover(null))?.id, 'lore/Ada.html', 'and one it could have is finished');
  assert.ok(statSync(path.join(library, 'lore/Ada.html')).isFile());
});
