// Rules for the Devices screen (the table in src/web/devices-state.ts): a change is made only after a check of its own, a
// prompt that fails changes nothing, a code is never shown from under the cover, and No-Words-Lost: this device is not
// removed while words typed here have yet to reach the library.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createDevices, type Device, type DevicesOptions } from '../../../src/web/devices-state.ts';
import type { Where } from '../../../src/web/kept-here.ts';
import type { Answer } from '../../../src/web/sign-in-ask.ts';

const MINUTE = 60_000;
const settled = async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => { setImmediate(resolve); }); };
const device = (id: string, more: Partial<Device> = {}): Device => ({ id, name: `Name of ${id}`, kind: 'passkey', addedAt: '2027-01-03T10:00:00.000Z', this: false, ...more });
const ok = (body: object): Answer => ({ status: 200, body: body as Record<string, unknown> });
const no = (status: number, code: string): Answer => ({ status, body: { code } });

/** The screen of `laptop`, which added `phone`, with a server whose every answer a test can change. */
function screen(more: Partial<DevicesOptions> = {}) {
  let now = 1_000_000;
  let timers: { at: number; act(): void }[] = [];
  const s = {
    devices: [device('laptop', { this: true }), device('phone', { addedFrom: 'Name of laptop', addedFromId: 'laptop' }), device('tablet', { addedFrom: 'Name of phone', addedFromId: 'phone' })],
    /** By route: what is answered in place of the server's own. */
    answers: {} as Record<string, Answer | null | undefined>,
    asked: [] as string[],
    /** The device its last ceremony would remove. */
    target: '',
    finger: 'yes' as 'yes' | 'NotAllowedError' | 'ConstraintError',
    left: [] as Where[], leftLater: [] as Where[],
    off: false, gone: 0, log: [] as string[], saw: [] as string[][],
    /** By route: what its answer waits for, once it is done. */
    holds: {} as Record<string, Promise<void>>,
    async pass(ms: number) {
      const end = now + ms;
      for (;;) {
        const next = timers.filter((one) => one.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        timers = timers.filter((one) => one !== next);
        now = Math.max(now, next.at);
        next.act();
        await settled();
      }
      now = end;
    },
  };
  function answer(route: string, body?: Record<string, unknown>): Answer {
    if (!body) return ok({ devices: s.devices, unreadable: 0 });
    if (route.endsWith('/options')) {
      if (route === '/remove/options' && !s.devices.some(({ id }) => id === body.id)) return no(404, 'no_device');
      s.target = String(body.id ?? '');
      return ok({ ceremony: route, options: { challenge: route } });
    }
    if (route === '/code') return ok({ code: 'ABCDE-FGHJK', minutes: 10, address: 'https://host.example.ts.net' });
    s.devices = s.devices.filter(({ id }) => id !== s.target);
    return ok({ removed: s.target });
  }
  const devices = createDevices({
    async ask(route, body) {
      s.asked.push(`${body ? 'POST' : 'GET'} ${route}`);
      await new Promise((resolve) => { setImmediate(resolve); });
      const given = s.answers[route] === undefined ? answer(route, body as Record<string, unknown>) : s.answers[route]!;
      await s.holds[route];
      return given;
    },
    async press() {
      s.log.push('press');
      if (s.finger !== 'yes') throw Object.assign(new Error('no'), { name: s.finger });
      return { id: 'key' };
    },
    async send() { s.log.push('send'); return s.left; },
    waits() { s.log.push('look'); return s.leftLater; },
    isOff: async () => s.off, gone() { s.gone++; }, saw(seen) { s.saw.push(seen.map(({ id }) => id)); },
    clock: () => now,
    later(act, ms) { const timer = { at: now + ms, act }; timers.push(timer); return () => { timers = timers.filter((one) => one !== timer); }; },
    changed() {}, ...more,
  });
  return Object.assign(s, { ui: devices, ids: () => devices.now.devices.map(({ id }) => id) });
}
async function listed(more?: Partial<DevicesOptions>) {
  const s = screen(more);
  await s.ui.open();
  assert.equal(s.ui.now.at, 'list');
  s.asked.length = s.log.length = 0;
  return s;
}
const at = ({ ui: { now } }: { ui: { now: { at: string; busy: unknown; problem: unknown } } }) => [now.at, now.busy, now.problem];

test('opening looks for the list and shows it, and a list that does not come can be asked for again', async () => {
  const s = screen();
  s.answers[''] = null;
  const opening = s.ui.open();
  assert.deepEqual(at(s), ['loading', null, null]);
  await opening;
  assert.deepEqual([at(s), s.saw], [['unread', null, 'no-answer'], []]);
  s.answers[''] = undefined;
  await s.ui.again();
  assert.deepEqual([at(s), s.ids(), s.saw], [['list', null, null], ['laptop', 'phone', 'tablet'], [['laptop', 'phone', 'tablet']]]);
  await s.ui.open();
  assert.equal(s.asked.length, 2, 'a second open asks for nothing');
});

test('Add a device: a check, then the code with its address, and the device added with it ends the view by name', async () => {
  const s = await listed();
  await s.ui.add();
  assert.deepEqual([at(s), s.ui.now.code, s.log], [['code', null, null], { code: 'ABCDE-FGHJK', minutes: 10, address: 'https://host.example.ts.net' }, ['press']]);
  s.devices = [...s.devices, device('other', { addedFromId: 'phone' })];
  await s.pass(4_000);
  assert.equal(s.ui.now.at, 'code', 'the twin: one that another device added has not used this code');
  s.devices = [...s.devices, device('new', { addedFromId: 'laptop' })];
  await s.pass(3_000);
  assert.deepEqual([at(s), s.ui.now.done, s.ui.now.code], [['list', null, null], { what: 'added', name: 'Name of new' }, null]);
  assert.deepEqual(s.saw.at(-1), ['laptop', 'phone', 'tablet', 'other', 'new'], 'and is seen already');
  s.asked.length = 0;
  await s.pass(MINUTE);
  assert.deepEqual(s.asked, [], 'the list is looked at only while a code shows');
});

test('a device added with an earlier code is not taken for one added with this', async () => {
  const s = await listed();
  s.devices = [...s.devices, device('late', { addedFromId: 'laptop' })];
  await s.ui.add();
  await s.pass(10_000);
  assert.equal(s.ui.now.at, 'code');
});

test('a code whose time is up is taken away and a new one offered; one used in its last seconds still counts', async () => {
  for (const used of [false, true]) {
    const s = await listed();
    await s.ui.add();
    await s.pass(10 * MINUTE - 1_000);
    assert.equal(s.ui.now.at, 'code');
    if (used) s.devices = [...s.devices, device('new', { addedFromId: 'laptop' })];
    await s.pass(1_000);
    assert.deepEqual([s.ui.now.at, s.ui.now.code], [used ? 'list' : 'spent', null]);
    if (used) continue;
    await s.ui.add();
    assert.equal(s.ui.now.at, 'code', 'a new one');
  }
});

test('looks that get no answer leave the code where it is', async () => {
  const s = await listed();
  await s.ui.add();
  s.answers[''] = null;
  await s.pass(9 * MINUTE);
  assert.deepEqual(at(s), ['code', null, null]);
  await s.pass(MINUTE);
  assert.equal(s.ui.now.at, 'spent');
});

/** What may go wrong with a change, and what is said of it. */
const FAILS: [name: string, set: (s: ReturnType<typeof screen>, route: string) => void, problem: string][] = [
  ['the prompt cancelled', (s) => { s.finger = 'NotAllowedError'; }, 'stopped'],
  ['no screen lock', (s) => { s.finger = 'ConstraintError'; }, 'no-lock'],
  ['the check refused', (s, route) => { s.answers[route] = no(403, 'check_failed'); }, 'refused'],
  ['the session over', (s, route) => { s.answers[route] = no(401, 'sign_in'); }, 'locked'],
  ['a fault', (s, route) => { s.answers[route] = no(500, 'internal'); }, 'fault'],
  ['no answer to the first question', (s, route) => { s.answers[`${route}/options`] = null; }, 'no-answer'],
  ['no answer to the last', (s, route) => { s.answers[route] = null; }, 'no-answer'],
];
/** Each change, from the view it is asked for in. */
const CHANGES: [view: string, route: string, go: (s: ReturnType<typeof screen>) => void, press: (s: ReturnType<typeof screen>) => Promise<void>, after: string][] = [
  ['list', '/code', () => {}, (s) => s.ui.add(), 'code'],
  ['sure', '/remove', (s) => { s.ui.ask('phone'); }, (s) => s.ui.remove(), 'list'],
  ['sure', '/remove', (s) => { s.ui.ask('laptop'); }, (s) => s.ui.remove(), 'closed'],
];

test('a change that fails leaves the same view with what went wrong, changes nothing, and the same button then works', async () => {
  for (const [view, route, go, press, after] of CHANGES) {
    for (const [name, fail, problem] of FAILS) {
      const s = await listed();
      go(s);
      const target = s.ui.now.target;
      fail(s, route);
      await press(s);
      assert.deepEqual([at(s), s.ui.now.target, s.gone], [[view, null, problem], target, 0], `${route} ${name}`);
      assert.equal(s.ids().length, 3);
      Object.assign(s, { finger: 'yes', answers: {} });
      await press(s);
      assert.equal(s.ui.now.at, after, `the twin of ${route} ${name}`);
    }
  }
});

test('while one change is under way no press starts another, in any view', async () => {
  for (const [, , go, press] of CHANGES) {
    const s = await listed();
    go(s);
    const first = press(s);
    assert.ok(s.ui.now.busy);
    await Promise.all([press(s), s.ui.add(), s.ui.remove(), Promise.resolve(s.ui.ask('tablet'))]);
    await first;
    assert.equal(s.log.filter((one) => one === 'press').length, 1);
  }
});

test('Remove asks first, and of another device then takes that one off and says so', async () => {
  const s = await listed();
  s.ui.ask('phone');
  assert.deepEqual([at(s), s.ui.now.target?.id, s.asked], [['sure', null, null], 'phone', []]);
  s.ui.back();
  assert.deepEqual([at(s), s.asked], [['list', null, null], []], 'the twin: nothing was asked of the server');
  s.ui.ask('phone');
  await s.ui.remove();
  assert.deepEqual([at(s), s.ids(), s.ui.now.done, s.gone], [['list', null, null], ['laptop', 'tablet'], { what: 'removed', name: 'Name of phone' }, 0]);
  assert.deepEqual(s.log, ['press'], 'and words typed here have no part in it');
});

test('a device that went meanwhile is said to have gone, and an answer lost on its way is looked up', async () => {
  const s = await listed();
  s.ui.ask('phone');
  s.devices = s.devices.filter(({ id }) => id !== 'phone');
  await s.ui.remove();
  assert.deepEqual([at(s), s.ids(), s.ui.now.done], [['list', null, null], ['laptop', 'tablet'], { what: 'gone', name: 'Name of phone' }]);
  const lost = await listed();
  lost.ui.ask('phone');
  lost.answers['/remove'] = null;
  lost.devices = lost.devices.filter(({ id }) => id !== 'phone');
  lost.answers['/remove/options'] = ok({ ceremony: 'c', options: {} });
  await lost.ui.remove();
  assert.deepEqual([lost.ui.now.at, lost.ids(), lost.ui.now.done?.what], ['list', ['laptop', 'tablet'], 'removed']);
});

test('No-Words-Lost: this device is removed only once its words have gone, before the passkey and again after it', async () => {
  const s = await listed();
  s.ui.ask('laptop');
  s.left = ['books', 'tray'];
  const removing = s.ui.remove();
  assert.deepEqual(at(s), ['sure', 'sending', null]);
  await removing;
  assert.deepEqual([at(s), s.ui.now.waits, s.asked, s.log, s.gone], [['waits', null, null], ['books', 'tray'], [], ['send'], 0], 'nobody is asked for a finger');

  s.left = [];
  s.leftLater = ['quick'];
  await s.ui.remove();
  assert.deepEqual([at(s), s.ui.now.waits, s.gone], [['waits', null, null], ['quick'], 0], 'typed while the passkey was asked for');
  assert.deepEqual([s.asked, s.log], [['POST /remove/options'], ['send', 'send', 'press', 'look']], 'and the server was not asked to remove it');
  assert.equal(s.devices.length, 3);

  s.leftLater = [];
  await s.ui.remove();
  assert.deepEqual([s.ui.now.at, s.gone, s.devices.map(({ id }) => id)], ['closed', 1, ['phone', 'tablet']], 'the twin: with none waiting it is');
});

test('an answer to this device\'s own removal that is lost is looked up, and only a server without the device locks the page', async () => {
  for (const off of [true, false]) {
    const s = await listed();
    s.ui.ask('laptop');
    Object.assign(s, { off, answers: { '/remove': null } });
    await s.ui.remove();
    assert.deepEqual([s.ui.now.at, s.ui.now.problem, s.gone], off ? ['closed', null, 1] : ['sure', 'no-answer', 0]);
  }
});

test('back and close call off what the server was not asked for yet, and an answer that comes late changes no other view', async () => {
  for (const leave of ['back', 'close'] as const) {
    for (const id of ['phone', 'laptop']) {
      let press = () => {};
      const s = await listed({ press: () => new Promise((resolve) => { press = () => resolve({}); }) });
      s.ui.ask(id);
      const removing = s.ui.remove();
      await settled();
      s.ui[leave]();
      const left = s.ui.now.at;
      press();
      await removing;
      assert.deepEqual([s.ui.now.at, s.devices.length, s.gone, s.ui.now.done], [left, 3, 0, null], `${leave} ${id}`);
    }
  }
  const s = await listed();
  const adding = s.ui.add();
  s.ui.close();
  await adding;
  assert.equal(s.ui.now.at, 'closed', 'a code that comes after is not shown');
  await s.ui.open();
  assert.equal(s.ui.now.at, 'list', 'and it opens as new');
});

test('closing once the server was asked to remove this device still locks the page, and of another device says nothing', async () => {
  for (const [id, gone] of [['laptop', 1], ['phone', 0]] as const) {
    const s = await listed();
    let answer = () => {};
    s.holds['/remove'] = new Promise((resolve) => { answer = resolve; });
    s.ui.ask(id);
    const removing = s.ui.remove();
    await settled();
    assert.equal(s.devices.length, 2, 'the case is one: it is done at the server');
    s.ui.close();
    answer();
    await removing;
    assert.deepEqual([s.gone, s.ui.now.at], [gone, 'closed']);
  }
});

test('the cover puts a code away, also one that comes while it is up, and gives every other view back as it was', async () => {
  const s = await listed();
  await s.ui.add();
  s.ui.covered();
  assert.deepEqual([at(s), s.ui.now.code], [['list', null, 'put-away'], null]);
  await s.ui.uncovered();
  assert.deepEqual(at(s), ['list', null, 'put-away'], 'still there to read');

  const late = await listed();
  const adding = late.ui.add();
  late.ui.covered();
  await adding;
  assert.deepEqual([at(late), late.ui.now.code], [['list', null, 'put-away'], null]);

  const asked = await listed();
  asked.ui.ask('phone');
  const { now } = asked.ui;
  asked.ui.covered();
  await asked.ui.uncovered();
  assert.equal(asked.ui.now, now);
});

test('a page open again reads its list again, and a list that the cover cut off', async () => {
  const s = await listed();
  s.ui.covered();
  s.devices = s.devices.slice(0, 2);
  await s.ui.uncovered();
  assert.deepEqual(s.ids(), ['laptop', 'phone']);
  const cut = screen();
  cut.answers[''] = no(401, 'sign_in');
  await cut.ui.open();
  cut.ui.covered();
  cut.answers = {};
  await cut.ui.uncovered();
  assert.equal(cut.ui.now.at, 'list');
});

test('a press in a view that has no such button does nothing', async () => {
  const s = screen();
  const all = () => Promise.all([s.ui.add(), s.ui.remove(), s.ui.again(), Promise.resolve(s.ui.ask('phone')), Promise.resolve(s.ui.back()), Promise.resolve(s.ui.covered())]);
  await all();
  assert.deepEqual([at(s), s.asked, s.log], [['closed', null, null], [], []]);
  await s.ui.open();
  s.ui.ask('nobody');
  assert.equal(s.ui.now.at, 'list');
  await s.ui.remove();
  assert.deepEqual(s.log, []);
});
