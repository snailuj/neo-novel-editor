// Rules of Keep: the page has the quick note's head and shape and never takes another page's
// name; one item makes one page however often Keep is sent, and whatever stops in between;
// and no log line holds a word of a transcript.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { writeFileDurable, type WriteDurable } from '../../../server/durable.ts';
import { ApiError } from '../../../server/errors.ts';
import { createServer } from '../../../server/http.ts';
import { listFolders } from '../../../server/folders.ts';
import { openWaiting } from '../../../server/waiting.ts';
import type { TreeOptions } from '../../../server/tree.ts';
import { openStore, type Item } from '../../../src/scribe/store.ts';
import { captureLog, openTestTree, tempHoard, type Hoard } from './hoard.ts';
import { clientFor, type Client, type Reply } from './support.ts';

interface Cleanup { after(fn: () => void): void }

const sha = (bytes: string) => createHash('sha256').update(bytes).digest('hex');
const at = (month: number, day: number) => Date.UTC(2026, month - 1, day, 12, 0);
const DAY = 24 * 60 * 60_000;

interface Dropped { name: string; modified?: number; work?: Partial<Item>; text?: string }

/** A store as scribe leaves it, filled through scribe's own writer. */
async function scribeStore(h: Hoard, dropped: readonly Dropped[]): Promise<{ dir: string; ids: string[] }> {
  const dir = path.join(h.root, 'scribe');
  const drop = path.join(h.root, 'drop');
  mkdirSync(drop, { recursive: true });
  const store = await openStore(dir, () => {}, () => at(1, 1));
  const ids: string[] = [];
  for (const { name, modified = at(6, 3), work = {}, text } of dropped) {
    const source = path.join(drop, name);
    writeFileSync(source, `sound of ${name}`);
    const item = await store.keep(source, sha(`sound of ${name}`), { name, size: 9 + name.length, modified });
    await store.save(Object.assign(item, work));
    if (text !== undefined) await store.saveText(item.sha256, text);
    ids.push(item.sha256);
  }
  return { dir, ids };
}

interface Extra {
  now?: () => number;
  tree?: Partial<TreeOptions>;
  /** Stops the tray's own writes to the state folder, as a crash would. */
  mark?: (text: string) => boolean;
}

/** A server on `h` with the tray on `store`. Started again on the same folders, it is the server after a restart. */
async function tray(t: Cleanup, h: Hoard, store: string, extra: Extra = {}) {
  const { log, lines } = captureLog();
  const { tree } = await openTestTree(h, { log, lines }, extra.tree);
  const writeFile: WriteDurable = async (file, data, how) => {
    if (extra.mark?.(String(data))) throw new Error('the server stopped here');
    await writeFileDurable(file, data, async () => {}, how);
  };
  const waiting = await openWaiting({ store, state: h.state, log, now: extra.now, writeFile });
  const server = createServer(tree, { log, waiting, signIn: 'open-for-tests' });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await tree.close();
  };
  t.after(stop);
  return { client: clientFor(server), lines, stop };
}

const list = async (client: Client) => (await client.call('GET', '/v1/waiting')).json;
const post = (client: Client, id: string, action: string, body?: unknown, key = 'press-1'): Promise<Reply> =>
  client.call('POST', `/v1/waiting/${id}/${action}`, { body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body), headers: { 'Idempotency-Key': key } });
const keep = (client: Client, id: string, title: string, text: string, key?: string) => post(client, id, 'keep', { title, text }, key);
const pages = (h: Hoard) => (existsSync(path.join(h.repo, 'library', 'inbox')) ? readdirSync(path.join(h.repo, 'library', 'inbox')).sort() : []);
const read = (h: Hoard, page: string) => readFileSync(path.join(h.repo, 'library', page), 'utf8');

const HEARD = 'Heard words.\n\n---\n\nRecording: gate.m4a\n';
const one = { name: 'gate.m4a', text: HEARD };

test('Keep makes a page of the quick note\'s head and shape, dated as the item and saying where it came from', async (t) => {
  const h = tempHoard(t);
  const { dir, ids } = await scribeStore(h, [one, { name: 'ink.jpg', modified: at(6, 9), text: 'Ink.\n' }]);
  const { client } = await tray(t, h, dir);
  const reply = await keep(client, ids[0], ' Gate &  <quay> ', '\r\nFirst <line> & more\r\nsecond line\n \n\n\nThird\n\n');
  assert.deepEqual([reply.status, reply.json], [200, { path: 'inbox/Gate & quay.html', yours: true }]);
  assert.equal(read(h, 'inbox/Gate & quay.html'), [
    '<!doctype html>', '<meta charset="utf-8">', '<title>Gate &amp; &lt;quay&gt;</title>', '<meta name="created" content="2026-06-03">',
    `<meta name="provenance.origin" content="scribe:${ids[0].slice(0, 12)}">`, '<meta name="provenance.converter" content="whisper.cpp">',
    '<body>', '<p>First &lt;line&gt; &amp; more<br>second line</p>', '<p>Third</p>', `<!-- capture ${ids[0]} -->`, '',
  ].join('\n'));
  await keep(client, ids[1], 'Ink', 'Ink.');
  assert.match(read(h, 'inbox/Ink.html'), /content="2026-06-09">\n<meta name="provenance.origin" content="scribe:[0-9a-f]{12}">\n<meta name="provenance.converter" content="claude">/);
  const { items } = await list(client);
  assert.deepEqual(items.map((i: { state: string; keptAs: string }) => [i.state, i.keptAs]), [['kept', 'inbox/Ink.html'], ['kept', 'inbox/Gate & quay.html']]);
  assert.equal(readFileSync(path.join(dir, 'items', ids[0], 'original.m4a'), 'utf8'), 'sound of gate.m4a');
});

test('Keep never takes another page\'s name, and two items with the same words make two pages', async (t) => {
  const h = tempHoard(t);
  const { dir, ids } = await scribeStore(h, [one, { name: 'twin.m4a', text: HEARD }, { name: 'third.m4a', text: HEARD }]);
  const { client } = await tray(t, h, dir);
  assert.equal((await client.put('inbox/same.html', 'the writer\'s', { 'If-None-Match': '*' })).status, 200);
  const paths = [];
  for (const id of ids) paths.push((await keep(client, id, 'Same', 'Words.')).json.path);
  assert.deepEqual(paths, ['inbox/Same 2.html', 'inbox/Same 3.html', 'inbox/Same 4.html']);
  assert.equal(read(h, 'inbox/same.html'), 'the writer\'s');
});

test('a title with nothing to name a file by is named for the item\'s day, and a note with no words at all is refused', async (t) => {
  const h = tempHoard(t);
  const { dir, ids } = await scribeStore(h, [one]);
  const { client } = await tray(t, h, dir);
  const none = await keep(client, ids[0], '  ', ' \n ');
  assert.deepEqual([none.status, none.json.code, pages(h)], [400, 'empty', []]);
  const reply = await keep(client, ids[0], '', 'Words.');
  assert.match(reply.json.path, /^inbox\/Note 2026-06-0[34] \d\d\.00\.html$/);
  assert.match(read(h, reply.json.path), /<title>Note 2026-06-0[34] \d\d\.00<\/title>/);
});

test('a note is dated, and named where it has no title, by the clock of the device that keeps it', async (t) => {
  const h = tempHoard(t);
  // 12:00 UTC on 3 June is another day at either edge of the world
  const { dir, ids } = await scribeStore(h, [one, { name: 'east.m4a', text: HEARD }, { name: 'west.m4a', modified: Date.UTC(2026, 5, 3, 5, 30), text: HEARD }]);
  const { client } = await tray(t, h, dir);
  const body = (made: unknown) => ({ title: '', text: 'Words.', made });
  for (const made of ['2026-06-03', '2026-06-31T01:00', '2026-06-03T25:00', '2026-06-05T12:00', '2026-06-02T12:00', '<b>', '', 7, null]) {
    const reply = await post(client, ids[1], 'keep', body(made));
    assert.deepEqual([made, reply.status, reply.json.code], [made, 400, 'bad_json']);
  }
  assert.deepEqual(pages(h), []);
  for (const [id, made, name, day] of [[ids[1], '2026-06-04T02:00', 'Note 2026-06-04 02.00', '2026-06-04'], [ids[2], '2026-06-02T19:30', 'Note 2026-06-02 19.30', '2026-06-02']]) {
    assert.deepEqual((await post(client, id, 'keep', body(made))).json, { path: `inbox/${name}.html`, yours: true });
    assert.ok(read(h, `inbox/${name}.html`).includes(`<title>${name}</title>\n<meta name="created" content="${day}">`));
  }
});

test('Keep takes a title, a text and an Idempotency-Key, and only of an item with a text', async (t) => {
  const h = tempHoard(t);
  const { dir, ids } = await scribeStore(h, [{ name: 'busy.m4a' }, { name: 'bad.m4a', work: { state: 'failed', reason: 'No sound.' } }, one]);
  const { client, lines } = await tray(t, h, dir);
  for (const id of ids.slice(0, 2)) assert.deepEqual([(await keep(client, id, 't', 'x')).status, (await keep(client, id, 't', 'x')).json.code], [409, 'not_ready']);
  for (const body of ['{"text": "zebrafish', 'null', '{"text":"zebrafish"}', '{"title":1,"text":"zebrafish"}', '{"title":"zebrafish","text":null}']) {
    const reply = await post(client, ids[2], 'keep', body);
    assert.deepEqual([body, reply.status, reply.json.code], [body, 400, 'bad_json']);
  }
  for (const headers of [{}, { 'Idempotency-Key': 'no spaces' }] as Record<string, string>[]) {
    const reply = await client.call('POST', `/v1/waiting/${ids[2]}/keep`, { body: '{"title":"t","text":"x"}', headers });
    assert.deepEqual([reply.status, reply.json.code], [400, 'bad_header']);
  }
  assert.equal((await client.call('GET', `/v1/waiting/${ids[2]}/keep`)).status, 405);
  assert.deepEqual(pages(h), []);
  assert.ok(!JSON.stringify(lines).includes('zebrafish'));
});

test('Keep sent again gives the same page, at once or later, with other words, after a restart, and after the page has gone', async (t) => {
  const h = tempHoard(t);
  const { dir, ids } = await scribeStore(h, [one]);
  const first = await tray(t, h, dir);
  // four presses at once, each with words of its own: whichever is heard first is the page
  const replies = await Promise.all([1, 2, 3, 4].map((n) => keep(first.client, ids[0], `Press ${n}`, `Words ${n}.`, `press-${n}`)));
  const [made] = pages(h);
  assert.deepEqual([pages(h).length, replies.map((r) => [r.status, r.json.path])], [1, replies.map(() => [200, `inbox/${made}`])]);
  // only the one whose words are in the page is told that they are
  assert.deepEqual(replies.map((r) => r.json.yours), [1, 2, 3, 4].map((n) => made === `Press ${n}.html`));
  const [n] = /\d/.exec(made)!;
  assert.deepEqual((await keep(first.client, ids[0], ` Press  ${n}`, `Words ${n}.\n\n`, 'press-8')).json.yours, true, 'spaces the page does not hold are no difference');
  for (const [title, text] of [['Press', `Words ${n}.`], [`Press ${n}`, 'Words.'], [`Press ${n}`, '']]) assert.equal((await keep(first.client, ids[0], title, text)).json.yours, false);
  unlinkSync(path.join(h.repo, 'library', 'inbox', made));
  assert.equal((await keep(first.client, ids[0], 'Other', 'Other words.', 'press-9')).json.path, `inbox/${made}`);
  assert.deepEqual(pages(h), []);
  await first.stop();
  const second = await tray(t, h, dir);
  assert.deepEqual((await keep(second.client, ids[0], 'Other', 'Other words.')).json, { path: `inbox/${made}`, yours: false });
  assert.deepEqual((await keep(second.client, ids[0], `Press ${n}`, `Words ${n}.`)).json, { path: `inbox/${made}`, yours: true }, 'the page has gone, and it was made from these words');
  assert.deepEqual(pages(h), []);
});

/** Stops the tray's write that says an item is kept, after the page is in. */
const atTheMark = (text: string) => JSON.parse(text).kept !== null;

test('a Keep cut off between the page and its mark gives one page when sent again, whatever has happened to the page', async (t) => {
  const moved = (page: string) => { renameSync(page, path.join(path.dirname(page), 'Filed.html')); };
  const edited = (page: string) => { writeFileSync(page, `${readFileSync(page, 'utf8')}<p>More.</p>\n`); };
  for (const [title, then, left] of [['Once', () => {}, ['Once.html']], ['Once', edited, ['Once.html']], ['Once', moved, ['Filed.html']], ['Once', unlinkSync, []]] as const) {
    for (const [again, words] of [[title, 'Words.'], ['Renamed', 'Other words.']]) {
      const h = tempHoard(t);
      const { dir, ids } = await scribeStore(h, [one]);
      const first = await tray(t, h, dir, { mark: atTheMark });
      assert.equal((await keep(first.client, ids[0], title, 'Words.')).status, 500);
      assert.deepEqual(pages(h), ['Once.html'], 'the page is in');
      assert.equal((await list(first.client)).items[0].state, 'waiting', 'and the mark is not');
      await first.stop();
      then(path.join(h.repo, 'library', 'inbox/Once.html'));
      const second = await tray(t, h, dir);
      const reply = await keep(second.client, ids[0], again, words, 'press-2');
      assert.deepEqual([reply.status, reply.json, pages(h)], [200, { path: 'inbox/Once.html', yours: again === title }, [...left]]);
      assert.equal((await list(second.client)).items[0].keptAs, 'inbox/Once.html');
    }
  }
});

test('a Keep cut off before the page is written writes it, once, when sent again', async (t) => {
  const h = tempHoard(t);
  const { dir, ids } = await scribeStore(h, [one]);
  let cut = true;
  const writeFile: WriteDurable = async (file, data, how) => {
    if (cut && file.endsWith('Once.html')) throw new Error('the server stopped here');
    await writeFileDurable(file, data, async () => {}, how);
  };
  const first = await tray(t, h, dir, { tree: { writeFile } });
  assert.equal((await keep(first.client, ids[0], 'Once', 'Words.')).status, 500);
  assert.deepEqual(pages(h), []);
  await first.stop();
  cut = false;
  const second = await tray(t, h, dir);
  assert.equal((await keep(second.client, ids[0], 'Once', 'Words.')).json.path, 'inbox/Once.html');
  assert.deepEqual(pages(h), ['Once.html']);
});

test('a Keep cut off while the page was saved, then edited, is known by the page\'s own last line', async (t) => {
  const h = tempHoard(t);
  const { dir, ids } = await scribeStore(h, [one]);
  // the page is on the disk and the server never heard that it was
  const writeFile: WriteDurable = async (file, data, how) => {
    await writeFileDurable(file, data, async () => {}, how);
    if (file.endsWith('Once.html')) throw new Error('the server stopped here');
  };
  const first = await tray(t, h, dir, { tree: { writeFile } });
  assert.equal((await keep(first.client, ids[0], 'Once', 'Words.')).status, 500);
  assert.deepEqual(pages(h), ['Once.html']);
  await first.stop();
  const page = path.join(h.repo, 'library', 'inbox/Once.html');
  writeFileSync(page, `${readFileSync(page, 'utf8')}<p>More.</p>\n`);
  const second = await tray(t, h, dir);
  assert.equal((await keep(second.client, ids[0], 'Once', 'Words.')).json.path, 'inbox/Once.html');
  assert.deepEqual(pages(h), ['Once.html']);
  assert.match(read(h, 'inbox/Once.html'), /<p>More\.<\/p>/);
});

test('a refusal while an earlier Keep is being finished does not let go of its page', async (t) => {
  const h = tempHoard(t);
  const { dir, ids } = await scribeStore(h, [one]);
  const first = await tray(t, h, dir, { mark: atTheMark });
  await keep(first.client, ids[0], 'Once', 'Words.');
  await first.stop();
  renameSync(path.join(h.repo, 'library', 'inbox/Once.html'), path.join(h.repo, 'library', 'inbox/Filed.html'));
  let held = true;
  const hold = () => (held ? new ApiError('rebase_in_progress', 503, 'git is stopped') : null);
  const second = await tray(t, h, dir, { tree: { hold } });
  assert.equal((await keep(second.client, ids[0], 'Renamed', 'Other words.')).status, 503);
  held = false;
  assert.equal((await keep(second.client, ids[0], 'Renamed', 'Other words.')).json.path, 'inbox/Once.html');
  assert.deepEqual(pages(h), ['Filed.html']);
});

test('a Keep the server refused leaves nothing behind, so the next one takes its own words', async (t) => {
  const h = tempHoard(t);
  const { dir, ids } = await scribeStore(h, [one]);
  // refused as the page is saved, so the Keep had begun
  const writeFile: WriteDurable = async (file, data, how) => {
    if (file.endsWith('First.html')) throw new ApiError('busy', 503, 'another program changed the page');
    await writeFileDurable(file, data, async () => {}, how);
  };
  const { client } = await tray(t, h, dir, { tree: { writeFile } });
  assert.equal((await keep(client, ids[0], 'First', 'First words.')).json.code, 'busy');
  assert.equal((await keep(client, ids[0], 'Second', 'Second words.')).json.path, 'inbox/Second.html');
  assert.deepEqual(pages(h), ['Second.html']);
});

test('a Keep that found no free name leaves nothing behind either, so another title is taken', async (t) => {
  const h = tempHoard(t);
  const { dir, ids } = await scribeStore(h, [one]);
  const { log } = captureLog();
  const waiting = await openWaiting({ store: dir, state: h.state, log });
  const made: string[] = [];
  const library = {
    lists: () => true,
    read: async () => null,
    create: async (p: string) => {
      if (p.startsWith('inbox/Taken')) throw new ApiError('stale', 412, 'a file is there');
      made.push(p);
    },
  };
  const ask = (title: string) => waiting.handle(`/${ids[0]}/keep`, { method: 'POST', key: 'press-1', json: async () => ({ title, text: 'Words.' }), library });
  await assert.rejects(ask('Taken'), (e: unknown) => e instanceof ApiError && e.code === 'no_free_name');
  assert.deepEqual((await ask('Free')).json, { path: 'inbox/Free.html', yours: true });
  assert.deepEqual(made, ['inbox/Free.html']);
});

test('the page says where it came from only in names the vault knows', async (t) => {
  const origin = /<meta name="provenance.origin"/;
  const converter = /<meta name="provenance.converter"/;
  const cases: [string, boolean, boolean][] = [
    ['{}', true, true], ['{"provenanceKeys": ["origin"]}', true, false], ['{"provenanceKeys": ["converter"]}', false, true],
    ['{"vocabulary": ["type"]}', false, false], ['not a scheme', false, false],
  ];
  for (const [scheme, hasOrigin, hasConverter] of cases) {
    const h = tempHoard(t);
    mkdirSync(path.join(h.repo, 'library', '.neo'), { recursive: true });
    writeFileSync(path.join(h.repo, 'library', '.neo', 'scheme.json'), scheme);
    const { dir, ids } = await scribeStore(h, [one]);
    const { client, stop } = await tray(t, h, dir);
    assert.equal((await keep(client, ids[0], 'Once', 'Words.')).status, 200);
    const page = read(h, 'inbox/Once.html');
    assert.deepEqual([scheme, origin.test(page), converter.test(page)], [scheme, hasOrigin, hasConverter]);
    await stop();
  }
});

test('an item is set aside and put back, and stays kept once kept', async (t) => {
  const h = tempHoard(t);
  const { dir, ids } = await scribeStore(h, [one, { name: 'busy.m4a', modified: at(6, 1) }]);
  const first = await tray(t, h, dir);
  const states = async (client: Client) => (await list(client)).items.map((i: { state: string }) => i.state);
  for (const id of [ids[0], ids[0], ids[1]]) assert.deepEqual((await post(first.client, id, 'set-aside')).json, { state: 'set-aside' });
  assert.deepEqual(await states(first.client), ['set-aside', 'set-aside']);
  await first.stop();
  const { client } = await tray(t, h, dir);
  assert.deepEqual(await states(client), ['set-aside', 'set-aside']);
  assert.deepEqual((await post(client, ids[1], 'put-back')).json, { state: 'working' });
  assert.deepEqual((await post(client, ids[0], 'put-back')).json, { state: 'waiting' });
  assert.deepEqual(await states(client), ['waiting', 'working']);
  assert.equal((await client.call('GET', `/v1/waiting/${ids[0]}/set-aside`)).status, 405);
  await post(client, ids[0], 'set-aside');
  assert.equal((await keep(client, ids[0], 'Once', 'Words.')).status, 200);
  for (const action of ['set-aside', 'put-back']) {
    const reply = await post(client, ids[0], action);
    assert.deepEqual([reply.status, reply.json.code], [409, 'already_kept']);
  }
  assert.deepEqual(await states(client), ['kept', 'working']);
});

test('setting aside after a cut off Keep finds the page that is there, and keeps the one Keep to finish', async (t) => {
  const h = tempHoard(t);
  const { dir, ids } = await scribeStore(h, [one]);
  const first = await tray(t, h, dir, { mark: atTheMark });
  await keep(first.client, ids[0], 'Once', 'Words.');
  await first.stop();
  const second = await tray(t, h, dir);
  assert.equal((await post(second.client, ids[0], 'set-aside')).json.code, 'already_kept');
  assert.deepEqual([(await keep(second.client, ids[0], 'Once', 'Words.')).json.yours, (await keep(second.client, ids[0], 'Once', 'Others.')).json.yours], [true, false]);
  assert.equal((await list(second.client)).items[0].state, 'kept');

  const other = tempHoard(t);
  const store = await scribeStore(other, [one]);
  const cut = await tray(t, other, store.dir, { mark: atTheMark });
  await keep(cut.client, store.ids[0], 'Once', 'Words.');
  await cut.stop();
  renameSync(path.join(other.repo, 'library', 'inbox/Once.html'), path.join(other.repo, 'library', 'inbox/Filed.html'));
  const after = await tray(t, other, store.dir);
  assert.deepEqual((await post(after.client, store.ids[0], 'set-aside')).json, { state: 'set-aside' });
  assert.equal((await keep(after.client, store.ids[0], 'Renamed', 'Other words.', 'press-2')).json.path, 'inbox/Once.html');
  assert.deepEqual(pages(other), ['Filed.html']);
});

test('a kept item is listed for 30 days', async (t) => {
  const h = tempHoard(t);
  const { dir, ids } = await scribeStore(h, [one]);
  let time = at(7, 1);
  const { client } = await tray(t, h, dir, { now: () => time });
  await keep(client, ids[0], 'Once', 'Words.');
  time += 30 * DAY;
  assert.equal((await list(client)).items.length, 1);
  time += 1;
  assert.deepEqual(await list(client), { items: [], unreadable: 0 });
});

test('a mark that cannot be read leaves its item out, counted, and nothing is done with it', async (t) => {
  const h = tempHoard(t);
  const { dir, ids } = await scribeStore(h, [one]);
  const { client } = await tray(t, h, dir);
  mkdirSync(path.join(h.state, 'waiting'), { recursive: true });
  writeFileSync(path.join(h.state, 'waiting', `${ids[0]}.json`), '{"aside": tru');
  assert.deepEqual(await list(client), { items: [], unreadable: 1 });
  for (const reply of [await keep(client, ids[0], 't', 'x'), await post(client, ids[0], 'set-aside')]) assert.deepEqual([reply.status, reply.json.code], [422, 'unreadable']);
  assert.deepEqual(pages(h), []);
});

test('Keep is refused where the folder list leaves inbox out, with nothing written or marked, and takes the words once inbox is listed', async (t) => {
  const h = tempHoard(t, '');
  const { dir, ids } = await scribeStore(h, [one]);
  const without = await tray(t, h, dir, { tree: { folders: listFolders(['lore']) } });
  const reply = await keep(without.client, ids[0], 'Once', 'First words.');
  assert.deepEqual([reply.status, reply.json.code], [403, 'not_served']);
  assert.match(reply.json.message, /--folders \(NEO_SERVER_FOLDERS\)/);
  assert.deepEqual([existsSync(path.join(h.repo, 'inbox')), existsSync(path.join(h.state, 'waiting'))], [false, false]);
  assert.equal((await list(without.client)).items[0].state, 'waiting');
  await without.stop();
  const listed = await tray(t, h, dir, { tree: { folders: listFolders(['lore', 'inbox']) } });
  const kept = await keep(listed.client, ids[0], 'Once', 'Second words.');
  assert.deepEqual([kept.status, kept.json], [200, { path: 'inbox/Once.html', yours: true }]);
  assert.match(readFileSync(path.join(h.repo, 'inbox', 'Once.html'), 'utf8'), /Second words\./);
});
