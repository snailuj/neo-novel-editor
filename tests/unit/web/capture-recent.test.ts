// The Recent list, against the real server.
// Rule: it shows the inbox as the server has it with this phone's waiting changes on top, and
// what it showed last it can still show with no reception.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { compose } from '../../../src/web/capture-page.ts';
import { startServer, tempHoard } from '../server/support.ts';
import { DAY, phone, shop, tap } from './capture-support.ts';

const page = (text: string, asList = true) => compose(text, asList, DAY)!.html;
const NEW = { 'If-None-Match': '*' };

test('each capture shows its title, what is left of it, and how much is ticked', async (t) => {
  const at = await shop(t);
  await at.client.put('inbox/Shopping.html', page('Shopping:\n[x] Milk\nBread\n[x] Tea\nEggs'), NEW);
  await at.client.put('inbox/Done.html', page('Done:\n[x] roof'), NEW);
  await at.client.put('inbox/Call the vet.html', page('Call the vet\nabout Rosie\nand the bill', false), NEW);
  await at.client.put('inbox/Odd.html', '<title>Odd &amp; end</title><blockquote><p>Quoted words</p></blockquote>', NEW);
  await at.client.put('inbox/No title.html', '<p>Only words</p>', NEW);
  const p = phone(at.url, t);
  await p.desk.refresh();
  assert.deepEqual(p.desk.rows().map((r) => [r.title, r.preview, r.ticked, r.total]), [
    ['No title', 'Only words', 0, 0],
    ['Odd & end', 'Quoted words', 0, 0],
    ['Call the vet', 'about Rosie and the bill', 0, 0],
    ['Done', 'roof', 1, 1],
    ['Shopping', 'Bread, Eggs', 2, 4],
  ]);
  assert.deepEqual([p.desk.open('inbox/Odd.html')!.page, p.desk.open('inbox/Odd.html')!.words], [null, ['Quoted words']]);
});

test('it lists at most the 20 pages of the inbox that changed last, and nothing from anywhere else', async (t) => {
  const at = await shop(t);
  for (let i = 1; i <= 23; i++) await at.client.put(`inbox/N${i}.html`, page(`N${i}`, false), NEW);
  // last, so that only the rule keeps them out
  await at.client.put('lore/Fox.html', page('Fox', false), NEW);
  await at.client.put('inbox/old/Deep.html', page('Deep', false), NEW);
  await at.client.put('inbox/voice.md', 'words', NEW);
  const p = phone(at.url, t);
  await p.desk.refresh();
  assert.deepEqual(p.desk.rows().map((r) => r.title), Array.from({ length: 20 }, (_, i) => `N${23 - i}`));
  assert.equal(p.asked.filter((a) => a.startsWith('GET /v1/files')).length, 20, 'only what is shown is fetched');
  await at.client.put('inbox/N1.html', page('N1\nmore', false), { 'If-Match': String((await at.client.get('inbox/N1.html')).headers.etag) });
  for (const name of ['N22', 'N21']) await at.client.del(`inbox/${name}.html`, String((await at.client.get(`inbox/${name}.html`)).headers.etag).slice(1, -1));
  p.asked.length = 0;
  await p.desk.refresh();
  assert.deepEqual(p.desk.rows().slice(0, 3).map((r) => [r.title, r.preview]), [['N1', 'more'], ['N23', ''], ['N20', '']]);
  assert.deepEqual(p.asked.filter((a) => a.startsWith('GET /v1/files')).sort(), ['GET /v1/files/inbox/N1.html', 'GET /v1/files/inbox/N3.html'], 'the changed page and the one that came into view');
});

test('with no reception, after a reload, it still opens what it last showed', async (t) => {
  const at = await shop(t);
  await at.client.put('inbox/Shopping.html', page('Shopping:\nMilk'), NEW);
  const p = phone(at.url, t);
  assert.equal(p.desk.reached(), null);
  await p.desk.refresh();
  assert.equal(p.desk.reached(), true);
  p.line = 'down';
  p.reload();
  await p.desk.refresh();
  assert.equal(p.desk.reached(), false);
  assert.deepEqual(p.desk.rows().map((r) => r.title), ['Shopping']);
  assert.deepEqual(p.desk.open('inbox/Shopping.html')!.page!.items.map((i) => i.text), ['Milk']);
  assert.equal(p.desk.open('inbox/Never.html'), null);
});

test('a page too long to keep is still shown while the page is open, and named after a reload', async (t) => {
  const at = await shop(t);
  await at.client.put('inbox/Long.html', page(`Long\n${'word '.repeat(40_000)}`, false), NEW);
  const p = phone(at.url, t);
  await p.desk.refresh();
  assert.ok(p.desk.open('inbox/Long.html'));
  p.line = 'down';
  p.reload();
  assert.equal(p.desk.open('inbox/Long.html'), null);
  assert.deepEqual(p.desk.rows().map((r) => r.title), ['Long']);
  await assert.rejects(p.desk.fetch('inbox/Long.html'));
  p.line = 'up';
  assert.equal(await p.desk.fetch('inbox/Long.html'), true);
  assert.ok(p.desk.open('inbox/Long.html'));
  assert.equal(await p.desk.fetch('inbox/Never.html'), false);
});

test('an answer that set out before a tick was saved does not take the tick back', async (t) => {
  const at = await shop(t);
  await at.client.put('inbox/Shopping.html', page('Shopping:\nMilk\nBread'), NEW);
  const p = phone(at.url, t);
  await p.desk.refresh();
  await at.client.put('inbox/Shopping.html', page('Shopping:\nMilk\nBread\nTea'), { 'If-Match': String((await at.client.get('inbox/Shopping.html')).headers.etag) });
  // the refresh reads the page, and its answer waits while a tick is saved
  const waiting: (() => void)[] = [];
  let held = false;
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (input, init) => {
    const res = await real(input, init);
    if (init?.method === 'GET' && String(input).includes('Shopping') && !held) {
      held = true;
      await new Promise<void>((resolve) => { waiting.push(resolve); });
    }
    return res;
  };
  const refreshing = p.desk.refresh();
  while (waiting.length === 0) await new Promise((resolve) => { setTimeout(resolve, 5); });
  tap(p.desk, 'inbox/Shopping.html', 0, true);
  await p.desk.send();
  waiting[0]();
  await refreshing;
  assert.deepEqual(p.desk.open('inbox/Shopping.html')!.page!.items.map((i) => i.on), [true, false, false]);
});

test('a server that starts its count again is read from the start', async (t) => {
  const hoard = tempHoard(t);
  const first = await startServer(t, hoard);
  for (const name of ['A', 'B', 'C']) await first.client.put(`inbox/${name}.html`, page(name, false), NEW);
  const p = phone(first.client.url, t);
  await p.desk.refresh();
  await first.client.del('inbox/B.html', String((await first.client.get('inbox/B.html')).headers.etag).slice(1, -1));
  await first.tree.close();
  rmSync(hoard.state, { recursive: true, force: true });
  const second = await startServer(t, hoard);
  const moved = phone(second.client.url, t);
  moved.storage = p.storage;
  moved.reload();
  await moved.desk.refresh();
  assert.deepEqual(moved.desk.rows().map((r) => r.title).sort(), ['A', 'C']);
});

test('a page the server cannot give is passed over and logged once, and the server is not called away; one changed by hand on its disk is given as it now is', async (t) => {
  const at = await shop(t);
  for (const name of ['A', 'B', 'C', 'D', 'E', 'F']) await at.client.put(`inbox/${name}.html`, page(`${name}\nwords of ${name}`, false), NEW);
  const own = at.text('C.html');
  const ownId = execFileSync('git', ['hash-object', '--no-filters', '--stdin'], { cwd: at.repo, input: own }).toString().trim();
  writeFileSync(path.join(at.repo, 'library/inbox/C.html'), 'changed behind the back of the server');
  const failing = (address: string) => address === '/v1/files/inbox/D.html' || address === '/v1/files/inbox/E.html';
  const p = phone(at.url, t, { answer: (_, address) => (failing(address) ? new Response('{}', { status: 500 }) : null) });
  const byHand = ['C', 'changed behind the back of the server'];
  const before = [['F', 'words of F'], ['E', ''], ['D', '']];
  const after = [['B', 'words of B'], ['A', 'words of A']];
  // the server notices the hand's edit as it gives the page, so the next look lists it as the last changed
  for (const rows of [[...before, byHand, ...after], [byHand, ...before, ...after]]) {
    assert.equal(await p.desk.refresh(), true);
    assert.equal(p.desk.reached(), true);
    assert.deepEqual(p.desk.rows().map((r) => [r.title, r.preview]), rows);
  }
  assert.deepEqual(p.lines.filter((line) => /^passed over/.test(line)).map((line) => line.slice(0, 30)).sort(), ['passed over inbox/D.html: GET ', 'passed over inbox/E.html: GET ']);
  // the words made by hand are shown, to read and not to change, and are not written over
  const changed = p.desk.open('inbox/C.html')!;
  assert.deepEqual([changed.page, changed.words], [null, ['changed behind the back of the server']]);
  assert.equal(at.text('C.html'), 'changed behind the back of the server');
  // the note's own words are still held by git, under the version the phone saved
  assert.equal(execFileSync('git', ['cat-file', 'blob', ownId], { cwd: at.repo }).toString(), own);
  // the twin: a server that goes away half way through is away
  const q = phone(at.url, t);
  q.next = ['up'];
  q.line = 'down';
  assert.equal(await q.desk.refresh(), false);
  assert.equal(q.desk.reached(), false);
  assert.deepEqual(q.lines.filter((line) => /^passed over/.test(line)), []);
});
