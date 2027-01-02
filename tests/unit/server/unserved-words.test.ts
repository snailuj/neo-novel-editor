// Rule No-Words-Of-Unserved-Pages: what the server keeps or makes from a page (its marks, its
// details, Ripple's jobs and cards, an answer kept for a retry, a job's result) is told only
// while the page itself is served. Each check has its twin on a served page.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { listFolders } from '../../../server/folders.ts';
import { createServer } from '../../../server/http.ts';
import { openLibrary, type OpenLibrary } from '../../../server/library.ts';
import { PageStore } from '../../../src/hoard/pages/store.ts';
import { openOps, type OpsOptions } from '../../../server/ops.ts';
import { fakeClock } from './clock.ts';
import { commits, git, LIBRARIAN } from './history-support.ts';
import { captureLog, type Hoard } from './hoard.ts';
import { opDone } from './ops-support.ts';
import { clientFor } from './support.ts';
import { vault, write } from './vault.ts';

type T = Parameters<typeof vault>[0];
const note = (words: string) => `<meta name="type" content="lore">\n<p data-block="t1">${words}</p>`;
const marksOf = (page: string) => `.neo/marks/${page}.json`;
const detailsOf = (page: string) => `.neo/pages/${page}.json`;
const [WHARF, TIDE] = ['wiki/Wharf.html', 'lore/Tide.html'];

/** A clone holding `files`, committed. */
function cloneOf(t: T, files: Record<string, string>): Hoard {
  const h = vault(t);
  for (const [rel, text] of Object.entries(files)) write(h.repo, rel, text);
  git(h.repo, 'add', '-A');
  git(h.repo, 'commit', '-q', '-m', 'seed');
  return h;
}

/** The server on `h`, serving `list` until `stop`, which a restart with another list calls first. */
async function serving(t: T, h: Hoard, list: string[], options: Partial<OpsOptions> = {}, opened: (library: OpenLibrary) => void = () => {}) {
  const { log } = captureLog();
  const library = await openLibrary({ repo: h.repo, library: '', folders: listFolders(list), state: h.state, log, author: null, librarian: LIBRARIAN, idleSeconds: 60, syncSeconds: 0, uv: { command: 'uv' }, clock: fakeClock().clock });
  opened(library);
  const ops = await openOps(library, { log, state: h.state, ...options });
  const server = createServer(library.tree, { log, ops, gate: library.history.gate, history: library.history, signIn: 'open-for-tests' });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  let stopped: Promise<void> | undefined;
  const stop = () => (stopped ??= (async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await ops.settled();
    await ops.close();
    await library.close();
  })());
  t.after(stop);
  const client = clientFor(server, 'tablet');
  return { library, client, stop, op: (channel: string, payload: unknown) => opDone(client, channel, payload) };
}

const text = (h: Hoard, rel: string) => readFileSync(path.join(h.repo, rel), 'utf8');
const live = async (s: Awaited<ReturnType<typeof serving>>) => (await s.client.changes(0)).json.changes.filter((c: { version: string | null }) => c.version !== null).map((c: { path: string }) => c.path) as string[];

test('a page\'s marks and details are read, written, moved and told of only where the page is served', async (t) => {
  const h = cloneOf(t, Object.fromEntries([WHARF, TIDE].flatMap((p) => [[p, note('Words.')], [marksOf(p), '{"a":1}'], [detailsOf(p), '{"b":1}']])));
  const s = await serving(t, h, ['lore']);
  const files = await live(s);
  for (const kept of [marksOf, detailsOf]) {
    const [no, yes] = [kept(WHARF), kept(TIDE)];
    assert.deepEqual([files.includes(no), files.includes(yes)], [false, true]);
    const { version } = (await s.client.put(yes, '{"c":1}', { 'If-Match': (await s.client.get(yes)).headers.etag as string })).json;
    for (const p of [no, no.replace('.neo/', '.neo/../.neo/'), no.replace(/marks|pages/, (kind) => kind.toUpperCase()), `${no}.bak`, kept('wiki/New.html')]) {
      for (const [how, reply] of Object.entries({
        get: await s.client.get(p), put: await s.client.put(p, 'x', { 'If-None-Match': '*' }), del: await s.client.del(p, version), from: await s.client.move(p, kept('lore/B.html'), version), to: await s.client.move(yes, p, version),
      })) assert.match(String(reply.status), /^40[03]$/, `${how} ${p}`);
    }
    assert.equal(text(h, no).length, 7);
    assert.equal((await s.client.move(yes, kept('lore/New.html'), version)).status, 200, 'the twin: details may come before their page');
  }
  for (const p of ['.neo/pages/renames.json', '.neo/companion.json', '.neo/ripple/brief.md']) assert.equal((await s.client.put(p, '{}', { 'If-None-Match': '*' })).status, 200, `${p} is of no one page`);
});

test('the marks and details of a page the list leaves out are still committed', async (t) => {
  const h = cloneOf(t, { [WHARF]: note('Words.'), [marksOf(WHARF)]: '{"a":1}' });
  const s = await serving(t, h, ['lore']);
  write(h.repo, marksOf(WHARF), '{"a":2}');
  await s.op('git.checkpoint', { reason: 'book-close' });
  assert.deepEqual(commits(h.repo)[0]!.files, [marksOf(WHARF)]);
});

test('the marks of a page whose place a link takes are gone from the devices with the page, and come back with it', async (t) => {
  const h = cloneOf(t, { [TIDE]: note('Words.'), [marksOf(TIDE)]: '{"a":1}' });
  const { library: { tree }, ...s } = await serving(t, h, ['lore']);
  const both = async () => { await tree.rescan([TIDE]); const files = await live({ library: { tree }, ...s } as never); return [TIDE, marksOf(TIDE)].map((p) => files.includes(p)); };
  assert.deepEqual(await both(), [true, true]);
  rmSync(path.join(h.repo, TIDE));
  symlinkSync('../secret.txt', path.join(h.repo, TIDE));
  assert.deepEqual(await both(), [false, false]);
  rmSync(path.join(h.repo, TIDE));
  write(h.repo, TIDE, note('Words.'));
  assert.deepEqual(await both(), [true, true]);
  assert.ok(existsSync(path.join(h.repo, marksOf(TIDE))));
});

test('a search of a folder that is not served gives neither its property values nor its property names', async (t) => {
  const propertied = (key: string, value: string) => `<meta name="${key}" content="${value}">\n<p>Piles.</p>`;
  const h = cloneOf(t, { [WHARF]: propertied('mooring', 'Zebrawood'), [TIDE]: propertied('draft_status', 'revising') });
  const asked = async (s: Awaited<ReturnType<typeof serving>>, words: string) => {
    const { status, json } = await s.op('search.query', { text: words, scope: 'all', open: null, limit: 50, cap: 100 });
    assert.equal(status, 200, JSON.stringify(json));
    return [json.result.groups.flatMap((g: { hits: { page: string }[] }) => g.hits.map((hit) => hit.page)), json.result.unknown];
  };
  const questions = ['zebrawood', 'mooring:zebrawood', '[mooring]', 'status:revising'];
  const answered = async (s: Awaited<ReturnType<typeof serving>>) => Promise.all(questions.map((words) => asked(s, words)));
  const s = await serving(t, h, ['lore']);
  assert.deepEqual(await answered(s), [[[], []], [[], ['mooring']], [[], ['mooring']], [[TIDE], []]]);
  await s.stop();
  assert.deepEqual(await answered(await serving(t, h, ['lore', 'wiki'])), [[[WHARF], []], [[WHARF], []], [[WHARF], []], [[TIDE], []]]);
});

const at = '2026-12-01T10:00:00Z';
const jobOf = (n: number, page: string, state = 'judged') => ({
  version: 1, type: 'job', id: `j-00000000000${n.toString(16)}`, at, state, origin: 'asked', source: { page, title: path.basename(page, '.html') }, source_hash: 'a'.repeat(64), commit: null, hop: 0,
});
/** A waiting job for each page, and a waiting card from `card.page` to `card.target`. */
const logOf = (jobs: string[], cards: { page: string; kind: string; target: string; anchor?: string; text?: string; line?: string }[]) => [
  ...jobs.map((page, n) => jobOf(n, page, 'packeted')),
  ...cards.flatMap(({ page, ...card }, i) => {
    const job = jobOf(i + 5, page);
    return [job, { version: 1, type: 'proposal', id: `r-00000000000${i}`, at, job: job.id, status: 'proposed', hop: 0, source: job.source, reason: 'Same coast.', quote: 'The tide is slow today', ...card }];
  }),
].map((r) => `${JSON.stringify(r)}\n`).join('');
const RULINGS = '.neo/ripple/rulings.jsonl';

test('ripple lists, decides and reads answers for no job or card whose source or target is not served', async (t) => {
  const words = 'Zebrawood piles stand.';
  const claim = (target: string, anchor: string) => ({ page: TIDE, kind: 'claim', target, anchor, text: 'New words.' });
  const hidden = [
    { page: WHARF, kind: 'claim', target: 'Quay', anchor: 'The quay is old.', text: 'x' },
    claim('Wharf', words), claim(WHARF, words),
    // a page that is served answers to the title now, and the words are not its own
    claim('Pier', words),
    { page: TIDE, kind: 'topic', target: 'Wharf', line: '[[Tide]]' },
  ];
  const shown = [claim('Quay', 'The quay is old.'), claim('Old Quay', 'The quay is old.'), { page: TIDE, kind: 'topic', target: 'Quay', line: '[[Tide]]' }, { page: TIDE, kind: 'mint', target: 'Wharf', text: 'A wharf.' }];
  const h = cloneOf(t, {
    [WHARF]: note(words), 'wiki/Pier.html': note(words), 'lore/Pier.html': note('A pier.'), [TIDE]: note('The tide is slow today.'),
    'lore/Quay.html': note('The quay is old.').replace('<p', '<meta name="aliases" content="Old Quay">\n<p'),
    [RULINGS]: logOf([WHARF, TIDE], [...hidden, ...shown]),
    ...Object.fromEntries([0, 1].flatMap((n) => [[`.neo/ripple/packets/j-00000000000${n}.md`, words], [`.neo/ripple/inbox/j-00000000000${n}.jsonl`, 'no answer']])),
  });
  const s = await serving(t, h, ['lore']);
  const overview = await s.op('ripple.overview', null);
  assert.equal(overview.status, 200, JSON.stringify(overview.json));
  const view = overview.json.result;
  assert.deepEqual(view.jobs.map((j: { title: string }) => j.title), ['Tide']);
  assert.deepEqual(view.proposals.map((p: { id: string }) => p.id), shown.map((_, i) => `r-00000000000${hidden.length + i}`));

  const log = text(h, RULINGS);
  const none = await s.op('ripple.decide', { id: 'r-ffffffffffff', decision: 'reject' });
  for (const n of hidden.keys()) {
    for (const decision of ['apply', 'reject', 'defer']) {
      const reply = await s.op('ripple.decide', { id: `r-00000000000${n}`, decision });
      assert.deepEqual([reply.status, reply.json], [none.status, none.json], `${n} ${decision}`);
    }
  }
  assert.equal(text(h, RULINGS), log, 'the cards are as they were');
  assert.equal((await s.op('ripple.decide', { id: `r-00000000000${hidden.length}`, decision: 'reject' })).json.result.proposal.status, 'rejected');

  const run = (await s.op('ripple.run', {})).json.result;
  assert.deepEqual(run.problems.map((p: string) => p.split(':')[0]), ['Tide']);
});

test('an answer or a job kept for a retry is not told, or run again, once the server serves other folders', async (t) => {
  const words = 'Zebrawood piles stand.';
  const h = cloneOf(t, {
    [WHARF]: note(words), [TIDE]: note('Words.'),
    [RULINGS]: logOf([WHARF], []), '.neo/ripple/packets/j-000000000000.md': words, '.neo/ripple/inbox/j-000000000000.jsonl': 'no answer',
  });
  const mark = { kind: 'comment', body: 'Which piles?', anchor: { pIdx: 0, off: 0, exact: 'Zebrawood', prefix: '', suffix: ' piles stand.' } };
  const asks: Record<string, [string, unknown]> = { done: ['marks.add', { page: WHARF, ...mark }], refused: ['marks.reply', { page: WHARF, markId: 'm-gone', body: 'x' }], job: ['ripple.run', {}] };
  const seen = ({ status, json }: { status: number; json: any }) => ({ status, json });
  const askAll = async (s: Awaited<ReturnType<typeof serving>>) => {
    const out: Record<string, { status: number; json: any }> = {};
    for (const [name, [channel, payload]] of Object.entries(asks)) {
      out[name] = seen(await s.client.call('POST', `/v1/ops/${channel}`, { body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `key-${name}` } }));
    }
    out.poll = seen(await s.client.call('GET', `/v1/ops/jobs/${out.job!.json.job.id}`));
    return out;
  };
  const first = await serving(t, h, ['wiki', 'lore']);
  await askAll(first);
  await first.stop();
  const again = await serving(t, h, ['wiki', 'lore']);
  const same = await askAll(again);
  await again.stop();
  assert.deepEqual([same.done!.status, same.done!.json.replayed, same.refused!.status, same.poll!.json.state], [200, true, 404, 'done'], JSON.stringify(same));
  assert.match(JSON.stringify([same.done, same.refused, same.poll]), /Zebrawood.*m-gone.*Wharf/, JSON.stringify(same));

  const marks = text(h, marksOf(WHARF));
  const other = await serving(t, h, ['lore']);
  const kept = await askAll(other);
  assert.deepEqual([kept.done!.status, kept.done!.json.code, kept.refused!.status, kept.refused!.json.code], [409, 'outcome_unknown', 404, 'not_found'], JSON.stringify(kept));
  assert.deepEqual([kept.job!.json.job.id, kept.job!.json.replayed, kept.poll!.json.state, kept.poll!.json.error.code], [same.job!.json.job.id, true, 'failed', 'outcome_unknown']);
  assert.doesNotMatch(JSON.stringify(kept), /Zebrawood|wharf|wiki|m-gone/i);
  assert.equal(text(h, marksOf(WHARF)), marks, 'no op ran twice');
  await other.stop();

  const back = await askAll(await serving(t, h, ['wiki', 'lore']));
  assert.deepEqual([back.done!.json, back.poll!.json], [same.done!.json, same.poll!.json], 'the answers are there again with the list they were given under');
});

test('a page whose folder a pull swaps for a link while it is read or blamed is not told', async (t) => {
  const h = cloneOf(t, { [TIDE]: note('Words.'), 'secret/Tide.html': note('Zebrawood piles stand.') });
  const folder = path.join(h.repo, 'lore');
  const swap = () => { renameSync(folder, `${folder}-was`); symlinkSync('secret', folder, 'junction'); };
  let armed = '';
  /** `ask`, with the pull landing just after it answers for the op that is armed. */
  const then = <A extends unknown[], R>(channel: string, ask: (...a: A) => R) => function (this: unknown, ...a: A): R {
    const said = ask.apply(this, a);
    if (armed === channel) { armed = ''; swap(); }
    return said;
  };
  // the last thing each asks before it reads
  const inside = 'inside' as never;
  t.mock.method(PageStore.prototype, inside, then('pages.read', PageStore.prototype[inside]));
  const s = await serving(t, h, ['lore'], {}, ({ history: { repo } }) => { repo.serves = then('git.blame', repo.serves); });
  for (const [channel, payload] of [['pages.read', { id: TIDE }], ['git.blame', { page: TIDE }]] as const) {
    const asked = async () => { const { status, json } = await s.op(channel, payload); return { status, json }; };
    assert.match(JSON.stringify(await asked()), /Words|author/, `${channel} tells of the page while it is there`);
    armed = channel;
    const reply = await asked();
    assert.equal(armed, '');
    assert.ok(reply.status === 403 || (reply.status === 200 && reply.json.result === null), `${channel} ${JSON.stringify(reply)}`);
    rmSync(folder);
    renameSync(`${folder}-was`, folder);
  }
});

test('a device is told a file by its path in the library, never where the clone is on the server\'s disk', async (t) => {
  const h = cloneOf(t, { [TIDE]: note('Words.'), [marksOf(TIDE)]: 'not marks', '.neo/companion.json': 'no' });
  const s = await serving(t, h, ['lore']);
  const replies = [await s.op('git.status', null), await s.op('marks.list', { page: TIDE }), await s.op('companion.state', null)];
  assert.deepEqual(replies.map((r) => r.status), [200, 422, 422], JSON.stringify(replies.map((r) => r.json)));
  assert.match(replies[1]!.json.message, /^\.neo\/marks\/lore\/Tide\.html\.json cannot be read/);
  assert.match(replies[2]!.json.message, /^\.neo\/companion\.json cannot be read/);
  assert.ok(!JSON.stringify(replies).includes(path.basename(h.repo) + path.sep));
  assert.deepEqual(replies[0]!.json.result, { state: 'tracked' });
});

test('an edit told of by a device is credited, noted and withdrawn only for a page that is served', async (t) => {
  const [before, words] = [note('Zebrawood piles stand.'), 'Teak piles stand.'];
  const h = cloneOf(t, { [WHARF]: before, [TIDE]: before });
  const both = await serving(t, h, ['wiki', 'lore']);
  const credit = (s: typeof both, page: string, more = {}) => s.client.call('POST', '/v1/ops/git.credit', { body: JSON.stringify({ page, before, after: note(words), ...more }) });
  for (const page of [WHARF, TIDE]) assert.equal((await credit(both, page)).status, 200);
  await both.stop();

  const s = await serving(t, h, ['lore']);
  /** What the server's state says of a page while the device saves it. */
  const noted = async (page: string) => {
    let kept = '';
    await s.library.history.saving(page, { device: 'tablet' }, async () => {
      const dir = path.join(h.state, 'librarian-claims');
      kept = readdirSync(dir).map((name) => readFileSync(path.join(dir, name), 'utf8')).filter((one) => one.includes(`"path":"${page}"`)).join();
    });
    return kept;
  };
  assert.match(await noted(TIDE), /"stood":".*Zebrawood/);
  assert.doesNotMatch(await noted(WHARF), /"stood"/);
  for (const page of [WHARF, TIDE]) {
    const saved = await s.client.put(page, note(words), { 'If-Match': `"${s.library.tree.version(TIDE)}"` });
    const [again, back] = [await credit(s, page), await credit(s, page, { withdrawn: true })];
    assert.deepEqual([saved.status, again.status, back.status], page === TIDE ? [200, 200, 200] : [403, 403, 403], page);
  }
  assert.equal(text(h, WHARF), before);
  // the same edit, saved and not withdrawn, is the librarian's under a list as in one folder
  const next = note('Oak piles stand.');
  await s.client.call('POST', '/v1/ops/git.credit', { body: JSON.stringify({ page: TIDE, before: note(words), after: next }) });
  assert.equal((await s.client.put(TIDE, next, { 'If-Match': `"${s.library.tree.version(TIDE)}"` })).status, 200);
  await s.op('git.checkpoint', { reason: 'book-close' });
  assert.equal(git(h.repo, 'log', '-1', '--format=%an', '--', TIDE).trim(), LIBRARIAN.name);
});

test('a search finds the words of the pages and books that are served, and no others', async (t) => {
  const words = 'Zebrawood piles stand.';
  const h = cloneOf(t, {
    [WHARF]: note(words), [TIDE]: note(words),
    'book-1/book.json': JSON.stringify({ id: 'book-1', title: 'Pilings', chapterOrder: ['c1', 'c2'], chapterTitles: {} }),
    'book-1/chapters/c1.html': `<p>${words}</p>`, 'secret.txt': `<p>${words}</p>`,
  });
  symlinkSync('../../secret.txt', path.join(h.repo, 'book-1/chapters/c2.html'));
  const asked = { text: 'zebrawood', scope: 'all', open: null, limit: 50, cap: 100 };
  const found = async (s: Awaited<ReturnType<typeof serving>>) => {
    const { status, json } = await s.op('search.query', asked);
    assert.equal(status, 200, JSON.stringify(json));
    return json.result.groups.flatMap((g: { hits: { page?: string; chId?: string }[] }) => g.hits.map((hit) => hit.page ?? hit.chId));
  };
  const s = await serving(t, h, ['lore']);
  assert.deepEqual(await found(s), [TIDE, 'c1']);
  write(h.repo, TIDE, note('Pine piles.'));
  assert.deepEqual(await found(s), ['c1'], 'each search reads what changed');
  await s.stop();
  assert.deepEqual(await found(await serving(t, h, ['lore', 'wiki'])), [WHARF, 'c1']);
});
