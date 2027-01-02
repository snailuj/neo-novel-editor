// Rule Printing-Starts-One-Browser-And-Ends-It: whatever a print job asks and however its browser
// behaves, the server starts only the browser it found, with switches no request has a say in; the
// job ends in a state the page can tell; and the browser and its profile are gone afterwards.
// Nothing else on the computer is ended. The browsers here are stand-ins that misbehave; a real one
// is in print-browser.test.ts.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import { createServer } from '../../../server/http.ts';
import { browserPlaces, findBrowser } from '../../../server/print/find.ts';
import { openPrinting, type PrintingOptions } from '../../../server/printing.ts';
import { captureLog, tempHoard } from './hoard.ts';
import { tempDir } from './history/git-support.ts';
import { clientFor, openTestTree } from './support.ts';

const ENV = { ProgramFiles: 'C:\\PF', 'ProgramFiles(x86)': 'C:\\PF86', LOCALAPPDATA: 'C:\\Own', PATH: '/bin:here:/usr/bin' };
const READING = { kind: 'reading', html: '<p>The tide is slow.</p>', paper: 'A4' };

/** What each stand-in does once it is started. It writes its switches down first. */
const STAND_INS = {
  hangs: 'setInterval(() => {}, 1000);',
  'hangs and will not be asked to go': "process.on('SIGTERM', () => {}); process.on('SIGINT', () => {}); setInterval(() => {}, 1000);",
  crashes: 'process.exit(3);',
  'talks nonsense': "require('fs').writeSync(4, 'not a message\\0'); setInterval(() => {}, 1000);",
  'says no to everything': "const fs = require('fs'); new (require('net').Socket)({ fd: 3 }).on('data', (d) => { for (const m of String(d).split('\\0').filter(Boolean)) fs.writeSync(4, JSON.stringify({ id: JSON.parse(m).id, error: { message: 'no' } }) + '\\0'); });",
};
type StandIn = keyof typeof STAND_INS;

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function world(t: TestContext, does: StandIn | null, options: Partial<PrintingOptions> = {}, bodyLimit?: number) {
  // hooks run in the order they are given, and the folder can only go once nothing writes in it
  const closers: (() => unknown)[] = [];
  t.after(async () => { for (const close of closers) await close(); });
  const dir = tempDir(t, 'neo-print-');
  const state = path.join(dir, 'state');
  const script = path.join(dir, 'stand-in.cjs');
  const started = path.join(dir, 'started.jsonl');
  if (does) writeFileSync(script, `require('fs').appendFileSync(${JSON.stringify(started)}, JSON.stringify({ pid: process.pid, args: process.argv.slice(2) }) + '\\n');\n${STAND_INS[does]}`);
  const { lines, log } = captureLog();
  const printing = await openPrinting({ state, log, find: async () => (does ? { name: 'Stand-in', path: process.execPath } : null), before: [script], ...options });
  const { tree } = await openTestTree(tempHoard(t));
  const server = createServer(tree, { log, printing, bodyLimit, signIn: 'open-for-tests' });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  closers.push(() => { server.closeAllConnections(); server.close(); }, () => printing.close(), () => tree.close());
  const client = clientFor(server);
  const post = (body: unknown) => client.call('POST', '/v1/print', { body: JSON.stringify(body) });
  const look = async (id: string) => (await client.call('GET', `/v1/print/${id}`)).json;
  return {
    state, lines, client, post, look, printing,
    starts: () => (existsSync(started) ? readFileSync(started, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { pid: number; args: string[] }) : []),
    async ended(id: string) {
      for (;;) {
        const job = await look(id);
        if (job.state !== 'running') return job;
        await new Promise((resolve) => { setTimeout(resolve, 20); });
      }
    },
    async until(what: () => boolean) { while (!what()) await new Promise((resolve) => { setTimeout(resolve, 20); }); },
    profiles: () => (existsSync(path.join(state, 'print')) ? readdirSync(path.join(state, 'print')) : []),
  };
}

describe('the browser that is found', () => {
  for (const platform of ['win32', 'darwin', 'linux'] as const) {
    test(`on ${platform}, a browser in any one of the places is found, and the first of two`, async () => {
      const places = browserPlaces(platform, ENV, '/Users/w');
      assert.ok(places.length >= 6);
      const find = (...there: string[]) => findBrowser({ platform, env: ENV, home: '/Users/w', has: async (file) => there.includes(file) });
      for (const [i, place] of places.entries()) {
        assert.deepEqual(await find(place.path), place);
        if (i > 0) assert.deepEqual(await find(places[i]!.path, places[i - 1]!.path), places[i - 1]);
      }
      assert.equal(await find(), null, 'the twin: none is there');
    });
  }

  test('on Windows that is Edge in either Program Files or the writer\'s own folder, then Chrome in the same three', () => {
    assert.deepEqual(browserPlaces('win32', ENV, '').map((p) => p.path), [
      'C:\\PF86\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\PF\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Own\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\PF\\Google\\Chrome\\Application\\chrome.exe', 'C:\\PF86\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Own\\Google\\Chrome\\Application\\chrome.exe',
    ]);
    assert.ok(browserPlaces('win32', {}, '').some((p) => p.path === 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'), 'with nothing set');
  });

  test('on Linux a folder of PATH that is not a whole path is not looked in', () => {
    assert.ok(browserPlaces('linux', ENV, '').every((p) => p.path.startsWith('/')));
  });

  test('where the writer named one, no other is used', async () => {
    const edge = browserPlaces('win32', ENV, '')[0]!.path;
    const find = (...there: string[]) => findBrowser({ setting: 'D:\\Brave\\brave.exe', platform: 'win32', env: ENV, has: async (file) => there.includes(file) });
    assert.equal(await find(edge), null);
    assert.equal((await find(edge, 'D:\\Brave\\brave.exe'))?.path, 'D:\\Brave\\brave.exe');
  });
});

describe('Printing-Starts-One-Browser-And-Ends-It', () => {
  test('with no browser here, the answer says so and what to do, and no job is made', async (t) => {
    const w = await world(t, null);
    const { status, json } = await w.post(READING);
    assert.deepEqual([status, json.code], [503, 'no_browser']);
    assert.match(json.message, /Edge or Chrome.*--browser/);
    assert.deepEqual((await w.client.call('GET', '/v1/print')).json, { browser: null });
    assert.deepEqual(w.profiles(), []);
  });

  test('a browser that is named and not there is said to be the one', async (t) => {
    const w = await world(t, null, { find: undefined, setting: path.join(tempDir(t, 'neo-none-'), 'msedge.exe') });
    const { status, json } = await w.post(READING);
    assert.deepEqual([status, json.code], [503, 'no_browser']);
    assert.match(json.message, /named with --browser/);
  });

  const LATE: Partial<Record<StandIn, string>> = { hangs: 'took_too_long', 'hangs and will not be asked to go': 'took_too_long' };
  for (const does of Object.keys(STAND_INS) as StandIn[]) {
    test(`a browser that ${does}: the job fails, and the browser and its profile are gone`, async (t) => {
      const w = await world(t, does, { jobMs: 1_500 });
      const { status, json } = await w.post(READING);
      assert.deepEqual([status, json.job.state], [202, 'running']);
      const job = await w.ended(json.job.id);
      assert.equal(job.state, 'failed');
      assert.equal(job.error.code, LATE[does] ?? (does === 'says no to everything' ? 'internal' : 'browser_ended'));
      assert.equal(job.files, undefined);
      assert.equal(w.starts().length, 1, 'it was started');
      await w.until(() => !alive(w.starts()[0]!.pid));
      assert.deepEqual(w.profiles(), []);
      assert.equal((await w.post(READING)).status, 202, 'and the next one may start');
    });
  }

  test('a program that is not there any more ends the job as one that crashes does', async (t) => {
    const w = await world(t, 'hangs', { find: async () => ({ name: 'Gone', path: path.join(tempDir(t, 'neo-none-'), 'gone.exe') }) });
    const job = await w.ended((await w.post(READING)).json.job.id);
    assert.deepEqual([job.state, job.error.code], ['failed', 'browser_ended']);
    assert.deepEqual(w.profiles(), []);
  });

  test('a job stopped by the writer is over when that is answered, and no other program is ended', async (t) => {
    const w = await world(t, 'hangs');
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    t.after(() => other.kill('SIGKILL'));
    const { id } = (await w.post(READING)).json.job;
    await w.until(() => w.starts().length === 1);
    const busy = await w.post(READING);
    assert.deepEqual([busy.status, busy.json.code], [409, 'busy'], 'one at a time');
    assert.equal(w.starts().length, 1);
    const stopped = await w.client.call('DELETE', `/v1/print/${id}`);
    assert.deepEqual([stopped.status, stopped.json.state], [200, 'cancelled']);
    assert.ok(!alive(w.starts()[0]!.pid));
    assert.deepEqual(w.profiles(), []);
    assert.ok(alive(other.pid!), 'the twin: what the server did not start goes on');
    assert.equal((await w.client.call('GET', `/v1/print/${id}`)).status, 404);
    assert.equal((await w.post(READING)).status, 202);
  });

  test('two requests in the same moment start one browser', async (t) => {
    const w = await world(t, 'hangs');
    const answers = await Promise.all([w.post(READING), w.post(READING), w.post(READING)]);
    assert.deepEqual(answers.map((a) => a.status).sort(), [202, 409, 409]);
  });

  test('nothing a request says is among the switches, and none of them turns the sandbox off or opens a port', async (t) => {
    const w = await world(t, 'crashes');
    const sly = '--remote-debugging-port=9 "; calc.exe & $(touch x)';
    await w.ended((await w.post({ kind: 'paperback', html: sly, trim: '5x8', paper: 'cream', title: sly, author: sly, language: sly, locale: sly, browser: sly, path: sly, args: [sly] })).json.job.id);
    await w.ended((await w.post(READING)).json.job.id);
    const [first, second] = w.starts().map((s) => s.args.map((a) => a.replace(/^(--user-data-dir=.*browser-).*$/, '$1')));
    assert.deepEqual(first, second);
    assert.ok(first!.includes('--remote-debugging-pipe'));
    assert.ok(first!.some((a) => a.startsWith(`--user-data-dir=${path.join(w.state, 'print')}`)), 'a profile of its own');
    assert.ok(!first!.some((a) => /no-sandbox|disable-web-security|debugging-port|allow-file/.test(a)), String(first));
  });

  test('a job that is no job is refused before any browser is started', async (t) => {
    const w = await world(t, 'hangs', {}, 4_000);
    const book = { kind: 'paperback', html: '<p>x</p>', trim: '6x9', paper: 'white' };
    for (const body of [null, 7, [], {}, { ...READING, kind: 'constructor' }, { ...READING, html: '' }, { ...READING, html: 7 }, { ...READING, paper: 'A3' }, { kind: 'manuscript', html: 'x' },
      { ...book, trim: '1x1' }, { ...book, trim: 'toString' }, { ...book, paper: 'gold' }, { ...book, pagesGuess: 'many' }, { ...book, pagesGuess: -4 }, { ...book, title: { a: 1 } }, { ...book, locale: 'x'.repeat(2_001) }]) {
      const { status, json } = await w.post(body);
      assert.deepEqual([status, json.code], [400, 'bad_json'], JSON.stringify(body));
    }
    const long = await w.post({ ...READING, html: 'x'.repeat(4_001) });
    assert.deepEqual([long.status, long.json.code], [413, 'too_large']);
    assert.deepEqual(w.starts(), []);
    assert.equal((await w.post(book)).status, 202, 'the twin: a good one is taken');
  });

  test('a job is asked for by its id alone, and its files by their names', async (t) => {
    const w = await world(t, 'hangs');
    const { id } = (await w.post(READING)).json.job;
    for (const rest of ['none', `${id}/book`, `${id}/constructor`, `${id}/..%2f..%2fx`, `${id}/book/x`]) assert.equal((await w.client.call('GET', `/v1/print/${rest}`)).status, 404, rest);
    assert.equal((await w.client.call('GET', `/v1/print/${id}`)).status, 200);
    assert.equal((await w.client.call('PUT', `/v1/print/${id}`)).status, 405);
  });

  test('the profile a crash of the server left is gone when it starts again', async (t) => {
    const state = tempDir(t, 'neo-print-left-');
    mkdirSync(path.join(state, 'print', 'browser-old', 'Default'), { recursive: true });
    writeFileSync(path.join(state, 'print', 'browser-old', 'Default', 'Cookies'), 'x');
    writeFileSync(path.join(state, 'kept.json'), '{}');
    const printing = await openPrinting({ state, log: captureLog().log, find: async () => null });
    assert.deepEqual(readdirSync(state), ['kept.json']);
    await printing.close();
  });

  test('a server that stops ends the browser it started', async (t) => {
    const w = await world(t, 'hangs');
    await w.post(READING);
    await w.until(() => w.starts().length === 1);
    await w.printing.close();
    assert.ok(!alive(w.starts()[0]!.pid));
    assert.deepEqual(w.profiles(), []);
  });
});
