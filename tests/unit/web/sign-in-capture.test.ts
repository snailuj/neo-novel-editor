// Quick note while a check is due, against the real server. Rules: a new note is saved with no check, once, whatever
// answers were lost and whatever its name meets there. A tick or an added item waits for the check, keeps no note back,
// and is then there once. What the server keeps to itself is not asked for.
import assert from 'node:assert/strict';
import test from 'node:test';
import { blobId } from '../../../src/store/sync/blob.ts';
import { readCapture } from '../../../src/web/capture-read.ts';
import { phone, shop, tap, type Phone } from './capture-support.ts';

/** The page a waiting note is going to be. */
const written = (p: Phone, id: string): string => [...p.storage.kept.values()].map((text) => JSON.parse(text)).find((entry) => entry.id === id).html;
const items = (html: string) => readCapture(html)!.items.map((i) => (i.on ? '+' : '') + i.text);

test('a new note goes in while a tick that was made before it waits, and the tick goes once after the check', async (t) => {
  const at = await shop(t);
  const p = phone(at.url, t);
  p.save('Shopping:\nMilk\nBread', true);
  await p.desk.sync();
  tap(p.desk, 'inbox/Shopping.html', 0, true);
  p.locked = true;
  p.asked.length = 0;
  const id = p.save('A thought');
  const other = p.save('Another');
  await p.desk.sync();
  assert.deepEqual([p.desk.waits(id), p.desk.waits(other), p.desk.waiting()], [false, false, 1]);
  assert.deepEqual(at.inbox(), ['A thought.html', 'Another.html', 'Shopping.html']);
  assert.deepEqual(items(at.text('Shopping.html')), ['Milk', 'Bread']);
  assert.deepEqual([...new Set(p.asked.map((one) => one.split(' ')[0]))], ['PUT'], 'nothing is asked that would be refused');
  p.locked = false;
  await p.desk.sync();
  assert.deepEqual([p.desk.waiting(), items(at.text('Shopping.html'))], [0, ['+Milk', 'Bread']]);
});

test('a note whose answer was lost is known for its own by its version, with no look at the inbox', async (t) => {
  const at = await shop(t);
  const p = phone(at.url, t);
  p.locked = true;
  const id = p.save('A thought');
  p.line = 'lost';
  await p.desk.send();
  await p.desk.send();
  p.reload();
  p.line = 'up';
  assert.equal(p.desk.waits(id), true);
  await p.desk.send();
  assert.equal(p.desk.waits(id), false);
  assert.deepEqual(at.inbox(), ['A thought.html']);
});

test('told only that the name is taken by these very bytes, a note is in, and is not sent on to a second name', async (t) => {
  const at = await shop(t);
  let version = '';
  const p: Phone = phone(at.url, t, { answer: (method) => (method === 'PUT' && p.asked.length === 1 ? Response.json({ code: 'stale', message: 'taken', version }, { status: 412 }) : null) });
  p.locked = true;
  const id = p.save('A thought');
  version = blobId(new TextEncoder().encode(written(p, id)));
  await p.desk.send();
  assert.deepEqual([p.desk.waits(id), p.asked], [false, ['PUT /v1/files/inbox/A thought.html']]);
});

test('a name another note has is passed over for the next, and the other note is left alone', async (t) => {
  const at = await shop(t);
  await at.client.put('inbox/A thought.html', 'mine', { 'If-None-Match': '*' });
  const p = phone(at.url, t);
  p.locked = true;
  p.save('A thought');
  await p.desk.send();
  assert.deepEqual([at.inbox(), at.text('A thought.html'), p.desk.waiting()], [['A thought 2.html', 'A thought.html'], 'mine', 0]);
});

test('a note that landed unanswered and was changed elsewhere waits for the check to be told from another\'s, and keeps none back', async (t) => {
  const at = await shop(t);
  const p = phone(at.url, t);
  p.locked = true;
  const id = p.save('A thought');
  p.line = 'down'; // as the phone saw it; the server had it, and was started again since
  await p.desk.send();
  p.line = 'up';
  const edited = written(p, id).replace('A thought</p>', 'A better thought</p>');
  await at.client.put('inbox/A thought.html', edited, { 'If-None-Match': '*' });
  const later = p.save('Later');
  await p.desk.send();
  assert.deepEqual([p.desk.waits(id), p.desk.waits(later)], [true, false]);
  p.locked = false;
  await p.desk.sync();
  assert.deepEqual([p.desk.waiting(), at.inbox(), at.text('A thought.html')], [0, ['A thought.html', 'Later.html'], edited]);
});

test('a new note too long, or one too many, for the server to take before the check waits for the check, and is no refusal', async (t) => {
  for (const [status, code] of [[413, 'too_large'], [429, 'too_many']] as const) {
    const at = await shop(t);
    const p: Phone = phone(at.url, t, { answer: (method) => (method === 'PUT' && p.locked ? Response.json({ code, message: 'sign in first' }, { status }) : null) });
    p.locked = true;
    p.save('A thought');
    assert.equal(p.desk.needsCheck(), false, 'not asked yet');
    await p.desk.sync();
    assert.deepEqual([p.desk.needsCheck(), p.desk.refused(), p.desk.waiting(), at.inbox()], [true, [], 1, []], code);
    p.line = 'down';
    await p.desk.sync();
    assert.equal(p.desk.needsCheck(), false, 'with no answer it is the server that is waited for');
    p.line = 'up';
    await p.desk.sync();
    assert.equal(p.desk.needsCheck(), true);
    p.locked = false;
    await p.desk.sync();
    assert.deepEqual([p.desk.needsCheck(), p.desk.waiting(), at.inbox()], [false, 0, ['A thought.html']], code);
  }
});

test('one the server takes from nobody is refused with or without a check', async (t) => {
  const at = await shop(t);
  const p: Phone = phone(at.url, t, { answer: (method) => (method === 'PUT' ? Response.json({ code: 'too_large', message: 'too long' }, { status: 413 }) : null) });
  p.save('A thought');
  await p.desk.sync();
  assert.deepEqual([p.desk.needsCheck(), p.desk.refused()], [false, [{ title: 'A thought', code: 'too_large' }]]);
});
