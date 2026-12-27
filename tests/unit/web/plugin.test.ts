// Rule: a call a plugin makes in the phone's page gets the server's answer or an error in words the
// writer can use. A change whose answer was lost is asked about again under the same key, so it is
// made once; one that was refused is not sent again.
import assert from 'node:assert/strict';
import test from 'node:test';
import { SyncOffline, type JobAnswer, type OpResult } from '../../../src/store/sync/remote.ts';
import { pluginCalls } from '../../../src/web/plugin.ts';

type Answer = OpResult | Error;

function page(answers: Answer[], { opened = true, looks = [] as (JobAnswer | Error)[] } = {}) {
  const asked: string[] = [];
  const sent: { channel: string; payload: unknown; key?: string }[] = [];
  const waits: number[] = [];
  const addresses: string[] = [];
  let n = 0;
  const calls = pluginCalls({
    op: async (channel, payload, key) => {
      sent.push({ channel, payload, key });
      const answer = answers.shift();
      assert.ok(answer, 'asked more often than the test has answers for');
      if (answer instanceof Error) throw answer;
      return answer;
    },
    job: async (id) => {
      asked.push(id);
      const answer = looks.shift();
      assert.ok(answer, 'looked at the job more often than the test has answers for');
      if (answer instanceof Error) throw answer;
      return answer;
    },
    t: (text, vars = {}) => text.replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name])),
    newKey: () => `key-${++n}`,
    wait: async (ms) => { waits.push(ms); },
    openAddress: (href) => { addresses.push(href); return opened; },
  });
  return { ask: (channel: string, payload?: unknown) => calls.pluginInvoke('hoard', channel, payload), calls, sent, waits, addresses, asked };
}
const ok = (result: unknown): OpResult => ({ ok: true, result, seq: 1 });
const begun = (job: string): OpResult => ({ ok: true, result: null, seq: 1, job });
const lost = () => new SyncOffline('no answer');

test('the plugin is listed with files beside the page and gets what the server answered', async () => {
  const { ask, calls, sent } = page([ok([{ id: 'inbox/a.html' }])]);
  assert.deepEqual(calls.plugins.map((p) => [p.id, p.rendererUrl, p.styleUrl]), [['hoard', 'plugins/hoard/renderer.js', 'plugins/hoard/style.css']]);
  assert.deepEqual(await ask('pages.list'), [{ id: 'inbox/a.html' }]);
  assert.deepEqual(sent, [{ channel: 'pages.list', payload: undefined, key: 'key-1' }]);
});

test('a lost answer is asked for again under the same key, and the next call has a key of its own', async () => {
  const { ask, sent, waits } = page([lost(), lost(), ok({ html: '<p>1</p>' }), ok(null)]);
  assert.deepEqual(await ask('pages.edit', { page: 'inbox/a.html' }), { html: '<p>1</p>' });
  await ask('pages.edit', { page: 'inbox/b.html' });
  assert.deepEqual(sent.map((s) => s.key), ['key-1', 'key-1', 'key-1', 'key-2']);
  assert.equal(waits.length, 2);
});

test('a server that stays silent is said to be out of reach, after a few tries', async () => {
  const { ask, sent } = page([lost(), lost(), lost()]);
  await assert.rejects(ask('pages.edit', {}), { message: 'the server does not answer' });
  assert.equal(sent.length, 3);
});

test('a refusal is final and keeps the server\'s own words', async () => {
  const { ask, sent } = page([{ ok: false, status: 409, code: 'refused', message: 'There is a page called that.' }]);
  await assert.rejects(ask('pages.rename', {}), { message: 'There is a page called that.' });
  assert.equal(sent.length, 1);
});

test('a refusal that passes is waited out', async () => {
  const { ask, sent } = page([{ ok: false, status: 503, code: 'busy', message: 'busy' }, ok('done')]);
  assert.equal(await ask('pages.edit', {}), 'done');
  assert.deepEqual(sent.map((s) => s.key), ['key-1', 'key-1']);
});

test('work the server goes on with is looked at until it ends, through a lost connection, and never started again', async () => {
  const { ask, sent, asked } = page([lost(), begun('j1')], { looks: [{ state: 'running' }, lost(), lost(), lost(), lost(), { state: 'done', result: { said: 'done' } }] });
  assert.deepEqual(await ask('ripple.run', { tell: true }), { said: 'done' });
  assert.deepEqual(sent.map((s) => s.key), ['key-1', 'key-1']);
  assert.deepEqual(asked, Array(6).fill('j1'));
});

test('work that fails, or that the server was stopped in, says why in the server\'s words', async () => {
  for (const state of ['failed', 'interrupted'] as const) {
    const { ask } = page([begun('j1')], { looks: [{ state, error: { message: 'the server stopped' } }] });
    await assert.rejects(ask('ripple.run'), { message: 'the server stopped' });
  }
});

test('a comment pressed again after its answers were lost is the same comment, and one after an answer is another', async () => {
  const lose = [lost(), lost(), lost()];
  const { ask, sent } = page([...lose, ok('made'), ok('made')]);
  const say = (body: string) => ask('marks.add', { page: 'inbox/a.html', body });
  await assert.rejects(say('Which?'));
  assert.equal(await say('Which?'), 'made');
  await say('Which?');
  assert.deepEqual(sent.map((s) => s.key), ['key-1', 'key-1', 'key-1', 'key-1', 'key-2']);
});

test('a change of a page asked for again is a change of its own, as the page may have been changed back since', async () => {
  for (const channel of ['pages.edit', 'pages.create', 'pages.rename']) {
    const { ask, sent } = page([lost(), lost(), lost(), ok('done')]);
    await assert.rejects(ask(channel, { id: 'lore/a.html' }));
    await ask(channel, { id: 'lore/a.html' });
    assert.deepEqual(sent.map((s) => s.key), ['key-1', 'key-1', 'key-1', 'key-2'], channel);
  }
});

test('what only the desktop does is answered here and never sent', async () => {
  const { ask, sent, addresses } = page([]);
  assert.equal(await ask('vault'), await ask('vault'));
  await ask('link.open', { href: 'https://example.invalid/a' });
  assert.deepEqual(addresses, ['https://example.invalid/a']);
  await assert.rejects(ask('link.open', { href: 'javascript:alert(1)' }), /not a web or email address/);
  for (const channel of ['git.keep-history', 'wiki.import', 'ripple.folder', 'search.query']) await assert.rejects(ask(channel), { message: 'that is done in Neohoard on your computer' }, channel);
  assert.deepEqual(addresses, ['https://example.invalid/a']);
  assert.deepEqual(sent, []);
});

test('a browser that will not open a page says so', async () => {
  const { ask } = page([], { opened: false });
  await assert.rejects(ask('link.open', { href: 'https://example.invalid/a' }), /this browser stopped it/);
});
