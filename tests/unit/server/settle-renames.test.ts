// Rule Renames-Hold-Nothing-Up: when a device renames a page and GitHub renames or moves it too
// before the next sync, the sync goes on, the page has one place, no word of either side is lost,
// and what each device hears names no file that is not served.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { below, by, clone, head, LINES, logged, SECRET, seedAll, text, type Clone, type Lib } from './clone.ts';
import { git, NEW, pushFrom } from './history-support.ts';
import { write } from './vault.ts';

const HERE = 'lore/here.html', THERE = 'lore/there.html', OUT = '_deprecated/a.html';
const early = (who: string) => LINES.replace('one', `one ${who}`);
const late = (who: string) => LINES.replace('eight', `eight ${who}`);
const above = (words: string, who: string) => words.replace('one', `${who}\none`);
const below8 = (words: string, who: string) => words.replace('eight\n', `eight\n${who}\n`);
/** Two pages made from one form are alike enough for git to take the second for the first, renamed. */
const sheet = (words: string) => ['<!doctype html>', '<meta charset="utf-8">', '<meta name="type" content="lore">', '<meta name="setting" content="made-up/harbour">', ...['Looks', 'Voice', 'Wants', 'Fears'].flatMap((part) => [`<h2>${part}</h2>`, `<p>${words}</p>`]), ''].join('\n');
const OLD = sheet('old'), FRESH = sheet('new');
/** The last line but two is far enough from the comment that git would join a change there. */
const json = (text: string, last = 'old') => JSON.stringify({ comments: [{ id: 'c1', text }], pad: [...Array.from({ length: 40 }, (_, i) => `pad ${i}`), last] }, null, 1);
const MARKS = '.neo/marks/lore/a.json', MARKS_HERE = '.neo/marks/lore/here.json', MARKS_THERE = '.neo/marks/lore/there.json';

const save = (l: Lib, rel: string, words: string) => {
  const version = l.tree.version(rel);
  return l.tree.put(rel, Buffer.from(words), { ...(version === null ? NEW : { ifMatch: version }), device: 'phone' });
};
const remove = (l: Lib, rel: string) => l.tree.remove(rel, l.tree.version(rel)!, 'phone');
const rename = (l: Lib, from: string, to: string) => l.tree.move(from, to, l.tree.version(from)!, 'phone');

interface Case {
  seed?: Record<string, string>;
  device(l: Lib): Promise<unknown>;
  /** What another clone pushes meanwhile; library paths but for OUT. */
  laptop: Record<string, string | null>;
  /** Every file of the folders looked at, once it is settled; a commit's short name is `x`. */
  left: Record<string, string>;
  says: RegExp;
}
const KEPT = /1 file renamed both here and on GitHub kept the name it has here/;
const MOVED = /1 page was moved out of the served folders on GitHub .* it is in Conflicts\/ as it was here/;

const CASES: Record<string, Case> = {
  'to another name each': { device: (l) => rename(l, 'lore/a.html', HERE), laptop: { 'lore/a.html': null, [THERE]: LINES }, left: { [HERE]: LINES }, says: KEPT },
  'to another name each, with changes apart': {
    device: async (l) => { await rename(l, 'lore/a.html', HERE); await save(l, HERE, early('phone')); },
    laptop: { 'lore/a.html': null, [THERE]: late('laptop') },
    left: { [HERE]: early('phone'), 'Conflicts/lore/there (from GitHub x).html': late('laptop') }, says: KEPT,
  },
  'to another name each, with lines added apart': {
    device: async (l) => { await rename(l, 'lore/a.html', HERE); await save(l, HERE, above(LINES, 'phone')); },
    laptop: { 'lore/a.html': null, [THERE]: below8(LINES, 'laptop') }, left: { [HERE]: below8(above(LINES, 'phone'), 'laptop') }, says: KEPT,
  },
  'there, and taken for a new one that the device made from the same form after deleting it': {
    seed: { 'lore/a.html': OLD },
    device: async (l) => { await remove(l, 'lore/a.html'); await save(l, HERE, FRESH); },
    laptop: { 'lore/a.html': null, [THERE]: OLD },
    left: { [HERE]: FRESH, 'Conflicts/lore/there (from GitHub x).html': OLD }, says: KEPT,
  },
  'there with a line added, and taken for a new one that the device made from the same form after deleting it': {
    seed: { 'lore/a.html': OLD },
    device: async (l) => { await remove(l, 'lore/a.html'); await save(l, HERE, FRESH); },
    laptop: { 'lore/a.html': null, [THERE]: `${OLD}laptop\n` },
    left: { [HERE]: FRESH, 'Conflicts/lore/there (from GitHub x).html': `${OLD}laptop\n` }, says: KEPT,
  },
  'here, and taken for a new one made there from the same form after deleting it': {
    seed: { 'lore/a.html': OLD },
    device: (l) => rename(l, 'lore/a.html', HERE), laptop: { 'lore/a.html': null, [THERE]: FRESH },
    left: { [HERE]: OLD, 'Conflicts/lore/there (from GitHub x).html': FRESH }, says: KEPT,
  },
  'here with a line added, and taken for a new one made there from the same form after deleting it': {
    seed: { 'lore/a.html': OLD },
    device: async (l) => { await rename(l, 'lore/a.html', HERE); await save(l, HERE, `${OLD}phone\n`); },
    laptop: { 'lore/a.html': null, [THERE]: FRESH },
    left: { [HERE]: `${OLD}phone\n`, 'Conflicts/lore/there (from GitHub x).html': FRESH }, says: KEPT,
  },
  'here, and taken for a new one made there from the same form, off the list, after deleting it': {
    seed: { 'lore/a.html': OLD },
    device: (l) => rename(l, 'lore/a.html', HERE), laptop: { 'lore/a.html': null, [OUT]: FRESH },
    left: { [OUT]: FRESH, 'Conflicts/lore/here (moved on GitHub x).html': OLD }, says: MOVED,
  },
  'to another name each, with the same line changed': {
    device: async (l) => { await rename(l, 'lore/a.html', HERE); await save(l, HERE, by('phone')); },
    laptop: { 'lore/a.html': null, [THERE]: by('laptop') },
    left: { [HERE]: by('phone'), 'Conflicts/lore/there (from GitHub x).html': by('laptop') }, says: /1 file clashed .*Conflicts\/ \(1\).*; 1 file renamed both here and on GitHub kept/,
  },
  'to another name each, one side changing it to what git cannot merge': {
    device: async (l) => { await rename(l, 'lore/a.html', HERE); await save(l, HERE, by('phone')); },
    laptop: { 'lore/a.html': null, [THERE]: `${LINES}\0` },
    left: { [HERE]: by('phone'), 'Conflicts/lore/there (from GitHub x).html': `${LINES}\0` }, says: KEPT,
  },
  'to another name each, where each side also made a page with the other\'s name': {
    device: async (l) => { await rename(l, 'lore/a.html', HERE); await save(l, THERE, 'new, phone'); },
    laptop: { 'lore/a.html': null, [THERE]: LINES, [HERE]: 'new, laptop' },
    left: { [HERE]: LINES, [THERE]: 'new, phone', 'Conflicts/lore/here (from GitHub x).html': 'new, laptop', 'Conflicts/lore/there (from GitHub x).html': LINES }, says: KEPT,
  },
  'to another name each, where the device made the same page at the other name': {
    device: async (l) => { await rename(l, 'lore/a.html', HERE); await save(l, THERE, LINES); },
    laptop: { 'lore/a.html': null, [THERE]: LINES }, left: { [HERE]: LINES, [THERE]: LINES }, says: KEPT,
  },
  'and moved out there': { device: (l) => rename(l, 'lore/a.html', HERE), laptop: { 'lore/a.html': null, [OUT]: LINES }, left: { [OUT]: LINES }, says: /^in sync with the remote$/ },
  'and moved out there, with changes apart': {
    device: async (l) => { await rename(l, 'lore/a.html', HERE); await save(l, HERE, early('phone')); },
    laptop: { 'lore/a.html': null, [OUT]: late(SECRET) },
    left: { [OUT]: late(SECRET), 'Conflicts/lore/here (moved on GitHub x).html': early('phone') }, says: MOVED,
  },
  'and moved out there, with the same line changed': {
    device: async (l) => { await rename(l, 'lore/a.html', HERE); await save(l, HERE, by('phone')); },
    laptop: { 'lore/a.html': null, [OUT]: by(SECRET) },
    left: { [OUT]: by(SECRET), 'Conflicts/lore/here (moved on GitHub x).html': by('phone') }, says: MOVED,
  },
  'with the same line changed there, where the new name is taken too': {
    device: async (l) => { await rename(l, 'lore/a.html', HERE); await save(l, HERE, by('phone')); },
    laptop: { 'lore/a.html': by('laptop'), [HERE]: 'new, laptop' },
    left: { [HERE]: by('phone'), 'Conflicts/lore/a (from GitHub x).html': by('laptop'), 'Conflicts/lore/here (from GitHub x).html': 'new, laptop' }, says: /2 files clashed .*Conflicts\/ \(2\)/,
  },
  'only there, with the same line changed here, where the new name is taken here': {
    device: async (l) => { await save(l, 'lore/a.html', by('phone')); await save(l, THERE, 'new, phone'); },
    laptop: { 'lore/a.html': null, [THERE]: by('laptop') },
    left: { 'lore/a.html': by('phone'), [THERE]: 'new, phone', 'Conflicts/lore/there (from GitHub x).html': by('laptop') }, says: /1 file clashed .*Conflicts\/ \(1\)/,
  },
  'to another name each, with its marks, both changed': {
    seed: { [MARKS]: json('old') },
    device: async (l) => { await rename(l, 'lore/a.html', HERE); await rename(l, MARKS, MARKS_HERE); await save(l, MARKS_HERE, json('phone')); },
    laptop: { 'lore/a.html': null, [THERE]: LINES, [MARKS]: null, [MARKS_THERE]: json('laptop', 'laptop') },
    left: { [HERE]: LINES, [MARKS_HERE]: json('phone'), 'Conflicts/.neo/marks/lore/there (from GitHub x).json': json('laptop', 'laptop') }, says: /2 files renamed both here and on GitHub kept the names they have here/,
  },
};

const LOOKED_AT = ['lore', '_deprecated', 'Conflicts', '_conflicts', '.neo/marks'];
const isFile = (p: string) => /[^/]\.\w+$/.test(p);
/** The files of the folders looked at, by library path but for those above the library. */
function standing(h: Clone, at: string, skip: string[]): Record<string, string> {
  const found = LOOKED_AT.flatMap((dir) => [...new Set([dir, `${at}${dir}`])].flatMap((from) => below(h, from).filter(isFile).map((p) => `${from}/${p}`)));
  return Object.fromEntries(found.filter((p) => !skip.includes(p)).map((p) => [(p.startsWith(at) ? p.slice(at.length) : p).replace(/GitHub [0-9a-f]{7}/, 'GitHub x'), text(h, p)]).sort());
}

for (const mode of ['a list', 'a library folder'] as const) {
  for (const [kind, { seed, device, laptop, left, says }] of Object.entries(CASES)) {
    test(`with ${mode}, a page renamed ${kind}: it has one place, no words are lost and the sync goes on`, async (t) => {
      const { h, at, open } = clone(t, mode, seed);
      const l = await open();
      const before = LOOKED_AT.flatMap((dir) => below(h, dir).filter(isFile).map((p) => `${dir}/${p}`));
      const { seq } = await l.tree.state();
      await device(l);
      pushFrom(h.other, Object.fromEntries(Object.entries(laptop).map(([p, words]) => [p === OUT ? p : `${at}${p}`, words])));
      const status = await l.sync.runOnce();
      assert.equal(status.state, 'ok', status.message);
      assert.match(status.message, says);
      const others = before.filter((p) => !p.startsWith(`${at}lore/a`) && !p.includes('marks/lore/a'));
      assert.deepEqual(standing(h, at, others), Object.fromEntries(Object.entries(left).sort()));
      assert.deepEqual([git(h.repo, 'status', '--porcelain'), head(h.remote, 'main')], ['', head(h.repo)]);

      const heard = new Set(l.tree.changes(seq, 500).changes.map((c) => c.path));
      const served = Object.keys(left).filter((p) => p !== OUT);
      for (const p of served) assert.equal((await l.tree.read([...heard].find((q) => q.replace(/GitHub [0-9a-f]{7}/, 'GitHub x') === p) ?? p)).bytes.toString(), left[p], p);
      assert.ok(!JSON.stringify([[...heard], l.sync.status()]).match(/_deprecated|SECRET/), 'nothing of a file that is not served');
      assert.ok(logged(l, 'sync.clash_settled').includes('lore/a.html') || kind.startsWith('only there'), 'the log names the page');

      pushFrom(h.other, { [`${at}lore/next.html`]: 'next' });
      assert.equal((await l.sync.runOnce()).state, 'ok');
      assert.equal((await l.tree.read('lore/next.html')).bytes.toString(), 'next', 'and the next pull arrives');
    });
  }
}

test('a page renamed on a device and moved out to where the server\'s clone has another file loses neither, and that file stays', async (t) => {
  const { h, open } = clone(t, 'a list');
  const l = await open();
  write(h.repo, OUT, 'by hand');
  seedAll(h.repo);
  await rename(l, 'lore/a.html', HERE);
  await save(l, HERE, by('phone'));
  pushFrom(h.other, { 'lore/a.html': null, [OUT]: by(SECRET) });
  const status = await l.sync.runOnce();
  assert.equal(status.state, 'ok', status.message);
  const left = standing(h, '', []);
  assert.deepEqual([left[OUT], left['_conflicts/_deprecated/a.html (from GitHub x).clash'], left['Conflicts/lore/here (moved on GitHub x).html'], left[HERE]], ['by hand', by(SECRET), by('phone'), undefined]);
});

test('an unserved file renamed here by hand and changed there, where its new name is taken there too, loses no words', async (t) => {
  const { h, open } = clone(t, 'a list', { '_meta/long.md': LINES });
  const l = await open();
  git(h.repo, 'mv', '_meta/long.md', '_meta/one.md');
  write(h.repo, '_meta/one.md', by('server'));
  seedAll(h.repo);
  pushFrom(h.other, { '_meta/long.md': by(SECRET), '_meta/one.md': 'new, laptop' });
  const status = await l.sync.runOnce();
  assert.equal(status.state, 'ok', status.message);
  assert.equal(text(h, '_meta/one.md'), by('server'));
  assert.deepEqual(below(h, '_conflicts/_meta').map((p) => text(h, `_conflicts/_meta/${p}`)).sort(), [by(SECRET), 'new, laptop'].sort());
});
