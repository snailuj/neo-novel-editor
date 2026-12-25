// Rule Import-Writes-Only-Over-What-It-Judged: an import decides what to do with a page from
// the text it reads while sorting, and writes over that text and no other. Words a device
// saves at any moment after that, while the import waits on git, on its clock or between two
// writes, stay on the page, now and when the import is run again.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { ownerOf } from '../../src/hoard/review/owner.ts';
import { PageImport } from '../../src/hoard/wiki/page-import.ts';
import { diskWriter, StaleWrite, type LibraryWriter } from '../../src/hoard/writer.ts';
import { tempDir } from './server/history/git-support.ts';

type T = { after(fn: () => void): void };
const TYPED = '<p data-block="d1">Typed on the tablet.</p>';

/** An import that calls `step` at each moment something else could run, and can be told what to do there. */
function setup(t: T) {
  const library = tempDir(t, 'hoard-lib-');
  const vault = path.join(tempDir(t, 'hoard-disk-'), 'vault');
  mkdirSync(path.join(vault, '.obsidian'), { recursive: true });
  const moment = { step: () => {} };
  let n = 0;
  const writer: LibraryWriter = {
    ...diskWriter,
    async write(file, bytes, base) { moment.step(); await diskWriter.write(file, bytes, base); moment.step(); },
  };
  const wiki = new PageImport({
    library: () => library, tree: 'wiki', writer, log: () => {},
    now: () => { moment.step(); return new Date('2026-11-01T09:00:00.000Z'); },
    head: async () => { moment.step(); return null; },
    commit: async () => { moment.step(); },
    newId: (prefix) => `${prefix}-t${(n++).toString().padStart(4, '0')}`,
  });
  const source = (name: string, text: string) => { const f = path.join(vault, name); writeFileSync(f, `---\ntype: lore\n---\n${text}\n`); return f; };
  const page = (name: string) => path.join(library, 'wiki', name);
  return { library, wiki, moment, source, page, run: (files: string[]) => wiki.apply(wiki.sort(files)) };
}
type S = ReturnType<typeof setup>;

const CASES: Record<string, { page: string; ready(s: S): Promise<string[]> }> = {
  'a new page': { page: 'Owl.html', ready: async (s) => [s.source('Ash.md', 'A tree.'), s.source('Owl.md', 'Grey.')] },
  'an update': { page: 'Owl.html', ready: async (s) => {
    const files = [s.source('Ash.md', 'A tree.'), s.source('Owl.md', 'Grey.')];
    await s.run(files);
    s.source('Ash.md', 'An old tree.');
    s.source('Owl.md', 'Grey and white.');
    return files;
  } },
  'a page beside one the writer changed': { page: 'Owl (source changed 2026-11-01).html', ready: async (s) => {
    const files = [s.source('Owl.md', 'Grey.')];
    await s.run(files);
    writeFileSync(s.page('Owl.html'), '<p>The writer\'s owl.</p>');
    s.source('Owl.md', 'Grey and white.');
    return files;
  } },
};

for (const [name, c] of Object.entries(CASES)) {
  test(`Import-Writes-Only-Over-What-It-Judged: ${name} a device saves mid-import keeps the device's words`, async (t) => {
    const count = setup(t);
    const files = await c.ready(count);
    let moments = 0;
    count.moment.step = () => { moments++; };
    await count.run(files);
    assert.match(readFileSync(count.page(c.page), 'utf8'), /Grey/, 'the baseline: the import writes the page');
    assert.ok(moments > 8, `the baseline: the import can be met at many moments (${moments})`);
    const wrong: string[] = [];
    for (let at = 0; at < moments; at++) {
      const s = setup(t);
      const picks = await c.ready(s);
      let seen = 0;
      s.moment.step = () => { if (seen++ === at) { mkdirSync(path.dirname(s.page(c.page)), { recursive: true }); writeFileSync(s.page(c.page), TYPED); } };
      const stale = await s.run(picks).then(() => false, (err: unknown) => { if (!(err instanceof StaleWrite)) throw err; return true; });
      assert.ok(seen > at, 'the baseline: the device saved during the import');
      const kept = () => readFileSync(s.page(c.page), 'utf8') === TYPED;
      if (!kept()) wrong.push(`moment ${at}: the words are gone`);
      s.moment.step = () => {};
      await s.run(picks);
      if (!kept()) wrong.push(`moment ${at}: the words are gone after a second run (stale ${stale})`);
    }
    assert.deepEqual(wrong, []);
  });
}

test('Import-Writes-Only-Over-What-It-Judged: a page a device made while the import waited on git is not marked as the librarian\'s', async (t) => {
  const s = setup(t);
  const files = [s.source('Owl.md', 'Grey.')];
  let seen = 0;
  const sorted = s.wiki.sort(files);
  // the clock is read once to sort and once more after git answers
  s.moment.step = () => { if (++seen === 3) { mkdirSync(path.dirname(s.page('Owl.html')), { recursive: true }); writeFileSync(s.page('Owl.html'), TYPED); } };
  await s.wiki.apply(sorted).catch((err: unknown) => { assert.ok(err instanceof StaleWrite); });
  assert.ok(seen >= 3, 'the baseline: the device saved during the import');
  assert.equal(readFileSync(s.page('Owl.html'), 'utf8'), TYPED);
  assert.equal(await ownerOf(s.library, 'wiki/Owl.html'), 'author');
});
