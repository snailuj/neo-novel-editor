// Rule: when the server merges a page another device changed, each line in it is still credited to who wrote it.
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { openOps } from '../../../server/ops.ts';
import { git, openWithHistory } from './history-support.ts';
import { tempHoard } from './hoard.ts';

const PAGE = 'lore/Harbour.html';
const page = (...lines: string[]) => lines.map((l) => `<p>${l}</p>\n`).join('');
const BASE = page('The quay is old.', 'The gate was shut.', 'The bell rings.', 'The tide is out.');

for (const committed of [false, true]) {
  test(`a librarian edit made offline is the librarian's in a merged page, the other device's words ${committed ? 'committed before' : 'not committed yet'}`, async (t) => {
    const h = tempHoard(t);
    const file = path.join(h.repo, 'library', PAGE);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, BASE);
    git(h.repo, 'add', '-A'); git(h.repo, 'commit', '-q', '-m', 'seed');
    const lib = await openWithHistory(t, h, {});
    const ops = await openOps(lib, { log: () => {}, state: h.state });
    t.after(() => ops.close());
    const run = async (channel: string, payload: unknown) => (await ops.run(channel, payload, 'tablet') as { result: any }).result;
    const base = lib.tree.version(PAGE)!;
    await lib.tree.put(PAGE, Buffer.from(BASE.replace('The tide is out.', 'The tide is in.')), { ifMatch: base, device: 'laptop' });
    if (committed) await run('git.checkpoint', { reason: 'book-close' });
    // offline: the writer types a line, the librarian rewrites it and another, the writer types elsewhere
    const typed = BASE.replace('</p>\n<p>The gate', '</p>\n<p>My own thought.</p>\n<p>The gate');
    const edited = typed.replace('My own thought.', 'A better thought.');
    await run('git.credit', { page: PAGE, before: typed, after: edited });
    const sent = edited.replace('The quay is old.', 'The quay is very old.');
    const out = await lib.history.saving(PAGE, { device: 'tablet', base }, () => lib.tree.put(PAGE, Buffer.from(sent), { ifMatch: base, device: 'tablet', saveId: 'save-1' }));
    assert.equal(out.merged, true, 'the baseline: the server merged it');
    await run('git.checkpoint', { reason: 'book-close' });
    const who = Object.fromEntries((await run('git.blame', { page: PAGE })).map((l: { html: string; who: string }) => [l.html.replace(/<[^>]*>/g, ''), l.who]));
    assert.deepEqual(who, { 'The quay is very old.': 'author', 'A better thought.': 'librarian', 'The gate was shut.': 'author', 'The bell rings.': 'author', 'The tide is in.': 'author' });
    assert.match(git(h.repo, 'log', '-p', '--', `library/${PAGE}`), /\+<p>My own thought/, 'the words it replaced are in the history');
    assert.deepEqual(readdirSync(path.join(h.state, 'librarian-claims')), []);
    assert.equal(git(h.repo, 'show', `HEAD:library/${PAGE}`), readFileSync(file, 'utf8'));
  });
}
