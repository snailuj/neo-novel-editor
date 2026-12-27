// Rules: a librarian edit on the server lands between two commits, the pending writing as the
// author's and the edit's paths alone as the librarian's, each naming the device that asked;
// blame reads those commits as the librarian's lines for a library below the clone's top; and
// head is the last commit the server knows; while an edit runs, its paths are in no other
// commit; and what a device, or a program on the server's own machine, writes on an edit's page
// before the edit's commit is never committed as the librarian's.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { listFolders } from '../../../server/folders.ts';
import { asDevice, treeWriter } from '../../../server/writer.ts';
import { RECORD } from '../../../src/librarian/blame-text.ts';
import { commits, git, LIBRARIAN, NEW, openWithHistory } from './history-support.ts';
import { tempHoard } from './hoard.ts';

async function seeded(t: Parameters<typeof tempHoard>[0]) {
  const h = tempHoard(t);
  writeFileSync(path.join(h.repo, 'README.md'), 'a hoard');
  git(h.repo, 'add', '-A');
  git(h.repo, 'commit', '-q', '-m', 'seed');
  const lib = await openWithHistory(t, h);
  const writer = treeWriter(path.join(h.repo, 'library'), lib.tree);
  return { h, lib, writer, at: (rel: string) => path.join(h.repo, 'library', ...rel.split('/')) };
}

test('a librarian edit commits the pending writing as the author, then only its own paths as the librarian', async (t) => {
  const { h, lib, writer, at } = await seeded(t);
  await lib.tree.put('book-1/chapters/c1.html', Buffer.from('<p>pending words</p>'), { ...NEW, device: 'laptop' });
  const paired = await asDevice('tablet', () => lib.history.around(['wiki/Page.html'], async () => {
    await writer.write(at('wiki/Page.html'), '<p data-block="a">the edit</p>');
    return 'done';
  }));
  assert.equal(paired.result, 'done');
  const [edit, before] = commits(h.repo);
  assert.equal(before.sha, paired.before);
  assert.equal(edit.sha, paired.after);
  assert.deepEqual(before.files, ['library/book-1/chapters/c1.html']);
  assert.deepEqual(before.devices, ['laptop']);
  assert.equal(before.checkpoint, 'librarian-before');
  assert.deepEqual(edit.files, ['library/wiki/Page.html']);
  assert.deepEqual(edit.devices, ['tablet']);
  assert.equal(edit.checkpoint, 'librarian-after');
  assert.equal(git(h.repo, 'log', '-1', '--format=%an <%ae>', edit.sha).trim(), 'Shelf Hand <shelf@example.invalid>');
  assert.match(edit.subject, /^librarian: /);
  assert.doesNotMatch(before.subject, /^librarian:/);
  assert.equal(git(h.repo, 'log', '-1', '--format=%an', before.sha).trim(), 'Test');
  assert.equal(await lib.history.head(), edit.sha);
  assert.equal(git(h.repo, 'status', '--porcelain', '--', 'library/').trim(), '');
});

for (const [mode, prefix] of [['one library folder', 'library/'], ['a list of names', '']] as const) {
  test(`on ${mode}, a librarian edit of a tracked page the clone's .gitignore names is committed as the librarian's, alone, and what is ignored and untracked is left on disk`, async (t) => {
    const h = tempHoard(t, prefix.slice(0, -1));
    const at = (rel: string) => path.join(h.repo, prefix, ...rel.split('/'));
    const put = (rel: string, text: string) => { mkdirSync(path.dirname(at(rel)), { recursive: true }); writeFileSync(at(rel), text); };
    put('lore/Tide.html', '<p data-block="a">slow</p>');
    put('lore/Old.html', '<p data-block="a">old</p>');
    git(h.repo, 'add', '-A');
    writeFileSync(path.join(h.repo, '.gitignore'), 'lore/\n.neo/\n');
    git(h.repo, 'add', '.gitignore');
    git(h.repo, 'commit', '-q', '-m', 'seed');
    const lib = await openWithHistory(t, h, prefix ? {} : { folders: listFolders(['lore', 'inbox']) });
    const writer = treeWriter(path.join(h.repo, prefix), lib.tree);
    await lib.tree.put('inbox/dev.html', Buffer.from('<p>pending</p>'), { ...NEW, device: 'laptop' });

    // a page changed, one deleted, one new beside them, and a sidecar
    const paths = ['lore/Tide.html', 'lore/Old.html', 'lore/New.html', '.neo/pages/lore/Tide.html.json', 'inbox/Made.html'];
    const paired = await lib.history.around(paths, async () => {
      await writer.write(at('lore/Tide.html'), '<p data-block="a">fast</p>', '<p data-block="a">slow</p>');
      await writer.remove(at('lore/Old.html'), '<p data-block="a">old</p>');
      for (const p of paths.slice(2)) await writer.write(at(p), p.endsWith('.json') ? '{}' : '<p>new</p>');
    });
    const [edit, before] = commits(h.repo);
    assert.deepEqual([edit.sha, before.sha], [paired.after, paired.before]);
    assert.deepEqual([before.files, edit.files], [[`${prefix}inbox/dev.html`], [`${prefix}inbox/Made.html`, `${prefix}lore/Old.html`, `${prefix}lore/Tide.html`]]);
    assert.equal(git(h.repo, 'log', '-2', '--format=%an').trim(), `${LIBRARIAN.name}\nTest`);
    assert.equal(git(h.repo, 'status', '--porcelain').trim(), '');
    assert.equal(git(h.repo, 'status', '--porcelain', '--ignored').includes(`${prefix}lore/New.html`), true, 'saved, and still ignored');
    // an edit of ignored files alone has nothing git may take, and that is no failure
    const none = await lib.history.around(['lore/New.html'], () => writer.write(at('lore/New.html'), '<p>newer</p>', '<p>new</p>'));
    assert.equal(none.after, null);
    assert.equal(commits(h.repo).length, 3);
  });
}

test('an edit that wrote nothing makes no second commit', async (t) => {
  const { h, lib } = await seeded(t);
  const count = commits(h.repo).length;
  const paired = await lib.history.around(['wiki/Page.html'], async () => 'nothing', 'librarian', () => false);
  assert.equal(paired.after, null);
  assert.equal(commits(h.repo).length, count);
});

test('an author pair commits both sides as the author', async (t) => {
  const { h, lib, writer, at } = await seeded(t);
  await writer.write(at('wiki/A.html'), '<p>a</p>');
  await lib.history.around(['wiki/B.html'], async () => { await writer.write(at('wiki/B.html'), '<p>b</p>'); }, 'author');
  const [rename, before] = commits(h.repo);
  assert.deepEqual([before.checkpoint, rename.checkpoint], ['page-before', 'page-rename']);
  assert.equal(git(h.repo, 'log', '-1', '--format=%an', rename.sha).trim(), 'Test');
});

test('blame of a page below the clone\'s top names the librarian\'s line and the author\'s', async (t) => {
  const { lib, writer, at } = await seeded(t);
  await writer.write(at('wiki/Page.html'), '<p>author line</p>\n');
  await lib.history.around(['wiki/Page.html'], async () => {
    await writer.write(at('wiki/Page.html'), '<p>author line</p>\n<p>librarian line</p>\n');
  });
  const lines = await lib.history.blame({ page: 'wiki/Page.html' });
  assert.deepEqual(lines.map((l) => l.who), ['author', 'librarian']);
});

// The record of a Markdown conversion is at the clone's top and names its files from there,
// as blame does, wherever in the clone the library is. The librarian commits the conversion.
async function convertedPage(t: Parameters<typeof tempHoard>[0], record: string) {
  const h = tempHoard(t);
  const put = (rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(h.repo, rel)), { recursive: true });
    writeFileSync(path.join(h.repo, rel), text);
  };
  put('library/lore/Tide.md', 'Hers.\n\nThe librarian\'s.\n');
  git(h.repo, 'add', '-A');
  git(h.repo, 'commit', '-q', '-m', 'Markdown');
  rmSync(path.join(h.repo, 'library/lore/Tide.md'));
  put('library/lore/Tide.html', '<!doctype html>\n<title>Tide</title>\n<body>\n<p>Hers.</p>\n<p>The librarian\'s.</p>\n</body>\n');
  put(record, `${JSON.stringify({ path: 'library/lore/Tide.html', from: 'library/lore/Tide.md', owners: [[4, 4, 'Ada'], [5, 5, 'librarian']] })}\n`);
  git(h.repo, 'add', '-A');
  git(h.repo, '-c', `user.name=${LIBRARIAN.name}`, '-c', `user.email=${LIBRARIAN.email}`, 'commit', '-q', '-m', 'HTML');
  const lib = await openWithHistory(t, h);
  const lines = await lib.history.blame({ page: 'lore/Tide.html' });
  return lines.filter((l) => l.html.startsWith('<p>')).map((l) => [l.html, l.who]);
}

test('blame of a converted note below the clone\'s top gives each line to whoever the record names', async (t) => {
  assert.deepEqual(await convertedPage(t, RECORD), [['<p>Hers.</p>', 'author'], ['<p>The librarian\'s.</p>', 'librarian']]);
});

test('a conversion record inside the library folder is not the clone\'s: blame answers without it, by commit', async (t) => {
  assert.deepEqual(await convertedPage(t, `library/${RECORD}`), [['<p>Hers.</p>', 'librarian'], ['<p>The librarian\'s.</p>', 'librarian']]);
});

test('a device write that lands on the edited page before the edit commits is left for the author', async (t) => {
  const { h, lib, writer, at } = await seeded(t);
  await writer.write(at('wiki/Page.html'), '<p>one</p>\n');
  const paired = await lib.history.around(['wiki/Page.html'], async () => {
    await writer.write(at('wiki/Page.html'), '<p>one</p>\n<p>librarian</p>\n');
    // A device's save of the same page lands while the edit is still running.
    await lib.tree.put('wiki/Page.html', Buffer.from('<p>one</p>\n<p>librarian</p>\n<p>device</p>\n'), { ifMatch: lib.tree.version('wiki/Page.html')!, device: 'laptop' });
  });
  assert.equal(paired.after, null, 'no librarian commit took the device\'s words');
  assert.ok(commits(h.repo).every((c) => c.checkpoint !== 'librarian-after'));
  await lib.time.advance(61_000);
  await lib.history.drained();
  const [last] = commits(h.repo);
  assert.deepEqual([last.checkpoint, last.files, last.devices], ['idle', ['library/wiki/Page.html'], ['laptop', 'server']], 'the author\'s commit takes the page, both writers named');
});

test('a change made to the edited page outside the server before the edit commits is left for the author, and clients hear of it', async (t) => {
  for (const outside of [true, false]) {
    const { h, lib, writer, at } = await seeded(t);
    const page = at('wiki/Page.html');
    await writer.write(page, '<p>one</p>\n');
    const typed = '<p>one</p>\n<p>librarian</p>\n<p>typed outside</p>\n';
    const paired = await lib.history.around(['wiki/Page.html'], async () => {
      await writer.write(page, '<p>one</p>\n<p>librarian</p>\n');
      if (outside) writeFileSync(page, typed);
    });
    const made = commits(h.repo).filter((c) => c.checkpoint === 'librarian-after');
    if (!outside) { assert.deepEqual([made.length, made[0]?.sha], [1, paired.after], 'the twin: an edit nobody touched is committed'); continue; }
    assert.deepEqual([paired.after, made], [null, []], 'no librarian commit took the words typed outside');
    assert.equal(lib.tree.version('wiki/Page.html'), git(h.repo, 'hash-object', '--no-filters', page).trim(), 'the change is raised');
    await lib.time.advance(61_000);
    await lib.history.drained();
    const [last] = commits(h.repo);
    assert.deepEqual([last.checkpoint, git(h.repo, 'show', 'HEAD:library/wiki/Page.html')], ['idle', typed], 'the author\'s commit takes the page');
  }
});

test('a page made again by hand where an edit removed one is committed as the author\'s, never the librarian\'s', async (t) => {
  for (const outside of [true, false]) {
    const { h, lib, writer, at } = await seeded(t);
    const page = at('wiki/Page.html');
    await writer.write(page, '<p>one</p>\n');
    const paired = await lib.history.around(['wiki/Page.html'], async () => {
      await writer.remove(page);
      assert.equal(existsSync(page), false, 'the edit removed the page');
      if (outside) { mkdirSync(path.dirname(page), { recursive: true }); writeFileSync(page, '<p>made by hand</p>\n'); }
    });
    await lib.time.advance(61_000);
    await lib.history.drained();
    const [last] = commits(h.repo);
    const email = git(h.repo, 'show', '-s', '--format=%ae', 'HEAD').trim();
    assert.deepEqual(last.files, ['library/wiki/Page.html']);
    if (!outside) { assert.deepEqual([last.sha, last.checkpoint, email], [paired.after, 'librarian-after', LIBRARIAN.email], 'the twin: a removal nobody touched is the librarian\'s'); continue; }
    assert.equal(paired.after, null);
    assert.equal(last.checkpoint, 'idle');
    assert.notEqual(email, LIBRARIAN.email);
    assert.equal(git(h.repo, 'show', 'HEAD:library/wiki/Page.html'), '<p>made by hand</p>\n');
  }
});

test('a commit made while an edit runs leaves the edit\'s page out', async (t) => {
  const { h, lib, writer, at } = await seeded(t);
  await lib.history.around(['wiki/Page.html'], async () => {
    await writer.write(at('wiki/Page.html'), '<p>librarian</p>');
    await lib.tree.put('wiki/Other.html', Buffer.from('<p>other</p>'), { ...NEW, device: 'laptop' });
    await lib.tree.exclusive(() => lib.history.commit('book-close'));
  });
  const [edit, close] = commits(h.repo);
  assert.deepEqual([close.checkpoint, close.files], ['book-close', ['library/wiki/Other.html']]);
  assert.deepEqual([edit.checkpoint, edit.files], ['librarian-after', ['library/wiki/Page.html']]);
});

test('the server does not open when the author and the librarian are one identity, wherever the author comes from', async (t) => {
  const h = tempHoard(t);
  const same = { name: 'Someone', email: LIBRARIAN.email.toUpperCase() };
  await assert.rejects(openWithHistory(t, h, { author: same }), /librarian/);
  git(h.repo, 'config', 'user.email', LIBRARIAN.email);
  await assert.rejects(openWithHistory(t, h), /librarian/);
});
