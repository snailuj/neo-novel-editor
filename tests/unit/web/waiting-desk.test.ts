// Rules of the tray on a device: words typed are on the device until a note has them; one press
// is one request; an older answer does not undo a newer one; and every failure says what did not
// happen. The server is the real one, on a scribe store filled by scribe's own writer.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createServer } from '../../../server/http.ts';
import { openWaiting } from '../../../server/waiting.ts';
import { openStore, type Item } from '../../../src/scribe/store.ts';
import { createStore } from '../../../src/web/capture-store.ts';
import { createDesk, type Desk } from '../../../src/web/waiting-desk.ts';
import { captureLog, openTestTree, tempHoard, type Hoard } from '../server/hoard.ts';
import { clientFor } from '../server/support.ts';
import { PhoneStorage } from './capture-support.ts';

interface Cleanup { after(fn: () => void): void }
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

interface Dropped { name: string; work?: Partial<Item>; text?: string }

async function scribeStore(h: Hoard, dropped: readonly Dropped[]) {
  const dir = path.join(h.root, 'scribe');
  const drop = path.join(h.root, 'drop');
  mkdirSync(drop, { recursive: true });
  const store = await openStore(dir, () => {}, () => 0);
  const ids: string[] = [];
  for (const [i, { name, work = {}, text }] of dropped.entries()) {
    const source = path.join(drop, name);
    writeFileSync(source, `sound of ${name}`);
    const item = await store.keep(source, sha(`sound of ${name}`), { name, size: 9 + name.length, modified: Date.UTC(2026, 11, 20 - i, 12) });
    await store.save(Object.assign(item, work));
    if (text !== undefined) await store.saveText(item.sha256, text);
    ids.push(item.sha256);
  }
  return { dir, ids };
}

const HEARD = 'Ask about the mooring fees.\n\nRing Perran.\n\n---\n\nRecording: memo.m4a\n';
const memo = { name: 'memo.m4a', text: HEARD };
const second = { name: 'second.m4a', text: 'Buy a gate hinge.\n' };

/** `down`: nothing reaches the server; `lost`: it acts and the answer never arrives; `cut`: it acts and only the start of its answer arrives; a number: it answers only that, with `code`. */
type Line = 'up' | 'down' | 'lost' | 'cut' | { status: number; code: string };

async function world(t: Cleanup, dropped: readonly Dropped[] = [memo, second], tray = true) {
  const h = tempHoard(t);
  const { dir, ids } = await scribeStore(h, dropped);
  const { log } = captureLog();
  const { tree } = await openTestTree(h);
  const waiting = tray ? await openWaiting({ store: dir, state: h.state, log }) : undefined;
  const server = createServer(tree, { log, waiting, signIn: 'open-for-tests' });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await tree.close(); });
  const { url } = clientFor(server);

  const storage = new PhoneStorage();
  const net = { line: 'up' as Line, next: [] as Line[], asked: [] as string[], hold: null as null | Promise<void> };
  const flaky: typeof fetch = async (input, init) => {
    const line = net.next.shift() ?? net.line;
    const asked = `${init?.method} ${String(input).slice(url.length).replace(/[0-9a-f]{64}/, ':id')}`;
    net.asked.push(asked);
    if (line === 'down') throw new TypeError('Failed to fetch');
    if (typeof line === 'object') return Response.json({ code: line.code }, { status: line.status });
    const res = await fetch(input, init);
    const body = await res.arrayBuffer();
    // held after the server has acted, so the answer is older than what follows it
    if (asked === 'GET /v1/waiting') await net.hold;
    if (line === 'lost') throw new TypeError('Failed to fetch');
    if (line === 'cut') return new Response('{"pa', { status: res.status });
    return new Response(body, { status: res.status, headers: res.headers });
  };
  const desks: Desk[] = [];
  /** Two desks on one storage are two tabs; on two, two devices. */
  const open = (at = storage) => {
    const desk = createDesk({ url, fetch: flaky, store: createStore(at, () => {}), log: () => {} });
    desks.push(desk);
    return desk;
  };
  t.after(() => desks.forEach((d) => d.close()));
  const inbox = path.join(h.repo, 'library', 'inbox');
  const pages = () => (existsSync(inbox) ? readdirSync(inbox).sort() : []);
  const page = (name: string) => readFileSync(path.join(inbox, name), 'utf8');
  return { h, ids, url, storage, net, open, pages, page, dir };
}

const words = (desk: Desk, id: string) => { const { title, text, changed } = desk.words(id); return [title, text, changed]; };

test('words typed are on the device, through a reload and through every Keep that did not go through, until a note has them', async (t) => {
  const { ids: [id], open, net, pages, page, storage } = await world(t);
  const first = open();
  await first.refresh();
  assert.deepEqual(words(first, id!), ['Ask about the mooring fees', 'Ask about the mooring fees.\n\nRing Perran.', false]);
  first.type(id!, { text: 'Ask about the berth.' });
  assert.deepEqual(words(first, id!), ['Ask about the berth', 'Ask about the berth.', true], 'the suggestion follows the text');
  first.type(id!, { title: 'Harbour' });
  first.type(id!, { text: 'Ask about the berth fee.' });
  assert.deepEqual(words(first, id!), ['Harbour', 'Ask about the berth fee.', true], 'a title typed stays');

  const again = open();
  await again.refresh();
  assert.deepEqual(words(again, id!), ['Harbour', 'Ask about the berth fee.', true]);
  for (const line of ['down', { status: 503, code: 'store_unreachable' }, { status: 409, code: 'not_ready' }] as Line[]) {
    net.next = [line];
    await again.keep(id!);
    assert.equal(again.said(id!)!.ok, false);
    assert.deepEqual(words(again, id!), ['Harbour', 'Ask about the berth fee.', true], JSON.stringify(line));
    await again.refresh();
  }
  assert.deepEqual(pages(), []);
  await again.keep(id!);
  assert.deepEqual(again.said(id!), { ok: true, text: 'Kept in your inbox as "Harbour".' });
  assert.deepEqual([again.find(id!)!.state, again.find(id!)!.keptAs], ['kept', 'inbox/Harbour.html']);
  assert.match(page('Harbour.html'), /<p>Ask about the berth fee\.<\/p>/);
  assert.equal(again.leftover(id!), null);
  assert.deepEqual([...storage.kept.keys()].filter((k) => k.includes('tray.')), []);
});

test('a change taken back is no longer a change', async (t) => {
  const { ids: [id], open } = await world(t);
  const desk = open();
  await desk.refresh();
  desk.type(id!, { text: 'Other.' });
  desk.type(id!, { text: 'Ask about the mooring fees.\n\nRing Perran.' });
  assert.equal(desk.words(id!).changed, false);
});

test('a second press while the first is out asks nothing, and the press after it may', async (t) => {
  const { ids: [id], open, net, pages } = await world(t);
  const desk = open();
  await desk.refresh();
  net.asked = [];
  const both = [desk.keep(id!), desk.keep(id!), desk.setAside(id!, true)];
  assert.equal(desk.busy(id!), 'keep');
  await Promise.all(both);
  assert.deepEqual([desk.busy(id!), net.asked.filter((a) => a.startsWith('POST')), pages().length], [null, ['POST /v1/waiting/:id/keep'], 1]);
});

test('setting aside and putting back say what became of the item, and what did not happen', async (t) => {
  const { ids: [id], open, net } = await world(t);
  const desk = open();
  await desk.refresh();
  net.next = ['down'];
  await desk.setAside(id!, true);
  assert.deepEqual([desk.said(id!), desk.find(id!)!.state], [{ ok: false, text: 'No answer from the server, so it may not be set aside. Try again when it answers.' }, 'waiting']);
  await desk.setAside(id!, true);
  assert.deepEqual([desk.said(id!), desk.find(id!)!.state], [{ ok: true, text: 'Set aside.' }, 'set-aside']);
  await desk.setAside(id!, false);
  assert.deepEqual([desk.said(id!), desk.find(id!)!.state], [{ ok: true, text: 'Put back.' }, 'waiting']);
});

test('a list asked for before a setting aside was answered does not undo it', async (t) => {
  const { ids: [id], open, net } = await world(t);
  const desk = open();
  await desk.refresh();
  let release = () => {};
  net.hold = new Promise((resolve) => { release = resolve; });
  const older = desk.refresh();
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  net.hold = null;
  await desk.setAside(id!, true);
  release();
  await older;
  assert.equal(desk.find(id!)!.state, 'set-aside');
});

test('a title and a text of nothing but spaces are not sent', async (t) => {
  const { ids: [id], open, net } = await world(t);
  const desk = open();
  await desk.refresh();
  desk.type(id!, { title: ' ' });
  desk.type(id!, { text: ' \n ' });
  net.asked = [];
  await desk.keep(id!);
  assert.deepEqual([desk.said(id!), net.asked], [{ ok: false, text: 'Write a title or some words first.', blank: true }, []]);
});

test('after a Keep that got no answer, other words kept are not lost: the device holds them and says to check', async (t) => {
  const { ids: [id], open, net, pages, page } = await world(t);
  const desk = open();
  await desk.refresh();
  // the server keeps it, and the answer never comes
  desk.type(id!, { title: 'Harbour', text: 'First words.' });
  net.next = ['lost'];
  await desk.keep(id!);
  assert.deepEqual(pages(), ['Harbour.html']);
  desk.type(id!, { text: 'Second words.' });
  const reloaded = open();
  await reloaded.refresh();
  assert.equal(reloaded.find(id!)!.state, 'kept');
  assert.deepEqual(reloaded.leftover(id!), { title: 'Harbour', text: 'Second words.' });
  assert.match(page('Harbour.html'), /First words\./);
});

test('a Keep the server definitely refused leaves no doubt about the next one', async (t) => {
  const { ids: [id], open, net, page } = await world(t);
  const desk = open();
  await desk.refresh();
  desk.type(id!, { text: 'First words.' });
  net.next = [{ status: 413, code: 'too_large' }];
  await desk.keep(id!);
  desk.type(id!, { text: 'Second words.' });
  await desk.keep(id!);
  assert.deepEqual(desk.said(id!), { ok: true, text: 'Kept in your inbox as "Second words".' });
  assert.equal(desk.leftover(id!), null);
  assert.match(page('Second words.html'), /Second words\./);
});

test('a Keep that never arrived is no doubt about the next one: the note has the words it was sent', async (t) => {
  const { ids: [id], open, net, page } = await world(t);
  const desk = open();
  await desk.refresh();
  desk.type(id!, { text: 'First words.' });
  net.next = ['down'];
  await desk.keep(id!);
  desk.type(id!, { text: 'Second words.' });
  await desk.keep(id!);
  assert.deepEqual(desk.said(id!), { ok: true, text: 'Kept in your inbox as "Second words".' });
  assert.equal(desk.leftover(id!), null);
  assert.match(page('Second words.html'), /Second words\./);
});

const NOT_YOURS = (name: string) => `This was already kept as "${name}", made from another version. Your words here are not in that note. They are safe on this device, so copy anything you need.`;

test('words the note was not made from are held and shown, changed or not, and the page says they are not in it', async (t) => {
  const { ids: [id, other], open, pages, page, storage } = await world(t);
  const phone = open();
  const laptop = open(new PhoneStorage());
  await phone.refresh();
  await laptop.refresh();
  laptop.type(id!, { title: 'Mooring', text: 'An hour of mending.' });
  await phone.keep(id!);
  await laptop.keep(id!);
  assert.deepEqual(laptop.said(id!), { ok: false, text: NOT_YOURS('Ask about the mooring fees') });
  assert.deepEqual([laptop.find(id!)!.state, laptop.leftover(id!)], ['kept', { title: 'Mooring', text: 'An hour of mending.' }]);
  assert.deepEqual([phone.leftover(id!), pages(), page(pages()[0]!).includes('mending')], [null, ['Ask about the mooring fees.html'], false]);

  // the words as they came are not in a note made from others
  laptop.type(other!, { text: 'Buy a brass hinge.' });
  await laptop.keep(other!);
  await phone.keep(other!);
  assert.deepEqual(phone.said(other!), { ok: false, text: NOT_YOURS('Buy a brass hinge') });
  assert.deepEqual(phone.leftover(other!), { title: 'Buy a gate hinge', text: 'Buy a gate hinge.' });
  const reloaded = open(storage);
  await reloaded.refresh();
  assert.deepEqual(reloaded.leftover(other!), { title: 'Buy a gate hinge', text: 'Buy a gate hinge.' }, 'a reload does not lose them');
});

test('an answer that cannot be read may have been a Keep, and the next press says whose words the note has', async (t) => {
  for (const [then, leftover] of [[null, null], ['Later fix.', { title: 'First words', text: 'Later fix.' }]] as const) {
    const { ids: [id], open, net, pages } = await world(t);
    const desk = open();
    await desk.refresh();
    desk.type(id!, { title: 'First words', text: 'First words.' });
    net.next = ['cut'];
    await desk.keep(id!);
    assert.deepEqual(desk.said(id!), { ok: false, text: 'The answer from the server could not be read, so it may not be kept yet. Your words are safe on this device. Press Keep again: it will not make a second note.' });
    assert.deepEqual([desk.words(id!).text, pages()], ['First words.', ['First words.html']]);
    if (then) desk.type(id!, { text: then });
    await desk.keep(id!);
    assert.equal(desk.said(id!)!.ok, then === null);
    assert.deepEqual([desk.leftover(id!), pages()], [leftover, ['First words.html']]);
  }
});

test('a setting aside whose answer cannot be read leaves the item where it was', async (t) => {
  const { ids: [id], open, net } = await world(t);
  const desk = open();
  await desk.refresh();
  net.next = ['cut'];
  await desk.setAside(id!, true);
  assert.deepEqual([desk.said(id!), desk.find(id!)!.state], [{ ok: false, text: 'The answer from the server could not be read, so it may not be set aside. Try again in a moment.' }, 'waiting']);
});

test('words typed in another tab while a Keep is out are not dropped with the ones that were kept', async (t) => {
  const { ids: [id], open, page } = await world(t);
  const [one, two] = [open(), open()];
  await one.refresh();
  await two.refresh();
  one.type(id!, { title: 'Fees', text: 'First fix.' });
  const press = one.keep(id!);
  two.type(id!, { text: 'First fix. And a line from the other tab.' });
  await press;
  await two.refresh();
  assert.doesNotMatch(page('Fees.html'), /other tab/);
  assert.deepEqual(one.said(id!), { ok: false, text: 'Kept in your inbox as "Fees". What was typed since you pressed Keep is not in it. It is safe on this device, so copy anything you need.' });
  for (const tab of [one, two]) assert.deepEqual(tab.leftover(id!), { title: 'Fees', text: 'First fix. And a line from the other tab.' });
});

test('words changed on this device are held when another device keeps the item, and dropped unchanged ones are not shown', async (t) => {
  const { ids: [id, other], open, url, net } = await world(t);
  const desk = open();
  await desk.refresh();
  desk.type(id!, { text: 'Mine.' });
  // pressed with the words as they came, and not heard
  net.next = ['down'];
  await desk.keep(other!);
  for (const item of [id, other]) {
    await fetch(`${url}/v1/waiting/${item}/keep`, { method: 'POST', headers: { 'Idempotency-Key': 'elsewhere' }, body: JSON.stringify({ title: `Theirs ${item!.slice(0, 4)}`, text: 'Theirs.' }) });
  }
  await desk.refresh();
  assert.deepEqual([desk.leftover(id!), desk.leftover(other!)], [{ title: 'Mine', text: 'Mine.' }, null]);
});

test('a device that will not store holds the words while the page is open, says so, and can still keep them', async (t) => {
  const { ids: [id], open, storage, page } = await world(t);
  storage.room = 0;
  const desk = open();
  await desk.refresh();
  assert.equal(desk.loose(), false);
  desk.type(id!, { text: 'Held in the page.' });
  assert.deepEqual([desk.loose(), desk.words(id!).text], [true, 'Held in the page.']);
  await desk.keep(id!);
  assert.match(page('Held in the page.html'), /<p>Held in the page\.<\/p>/);
  assert.equal(desk.loose(), false);
});

test('the list says what it could not get, and keeps showing what it had', async (t) => {
  const { open, net } = await world(t);
  const desk = open();
  assert.deepEqual(desk.listing(), { items: null, unreadable: 0, problem: null });
  net.next = ['down'];
  await desk.refresh();
  assert.deepEqual(desk.listing(), { items: null, unreadable: 0, problem: { status: 0, code: '' } });
  await desk.refresh();
  assert.deepEqual([desk.listing().items!.length, desk.listing().problem], [2, null]);
  net.next = [{ status: 503, code: 'store_unreachable' }];
  await desk.refresh();
  assert.deepEqual([desk.listing().items!.length, desk.listing().problem], [2, { status: 503, code: 'store_unreachable' }]);
  // the server has been started again without the tray
  net.next = [{ status: 404, code: 'not_served' }];
  await desk.refresh();
  assert.equal(desk.listing().items, null);
});

test('a server without the tray is told apart from one that did not answer', async (t) => {
  const { open } = await world(t, [memo], false);
  const desk = open();
  await desk.refresh();
  assert.deepEqual(desk.listing(), { items: null, unreadable: 0, problem: { status: 404, code: 'not_served' } });
});

test('an item the store has lost is gone from the list, and its words stay on the device', async (t) => {
  const { ids: [id], open, dir } = await world(t);
  const desk = open();
  await desk.refresh();
  desk.type(id!, { text: 'Mine.' });
  renameSync(path.join(dir, 'items', id!), path.join(dir, `gone-${id}`));
  await desk.refresh();
  assert.deepEqual([desk.find(id!), desk.words(id!).text], [undefined, 'Mine.']);
});
