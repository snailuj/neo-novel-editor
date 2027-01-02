// What the Devices screen says (src/web/devices-words.ts): each view and each thing that can go wrong reads differently
// and says what to do next, removing says what it does, and a new device is news once (src/web/devices-seen.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import { createSeen, SEEN_KEY } from '../../../src/web/devices-seen.ts';
import type { Device, Now, Problem } from '../../../src/web/devices-state.ts';
import { aboutDevice, newsLine, viewWords, waitWords } from '../../../src/web/devices-words.ts';

const t = (text: string, vars: Record<string, string> = {}) => text.replace(/\{(\w+)\}/g, (_, key) => vars[key]!);
const device = (id: string, more: Partial<Device> = {}): Device => ({ id, name: `Name of ${id}`, kind: 'passkey', addedAt: '2027-01-03T10:00:00.000Z', this: false, ...more });
const laptop = device('laptop', { this: true });
const phone = device('phone', { addedFrom: 'Name of laptop', addedFromId: 'laptop' });
const tablet = device('tablet', { addedFrom: 'Name of phone', addedFromId: 'phone' });
const now = (more: Partial<Now>): Now => ({ at: 'list', busy: null, problem: null, done: null, devices: [laptop, phone, tablet], unreadable: 0, code: null, target: null, waits: [], ...more });
const code = { code: 'ABCDE-FGHJK', minutes: 10, address: null };
const PROBLEMS: Problem[] = ['stopped', 'refused', 'no-answer', 'fault', 'locked', 'no-lock'];
const VIEWS: Now[] = [
  now({ at: 'loading' }), ...(['no-answer', 'locked', 'fault'] as const).map((problem) => now({ at: 'unread', problem })),
  ...[null, 'put-away' as const, ...PROBLEMS].map((problem) => now({ problem })), now({ busy: 'asking' }), now({ unreadable: 2 }),
  ...(['added', 'removed', 'gone'] as const).map((what) => now({ done: { what, name: 'Name' } })),
  now({ at: 'code', code }), now({ at: 'spent' }), now({ at: 'spent', busy: 'asking' }), now({ at: 'spent', problem: 'stopped' }),
  ...[laptop, phone, tablet].flatMap((target) => [null, ...PROBLEMS].map((problem) => now({ at: 'sure', target, problem }))),
  now({ at: 'sure', target: laptop, busy: 'sending' }), now({ at: 'sure', target: laptop, busy: 'asking' }), now({ at: 'waits', target: laptop, waits: ['books'] }),
];

test('every view reads differently, has a way out, and what went wrong says what to do next', () => {
  const said = VIEWS.map((view) => ({ view, words: viewWords(t, view) }));
  assert.equal(new Set(said.map(({ words }) => JSON.stringify(words))).size, VIEWS.length);
  for (const { view, words } of said) {
    const line = Object.values(words).flat().join(' ');
    assert.ok(words.heading && words.leave, view.at);
    assert.equal(words.wrong === '', view.problem === null);
    if (words.wrong) assert.match(words.wrong, /try again|for a new one/, words.wrong);
    assert.doesNotMatch(line, /[\u2013\u2014{}]|undefined|ceremony|session|token|WebAuthn|delete/i, line);
  }
});

test('the question names the devices that one added, by its id, and no others', () => {
  const twin = device('twin', { name: phone.name });
  const say = (target: Device) => viewWords(t, now({ at: 'sure', target, devices: [laptop, phone, tablet, twin] })).lines.join(' ');
  assert.match(say(phone), /Name of tablet/);
  assert.doesNotMatch(say(twin), /Name of tablet/, 'a name can be that of two');
  assert.doesNotMatch(say(tablet), /Added from it/);
});

test('removing the last passkey says that only the computer can let any device back in, and removing another does not', () => {
  const say = (devices: Device[]) => viewWords(t, now({ at: 'sure', target: laptop, devices })).lines.join(' ');
  assert.match(say([laptop, device('desk', { kind: 'app' })]), /only the computer with your library/);
  assert.doesNotMatch(say([laptop, phone]), /only the computer/);
});

test('a device is told of with the day it was added, where from, and the year where that is another', () => {
  const day = new Date('2027-01-04T10:00:00Z');
  assert.equal(aboutDevice(t, laptop, 'en', day), 'This device. Added 3 January');
  assert.equal(aboutDevice(t, phone, 'en', day), 'Added 3 January from Name of laptop');
  assert.equal(aboutDevice(t, device('old', { addedAt: '2026-06-03T10:00:00Z' }), 'en', day), 'Added 3 June 2026');
  assert.equal(aboutDevice(t, device('old'), 'fr', day), 'Added 3 janvier');
});

test('each place where words wait says what to do there', () => {
  const all = (['books', 'notes', 'quick', 'tray', 'unreadable'] as const).map((where) => waitWords(t, where));
  assert.equal(new Set(all.map(({ text }) => text)).size, 5);
  assert.deepEqual(all.flatMap(({ page }) => (page ? [page.address] : [])), ['/capture', '/waiting']);
});

test('a device added elsewhere is news till it is seen; the first list, this device and those seen are not', () => {
  const held = new Map<string, string>();
  const storage = { getItem: (key: string) => held.get(key) ?? null, setItem: (key: string, value: string) => { held.set(key, value); } };
  const names = (devices: Device[]) => createSeen(storage).news(devices).map(({ id }) => id);
  assert.deepEqual(names([phone, laptop]), [], 'the first time');
  assert.deepEqual(names([phone, laptop]), []);
  assert.deepEqual([names([phone, laptop, tablet]), names([phone, laptop, tablet])], [['tablet'], ['tablet']], 'until it is seen');
  createSeen(storage).saw([tablet]);
  assert.deepEqual(names([phone, laptop, tablet]), []);
  assert.deepEqual(names([phone, device('again', { this: true })]), []);
  held.set(SEEN_KEY, '{');
  assert.deepEqual(names([phone]), [], 'what cannot be read is a first time');
  assert.equal(newsLine(t, tablet), 'A device was added: Name of tablet, from Name of phone.');
  assert.equal(newsLine(t, laptop), 'A device was added: Name of laptop.');
});

test('with no storage nothing is news, and nothing fails', () => {
  assert.deepEqual([createSeen(null).news([phone]), createSeen({ getItem: () => null, setItem: () => { throw new Error('full'); } }).news([phone])], [[], []]);
});
