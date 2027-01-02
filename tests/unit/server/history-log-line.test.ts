// Rules: in a clone that keeps hoard's operation log, every librarian commit carries one line
// of it, in the form hoard's check takes, and no other commit carries any; a line whose commit
// was not made is gone from the work tree and the index, at once or at the next start; and a
// clone with no such log gets none.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { asOp } from '../../../server/device.ts';
import { GateRefused } from '../../../server/history/gate.ts';
import { treeWriter } from '../../../server/writer.ts';
import { commits, git, NEW, openWithHistory } from './history-support.ts';
import { tempHoard, type Hoard } from './hoard.ts';

// librarian/logbook.py LINE, with the paths hoard's `log add` puts between the two.
const LINE = /^- \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z · (\S+) · (.*) · (\S.*)\n$/;
const FRAGMENTS = '_meta/log.d';

function vault(t: Parameters<typeof tempHoard>[0], { log = true } = {}): Hoard {
  const h = tempHoard(t);
  writeFileSync(path.join(h.repo, 'README.md'), 'a hoard');
  if (log) {
    mkdirSync(path.join(h.repo, '_meta'));
    writeFileSync(path.join(h.repo, '_meta', 'LOG.md'), '# Log\n');
  }
  git(h.repo, 'add', '-A');
  git(h.repo, 'commit', '-q', '-m', 'seed');
  return h;
}

const onDisk = (h: Hoard) => { const dir = path.join(h.repo, FRAGMENTS); return existsSync(dir) ? readdirSync(dir) : []; };

async function opened(t: Parameters<typeof tempHoard>[0], h: Hoard) {
  const lib = await openWithHistory(t, h);
  const writer = treeWriter(path.join(h.repo, 'library'), lib.tree);
  const edit = (channel: string, files: Record<string, string>) => asOp('tablet', undefined, () => lib.history.around(Object.keys(files), async () => {
    for (const [rel, text] of Object.entries(files)) await writer.write(path.join(h.repo, 'library', ...rel.split('/')), text);
  }), channel);
  return { lib, edit };
}

test('each librarian commit holds one line of the log, naming what was done, the pages and the device', async (t) => {
  const h = vault(t);
  const { edit } = await opened(t, h);
  await edit('pages.edit', { 'wiki/Page.html': '<p data-block="a">one</p>' });
  await edit('ripple.decide', { 'wiki/Page.html': '<p data-block="a">two</p>', '.neo/ripple/rulings.jsonl': '{}\n' });
  const made = commits(h.repo).slice(0, 2).reverse();
  assert.deepEqual(made.map((c) => c.checkpoint), ['librarian-after', 'librarian-after'], 'the baseline: two librarian commits');
  const words = made.map((c) => {
    const [fragment, ...more] = c.files.filter((f) => f.startsWith(`${FRAGMENTS}/`));
    assert.ok(fragment?.endsWith('.md') && !more.length, c.files.join());
    const [, operation, paths, text] = LINE.exec(git(h.repo, 'show', `${c.sha}:${fragment}`)) ?? assert.fail('not a log line');
    assert.match(text!, /tablet/);
    return [operation, paths];
  });
  assert.deepEqual(words, [['edit', 'library/wiki/Page.html'], ['ripple', 'library/wiki/Page.html']]);
  assert.equal(git(h.repo, 'status', '--porcelain').trim(), '');
});

test('the author\'s commits carry no line', async (t) => {
  const h = vault(t);
  const { lib } = await opened(t, h);
  await lib.tree.put('wiki/Page.html', Buffer.from('<p>typed</p>'), { ...NEW, device: 'laptop' });
  await lib.tree.exclusive(() => lib.history.commit('book-close'));
  assert.deepEqual(commits(h.repo)[0].files, ['library/wiki/Page.html']);
  assert.deepEqual(onDisk(h), []);
});

test('a clone with no log gets none', async (t) => {
  const h = vault(t, { log: false });
  const { edit } = await opened(t, h);
  await edit('pages.edit', { 'wiki/Page.html': '<p data-block="a">one</p>' });
  assert.deepEqual(commits(h.repo)[0].files, ['library/wiki/Page.html']);
  assert.equal(existsSync(path.join(h.repo, '_meta')), false);
});

test('a librarian commit that is refused, or that git fails, leaves no line behind', async (t) => {
  const h = vault(t);
  const { lib, edit } = await opened(t, h);
  await assert.rejects(edit('pages.edit', { 'wiki/Page.html': '<p data-block="not citable">one</p>' }), GateRefused);
  assert.deepEqual(onDisk(h), []);
  const real = lib.history.git.run;
  let reached = 0;
  lib.history.git.run = (cwd, args, options) => {
    if (!args.includes('commit')) return real.call(lib.history.git, cwd, args, options);
    reached += onDisk(h).length;
    return Promise.reject(new Error('the disk is full'));
  };
  await assert.rejects(edit('pages.edit', { 'wiki/Other.html': '<p data-block="a">one</p>' }), /the disk is full/);
  lib.history.git.run = real;
  assert.equal(reached, 1, 'the line was written before the commit failed');
  assert.deepEqual(onDisk(h), []);
  assert.doesNotMatch(git(h.repo, 'status', '--porcelain'), /_meta/);
});

test('a line a crash left uncommitted is removed at the next start; a committed one and a person\'s own stay', async (t) => {
  const h = vault(t);
  const { lib, edit } = await opened(t, h);
  await edit('pages.edit', { 'wiki/Page.html': '<p data-block="a">one</p>' });
  await lib.close();
  const [kept] = onDisk(h);
  assert.ok(kept, 'the baseline: a committed line');
  const left = ['2026-01-02T030405Z-neo-edit-0a1b2c.md', '2026-01-02T030406Z-neo-ripple-0a1b2d.md'];
  const theirs = '2026-01-02T030405Z-neo-notes.md';
  for (const name of [...left, theirs]) writeFileSync(path.join(h.repo, FRAGMENTS, name), '- line\n');
  git(h.repo, 'add', `${FRAGMENTS}/${left[0]}`);
  await openWithHistory(t, h);
  assert.deepEqual(onDisk(h).sort(), [theirs, kept].sort());
  assert.equal(git(h.repo, 'status', '--porcelain').trim(), `?? ${FRAGMENTS}/${theirs}`);
  assert.match(readFileSync(path.join(h.repo, FRAGMENTS, kept), 'utf8'), LINE);
});
