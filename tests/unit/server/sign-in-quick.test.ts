// Quick note's own queue against the real limits: what the server will not take without a check, or
// not yet, stays on the phone and goes later, once.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createRemote } from '../../../src/store/sync/remote.ts';
import { compose } from '../../../src/web/capture-page.ts';
import { createDesk } from '../../../src/web/capture-desk.ts';
import { createStore } from '../../../src/web/capture-store.ts';
import { appDevice, passkeyDevice } from '../../support/sign-in.ts';
import { PhoneStorage } from '../web/capture-support.ts';
import { startServer, tempHoard } from './support.ts';

const DAY = new Date(2027, 0, 2, 22, 47);

/** An added phone's queue. `checked` stands for a live session, which an app's token has too. */
async function phone(t: Parameters<typeof tempHoard>[0]) {
  const hoard = tempHoard(t);
  const clock = { at: Date.parse('2027-01-02T10:00:00Z') };
  const { client } = await startServer(t, hoard, { signIn: { now: () => clock.at } });
  const device = await passkeyDevice(hoard.state);
  const app = await appDevice(hoard.state);
  const at = { checked: false };
  const signed: typeof fetch = (input, init) => fetch(input, { ...init, headers: { ...init?.headers as Record<string, string>, ...(at.checked ? app.headers : { Cookie: device.cookie }) } });
  const log = () => {};
  const remote = createRemote({ url: client.url, device: 'phone', fetch: signed });
  const desk = createDesk({ remote, store: createStore(new PhoneStorage(), log), log, now: () => DAY, unlocked: () => at.checked });
  t.after(() => desk.close());
  const inbox = () => { try { return readdirSync(path.join(hoard.repo, 'library', 'inbox')).sort(); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; } };
  return { at, clock, remote, desk, inbox, keep: (text: string) => desk.keep(compose(text, false, DAY)!)! };
}

test('a note too long to send without a check waits, is not called refused while locked, and goes after the check', async (t) => {
  const p = await phone(t);
  const id = p.keep(`Long one\n${'words '.repeat(200_000)}`);
  await p.desk.send();
  assert.deepEqual([p.desk.waits(id), p.desk.refused().map((r) => r.code), p.inbox()], [true, [], []]);
  p.at.checked = true;
  await p.desk.send();
  assert.deepEqual([p.desk.waits(id), p.desk.refused(), p.inbox()], [false, [], ['Long one.html']]);
});

test('a note past the hour\'s count waits with no refusal said, and goes by itself when there is room, once', async (t) => {
  const p = await phone(t);
  for (let i = 0; i < 200; i += 1) assert.equal((await p.remote.put(`inbox/n${i}.html`, new TextEncoder().encode(`n${i}`), null)).ok, true);
  const id = p.keep('One more');
  await p.desk.send();
  assert.deepEqual([p.desk.waits(id), p.desk.refused(), p.desk.reached()], [true, [], false]);
  assert.equal(p.inbox().length, 200);
  p.clock.at += 60 * 60_000;
  await p.desk.send();
  await p.desk.send();
  assert.deepEqual([p.desk.waits(id), p.inbox().filter((name) => name.startsWith('One more'))], [false, ['One more.html']]);
});
