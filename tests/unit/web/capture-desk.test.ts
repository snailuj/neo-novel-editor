// The phone's side of a capture, against the real server over a line that drops.
// Rules: a capture is on the server once, whatever answers were lost. A tick or an added item is
// never lost and never doubled. No save replaces words another device wrote.
import assert from 'node:assert/strict';
import test from 'node:test';
import { compose, stamped } from '../../../src/web/capture-page.ts';
import { readCapture } from '../../../src/web/capture-read.ts';
import { DAY, phone, shop, tap, type Phone } from './capture-support.ts';

const items = (html: string) => readCapture(html)!.items.map((i) => (i.on ? '+' : '') + i.text);
const page = (text: string, asList = true) => compose(text, asList, DAY)!.html;

test('a saved capture is a file in the inbox, byte for byte, and nothing is left waiting', async (t) => {
  const at = await shop(t);
  const p = phone(at.url, t);
  const id = p.save('Shopping:\nMilk\nBread', true);
  assert.equal(p.desk.waits(id), true, 'it waits until the server has it');
  await p.desk.send();
  assert.equal(p.desk.waits(id), false);
  assert.deepEqual(at.inbox(), ['Shopping.html']);
  assert.equal(at.text('Shopping.html'), stamped(page('Shopping:\nMilk\nBread'), id));
});

test('a capture whose answers were lost any number of times, with reloads between, is one file', async (t) => {
  const at = await shop(t);
  for (const lost of [1, 2, 5]) {
    for (const reload of [false, true]) {
      const p = phone(at.url, t);
      const name = `Rope ${lost} ${reload}`;
      const id = p.save(`${name}:\nrope`, true);
      p.line = 'lost';
      for (let i = 0; i < lost; i++) {
        await p.desk.send();
        assert.equal(p.desk.waits(id), true, 'nobody said it was saved, so the page must not');
        if (reload) p.reload();
      }
      p.line = 'up';
      await p.desk.send();
      assert.equal(p.desk.waits(id), false);
      assert.deepEqual(at.inbox().filter((f) => f.startsWith(name)), [`${name}.html`]);
    }
  }
});

test('a capture never replaces a file, whatever case the name on the server has', async (t) => {
  const at = await shop(t);
  await at.client.put('inbox/Shopping.html', 'mine', { 'If-None-Match': '*' });
  await at.client.put('inbox/ideas.html', 'mine too', { 'If-None-Match': '*' });
  const p = phone(at.url, t);
  p.save('Shopping:\nMilk', true);
  p.save('Shopping:\nBread', true);
  p.save('Ideas');
  await p.desk.send();
  assert.deepEqual(at.inbox(), ['Ideas 2.html', 'Shopping 2.html', 'Shopping 3.html', 'Shopping.html', 'ideas.html']);
  assert.equal(at.text('Shopping.html'), 'mine');
  assert.deepEqual([items(at.text('Shopping 2.html')), items(at.text('Shopping 3.html'))], [['Milk'], ['Bread']]);
});

test('a capture that took the second name and lost the answer is not sent on to a third', async (t) => {
  const at = await shop(t);
  await at.client.put('inbox/Shopping.html', 'mine', { 'If-None-Match': '*' });
  const p = phone(at.url, t);
  p.save('Shopping:\nMilk', true);
  p.next = ['up', 'lost'];
  await p.desk.send();
  p.reload();
  await p.desk.send();
  assert.deepEqual(at.inbox(), ['Shopping 2.html', 'Shopping.html']);
});

test('a capture that landed unanswered and was then edited elsewhere is still that one file', async (t) => {
  const at = await shop(t);
  const p = phone(at.url, t);
  const id = p.save('Shopping:\nMilk\nBread', true);
  p.line = 'lost';
  await p.desk.send();
  const { headers } = await at.client.get('inbox/Shopping.html');
  // every word of it changed, and still the same note
  const edited = at.text('Shopping.html').replace('Milk', 'Oat milk').replace('"> Bread', '" checked> Rye').replace('<title>Shopping', '<title>Saturday');
  assert.equal((await at.client.put('inbox/Shopping.html', edited, { 'If-Match': String(headers.etag) })).status, 200);
  p.line = 'up';
  await p.desk.send();
  assert.equal(p.desk.waits(id), false);
  assert.deepEqual(at.inbox(), ['Shopping.html']);
  assert.equal(at.text('Shopping.html'), edited);
  // the twin: another page of that name, not this capture, is left alone and the capture gets its own
  const q = phone(at.url, t);
  q.save('Jobs:\nroof', true);
  q.line = 'down';
  await q.desk.send();
  await at.client.put('inbox/Jobs.html', page('Jobs:\ngutter'), { 'If-None-Match': '*' });
  q.line = 'up';
  await q.desk.send();
  assert.deepEqual([items(at.text('Jobs.html')), items(at.text('Jobs 2.html'))], [['gutter'], ['roof']]);
});

test('a capture is told by its id alone, so no page swallows it, whatever words they share', async (t) => {
  const at = await shop(t);
  const cases: [string, boolean, string, boolean][] = [
    ['Ideas\nBuy a lamp\nCall Bob', false, 'Ideas\nCall Bob', false],
    ['Shopping\nShopping\nMilk\nMilk', false, 'Shopping:\nMilk\nMilk', true],
    ['Call Bob', false, 'Call Bob', false],
  ];
  for (const [first, firstList, second, secondList] of cases) {
    let bad = true;
    const p = phone(at.url, t, { answer: (method) => (bad && method === 'PUT' ? new Response('{}', { status: 502 }) : null) });
    const before = at.inbox().length;
    const ids = [p.save(first, firstList), p.save(second, secondList)];
    await p.desk.send();
    bad = false;
    await p.desk.send();
    assert.equal(p.desk.waiting(), 0);
    assert.equal(at.inbox().length, before + 2, second);
    for (const id of ids) assert.equal(at.inbox().filter((name) => at.text(name).includes(`<!-- capture ${id} -->`)).length, 1, second);
  }
  // kept with no reception, while another device saves a longer list of that name
  const p = phone(at.url, t);
  p.line = 'down';
  p.save('Jobs:\nroof\nroof\n[x] gutter', true);
  await p.desk.send();
  const theirs = page('Jobs:\nroof\npaint\ngutter');
  await at.client.put('inbox/Jobs.html', theirs, { 'If-None-Match': '*' });
  p.line = 'up';
  await p.desk.send();
  assert.equal(at.text('Jobs.html'), theirs);
  assert.deepEqual(items(at.text('Jobs 2.html')), ['roof', 'roof', '+gutter']);
});

test('two pages open on one phone send a capture once between them', async (t) => {
  const at = await shop(t);
  const p = phone(at.url, t);
  p.line = 'down';
  p.save('Shopping:\nMilk', true);
  await p.desk.send();
  p.line = 'up';
  const other = phone(at.url, t);
  other.storage = p.storage;
  other.reload();
  await Promise.all([p.desk.send(), other.desk.send()]);
  assert.deepEqual(at.inbox(), ['Shopping.html']);
  assert.deepEqual([p.desk.waiting(), other.desk.waiting()], [0, 0]);
});

/** A phone holding a sent list, and the key it opens under. */
async function withList(at: Awaited<ReturnType<typeof shop>>, t: { after(fn: () => void): void }, text = 'Shopping:\nMilk\nBread\nTea'): Promise<{ p: Phone; key: string }> {
  const p = phone(at.url, t);
  p.save(text, true);
  await p.desk.send();
  return { p, key: p.desk.rows()[0].key };
}

test('a tick shows at once and changes only its own line on the server', async (t) => {
  const at = await shop(t);
  const { p, key } = await withList(at, t);
  const before = at.text('Shopping.html').split('\n');
  tap(p.desk, key, 1, true);
  assert.deepEqual(p.desk.open(key)!.page!.items.map((i) => i.on), [false, true, false], 'before the server has heard');
  assert.equal(p.desk.waiting(), 1);
  await p.desk.send();
  assert.equal(p.desk.waiting(), 0);
  const after = at.text('Shopping.html').split('\n');
  assert.deepEqual(after.filter((line, i) => line !== before[i]), ['<li><input type="checkbox" checked> Bread</li>']);
  tap(p.desk, key, 1, false);
  await p.desk.send();
  assert.equal(at.text('Shopping.html'), before.join('\n'), 'the second tap takes the first one back');
});

test('a tick made against old words lands on its item in the new ones, and keeps the rest', async (t) => {
  const at = await shop(t);
  const { p, key } = await withList(at, t);
  const theirs = at.text('Shopping.html').replace('<ul>\n', '<ul>\n<li><input type="checkbox"> Eggs</li>\n').replace('<body>', '<body>\n<p>For Sunday.</p>');
  await at.client.put('inbox/Shopping.html', theirs, { 'If-Match': String((await at.client.get('inbox/Shopping.html')).headers.etag) });
  tap(p.desk, key, 0, true);
  p.desk.add(key, 'Jam');
  await p.desk.send();
  assert.equal(at.text('Shopping.html'), theirs.replace('"> Milk', '" checked> Milk').replace('</ul>', '<li><input type="checkbox"> Jam</li>\n</ul>'));
  assert.deepEqual(items(p.desk.open(key)!.html), ['Eggs', '+Milk', 'Bread', 'Tea', 'Jam'], 'and the phone shows the new words');
});

test('a tap lands on the words that were tapped, or says that they are gone, whatever page has come since', async (t) => {
  const at = await shop(t);
  const { p, key } = await withList(at, t, 'Shopping:\nMilk\nMilk\nBread\nJam');
  const change = async (from: string, to: string) => {
    assert.equal((await at.client.put(key, at.text('Shopping.html').replace(from, () => to), { 'If-Match': String((await at.client.get(key)).headers.etag) })).status, 200);
    await p.desk.fetch(key);
  };
  // each tap is on the list as it was drawn at first
  await change('<ul>\n', '<ul>\n<li><input type="checkbox"> Eggs</li>\n');
  p.desk.tick(key, { text: 'Milk', nth: 1 }, true);
  await change('<li><input type="checkbox"> Bread</li>\n', '');
  p.desk.tick(key, { text: 'Jam', nth: 0 }, true);
  await p.desk.send();
  assert.deepEqual(items(at.text('Shopping.html')), ['Eggs', 'Milk', '+Milk', '+Jam']);
  assert.equal(p.notices.length, 0);
  p.desk.tick(key, { text: 'Bread', nth: 0 }, true);
  await p.desk.send();
  assert.deepEqual(items(at.text('Shopping.html')), ['Eggs', 'Milk', '+Milk', '+Jam']);
  assert.deepEqual(p.notices.map((n) => [n.kind, n.words]), [['missed', ['Bread']]]);
});

test('a new page read while a tick is sent is shown before the tick is sent again', async (t) => {
  const at = await shop(t);
  let drawn = '';
  const shown: string[] = [];
  const p = phone(at.url, t, { answer: (method) => { if (method === 'PUT') shown.push(drawn); return null; } });
  p.save('Shopping:\nMilk\nBread', true);
  await p.desk.send();
  const { key } = p.desk.rows()[0];
  p.changed = () => { drawn = items(p.desk.open(key)!.html).join(); };
  await at.client.put(key, at.text('Shopping.html').replace('Bread', 'Rye'), { 'If-Match': String((await at.client.get(key)).headers.etag) });
  tap(p.desk, key, 0, true);
  await p.desk.send();
  assert.deepEqual(shown, ['', '+Milk,Bread', '+Milk,Rye']);
});

test('ticks and items made with no reception are kept through a reload and all arrive, once each', async (t) => {
  const at = await shop(t);
  const { p, key } = await withList(at, t);
  p.line = 'down';
  tap(p.desk, key, 0, true);
  p.desk.add(key, 'Jam');
  p.desk.add(key, 'Jam');
  tap(p.desk, key, 3, true);
  tap(p.desk, key, 0, false);
  tap(p.desk, key, 0, true);
  await p.desk.send();
  p.reload();
  assert.deepEqual(items(p.desk.open(key)!.html), ['+Milk', 'Bread', 'Tea', '+Jam', 'Jam']);
  assert.equal(p.desk.waiting(), 4, 'a box tapped three times is one change');
  p.next = ['lost', 'lost'];
  p.line = 'up';
  await p.desk.send();
  await p.desk.send();
  await p.desk.send();
  assert.equal(p.desk.waiting(), 0);
  assert.deepEqual(items(at.text('Shopping.html')), ['+Milk', 'Bread', 'Tea', '+Jam', 'Jam']);
});

test('a list made, ticked and added to with no reception arrives as one file with all of it', async (t) => {
  const at = await shop(t);
  const p = phone(at.url, t);
  p.line = 'down';
  const id = p.save('Shopping:\nMilk\nBread', true);
  await p.desk.send();
  tap(p.desk, id, 0, true);
  p.desk.add(id, 'Tea');
  p.reload();
  assert.deepEqual(items(p.desk.open(id)!.html), ['+Milk', 'Bread', 'Tea']);
  assert.equal(p.desk.rows().length, 1);
  p.next = ['lost'];
  p.line = 'up';
  await p.desk.send();
  tap(p.desk, id, 1, true); // while the page still knows it by the phone's own name
  await p.desk.send();
  assert.deepEqual(at.inbox(), ['Shopping.html']);
  assert.deepEqual(items(at.text('Shopping.html')), ['+Milk', '+Bread', 'Tea']);
  assert.equal(p.desk.waiting(), 0);
  tap(p.desk, id, 1, false);
  assert.equal(p.desk.open(id)!.key, 'inbox/Shopping.html', 'and the old name still opens it');
  await p.desk.send();
  assert.deepEqual(items(at.text('Shopping.html')), ['+Milk', 'Bread', 'Tea']);
});

test('items added to a list that has gone, or that no longer reads as a list, are saved as a new one, and the page says so', async (t) => {
  const at = await shop(t);
  for (const [name, change] of [['Gone', null], ['Table', '<table><tr><td>rope</td></tr></table>']] as const) {
    const { p, key } = await withList(at, t, `${name}:\nrope\noil`);
    const etag = { 'If-Match': String((await at.client.get(key)).headers.etag) };
    if (change === null) await at.client.del(key, etag['If-Match'].slice(1, -1)); else await at.client.put(key, change, etag);
    tap(p.desk, key, 0, true);
    p.desk.add(key, 'nails');
    tap(p.desk, key, 2, true);
    await p.desk.send();
    await p.desk.send();
    const made = change === null ? `${name}.html` : `${name} 2.html`;
    assert.deepEqual(items(at.text(made)), ['+nails']);
    if (change !== null) assert.equal(at.text(`${name}.html`), change, 'the page itself is untouched');
    assert.equal(p.desk.waiting(), 0);
    assert.deepEqual(p.notices.map((n) => [n.kind, n.title, n.words]), [['gone', name, ['nails']]]);
  }
});

test('an item added to a list whose words the phone does not hold is kept and lands', async (t) => {
  const at = await shop(t);
  await at.client.put('inbox/Shopping.html', page('Shopping:\nMilk'), { 'If-None-Match': '*' });
  const p = phone(at.url, t);
  p.next = ['up', 'down'];
  await p.desk.refresh();
  const { key } = p.desk.rows()[0];
  assert.equal(p.desk.open(key), null, 'the page is known, its words are not');
  p.desk.add(key, 'Tea');
  p.desk.add('no such capture', 'Rope');
  p.reload();
  await p.desk.send();
  assert.deepEqual(items(at.text('Shopping.html')), ['Milk', 'Tea']);
  assert.deepEqual(items(at.text(at.inbox().find((name) => name !== 'Shopping.html')!)), ['Rope'], 'words with nowhere to go become a list');
  assert.equal(p.desk.waiting(), 0);
});

test('a capture that landed unanswered is listed once, and is settled as soon as the server is seen to answer', async (t) => {
  const at = await shop(t);
  const p = phone(at.url, t);
  const id = p.save('Shopping:\nMilk', true);
  p.line = 'lost';
  await p.desk.send();
  p.line = 'up';
  await p.desk.refresh();
  assert.deepEqual(p.desk.rows().map((r) => [r.title, r.waiting]), [['Shopping', true]]);
  p.reload();
  p.next = ['lost', 'up'];
  await p.desk.sync();
  assert.equal(p.desk.waits(id), false, 'without another 15 seconds');
  assert.deepEqual(at.inbox(), ['Shopping.html']);
});

test('a tick on an item another device removed is reported and changes nothing', async (t) => {
  const at = await shop(t);
  const { p, key } = await withList(at, t);
  const theirs = at.text('Shopping.html').replace('<li><input type="checkbox"> Milk</li>\n', '');
  await at.client.put(key, theirs, { 'If-Match': String((await at.client.get(key)).headers.etag) });
  tap(p.desk, key, 0, true);
  await p.desk.send();
  assert.equal(at.text('Shopping.html'), theirs);
  assert.equal(p.desk.waiting(), 0);
  assert.deepEqual(p.notices.map((n) => [n.kind, n.title, n.words]), [['missed', 'Shopping', ['Milk']]]);
});

test('a page with bytes that are not UTF-8 is never written back', async (t) => {
  const at = await shop(t);
  const bytes = Buffer.concat([Buffer.from(page('Old:\nrope').slice(0, -7)), Buffer.from([0x3c, 0x21, 0x2d, 0x2d, 0xe9, 0x2d, 0x2d, 0x3e]), Buffer.from('</ul>\n')]);
  await at.client.put('inbox/Old.html', bytes, { 'If-None-Match': '*' });
  const p = phone(at.url, t);
  await p.desk.refresh();
  assert.equal(p.desk.open('inbox/Old.html')!.page, null, 'so it is shown read-only');
  assert.deepEqual((await at.client.get('inbox/Old.html')).body, bytes);
});

test('what the server will not take stays on the phone, and does not hold up the rest', async (t) => {
  const at = await shop(t);
  const p = phone(at.url, t, { answer: (method, address) => (method === 'PUT' && address.includes('Bad') ? Response.json({ code: 'too_large', message: '' }, { status: 413 }) : null) });
  const bad = p.save('Bad');
  p.save('Good');
  await p.desk.send();
  assert.deepEqual(at.inbox(), ['Good.html']);
  assert.equal(p.desk.waits(bad), true);
  assert.deepEqual(p.desk.refused(), [{ title: 'Bad', code: 'too_large' }]);
  assert.match(p.desk.open(bad)!.html, /<p>Bad<\/p>/, 'its words can still be read');
  const failing = phone(at.url, t, { answer: (method, address) => (method === 'PUT' && address.includes('Bad') ? Response.json({ code: 'internal' }, { status: 500 }) : null) });
  failing.save('Bad');
  failing.save('Better');
  await failing.desk.send();
  assert.deepEqual(at.inbox(), ['Better.html', 'Good.html'], 'one file the server fails on is not the whole connection');
});

test('one entry that gets no answer does not hold up the rest, and a server that gives none to anything is asked no more', async (t) => {
  const at = await shop(t);
  const timedOut = () => { throw new DOMException('timed out', 'TimeoutError'); };
  const p = phone(at.url, t, { answer: (method, address) => (method === 'PUT' && address.includes('Slow') ? timedOut() : null) });
  const slow = p.save('Slow');
  p.save('Quick');
  await p.desk.send();
  assert.deepEqual(at.inbox(), ['Quick.html']);
  assert.equal(p.desk.waits(slow), true);
  assert.equal(p.desk.reached(), true);
  const away = phone(at.url, t, { answer: timedOut });
  away.save('One');
  away.save('Two');
  await away.desk.send();
  assert.deepEqual(away.asked, ['PUT /v1/files/inbox/One.html', 'GET /v1/state']);
  assert.equal(away.desk.reached(), false);
});

test('a phone that will not store a capture says so and queues nothing', async (t) => {
  const at = await shop(t);
  const p = phone(at.url, t);
  p.storage.room = 0;
  const capture = compose('Shopping:\nMilk', true, DAY)!;
  assert.equal(p.desk.keep(capture), null);
  assert.equal(p.desk.waiting(), 0);
  p.line = 'lost';
  assert.equal(await p.desk.sendNow(capture), false, 'no answer: the words must stay in the box');
  assert.equal(p.desk.waiting(), 0);
  p.line = 'up';
  assert.equal(await p.desk.sendNow(capture), true);
  assert.deepEqual(at.inbox(), ['Shopping.html'], 'and the second try is the same note');
  const key = p.desk.rows()[0].key;
  p.line = 'down';
  tap(p.desk, key, 0, true);
  assert.equal(p.desk.loose(), true, 'a tick it cannot store is held by the page, which must stay open');
  await p.desk.send();
  p.line = 'up';
  await p.desk.send();
  assert.deepEqual([p.desk.loose(), items(at.text('Shopping.html'))], [false, ['+Milk']]);
  assert.equal(await p.desk.sendNow(capture), true);
  assert.deepEqual(at.inbox(), ['Shopping 2.html', 'Shopping.html'], 'once a note is in, the same words are a new one');
});

test('kept copies of recent pages make room for new words', async (t) => {
  const at = await shop(t);
  const { p } = await withList(at, t);
  p.storage.room = [...p.storage.kept].reduce((n, [k, v]) => n + k.length + v.length, 0) + 40;
  p.line = 'down';
  assert.notEqual(p.save('Shopping:\nCandles', true), null);
});

test('what waits is tried again every 15 seconds, and once nothing waits nobody asks', async (t) => {
  const asked: string[] = [];
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const settle = () => new Promise((resolve) => { setImmediate(resolve); });
  let up = false;
  const p = phone('http://phone.test', t, { answer: (method) => { asked.push(method); return up ? Response.json(method === 'PUT' ? { version: 'v', seq: 1 } : { epoch: 'e', seq: 1, changes: [], more: false }) : Response.json({ code: 'internal' }, { status: 503 }); } });
  p.save('Milk');
  await p.desk.send();
  const first = asked.length;
  t.mock.timers.tick(14_999);
  await settle();
  assert.equal(asked.length, first, 'not before');
  for (let i = 0; i < 3; i++) {
    const before = asked.filter((m) => m === 'PUT').length;
    t.mock.timers.tick(15_000);
    for (let n = 0; n < 20; n++) await settle();
    assert.equal(asked.filter((m) => m === 'PUT').length, before + 1, `try ${i + 2}`);
  }
  up = true;
  t.mock.timers.tick(15_000);
  for (let n = 0; n < 20; n++) await settle();
  assert.equal(p.desk.waiting(), 0);
  const done = asked.length;
  t.mock.timers.tick(120_000);
  for (let n = 0; n < 20; n++) await settle();
  assert.equal(asked.length, done);
});
