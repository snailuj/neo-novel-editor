// Rule: the server answers a page request only with a file it indexed in the built folder when
// it started, and it never turns a request path into a path on disk.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tempHoard, type Hoard } from './hoard.ts';
import { startServer } from './support.ts';

/** A made-up build, with a file beside it that no request may reach. */
function build(hoard: Hoard, files: Record<string, string | Buffer>): string {
  const folder = path.join(hoard.root, 'www');
  mkdirSync(folder, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    writeFileSync(path.join(folder, name), content);
  }
  writeFileSync(path.join(hoard.root, 'secret.txt'), 'not for the phone');
  return folder;
}

const PAGES = { 'index.html': '<p>shelf</p>', 'capture.html': '<p>jot</p>' };

test('the two pages and every file of the build are answered at their paths, with the type of each', async (t) => {
  const h = tempHoard(t);
  const expected: Record<string, string> = {
    'page.html': 'text/html; charset=utf-8', 'app/core.js': 'text/javascript; charset=utf-8', 'a.css': 'text/css; charset=utf-8',
    'locales/en.json': 'application/json; charset=utf-8', 'a.svg': 'image/svg+xml; charset=utf-8', 'a.png': 'image/png', 'a.jpg': 'image/jpeg',
    'fonts/A B.woff2': 'font/woff2', 'fonts/a.ttf': 'font/ttf', 'fonts/a.otf': 'font/otf', 'hunspell/a.wasm': 'application/wasm',
    'LICENSE.txt': 'text/plain; charset=utf-8', 'dict/en-US/index.aff': 'text/plain; charset=utf-8', 'dict/en-US/index.dic': 'text/plain; charset=utf-8',
    'a.js.map': 'application/json; charset=utf-8', 'LICENSE': 'application/octet-stream',
  };
  const files = Object.fromEntries(Object.keys(expected).map((name) => [name, `{"name":"${name}"}`]));
  const { client } = await startServer(t, h, { web: build(h, { ...PAGES, ...files }) });
  for (const [name, type] of Object.entries(expected)) {
    const r = await client.call('GET', `/${name.split('/').map(encodeURIComponent).join('/')}`);
    assert.deepEqual([name, r.status, r.headers['content-type'], r.body.toString()], [name, 200, type, `{"name":"${name}"}`]);
  }
  for (const [url, body] of [['/', '<p>shelf</p>'], ['/index.html', '<p>shelf</p>'], ['/capture', '<p>jot</p>'], ['/?from=home', '<p>shelf</p>']]) {
    const r = await client.call('GET', url);
    assert.deepEqual([url, r.status, r.headers['content-type'], r.body.toString()], [url, 200, 'text/html; charset=utf-8', body]);
    const head = await client.call('HEAD', url);
    assert.deepEqual([url, head.status, head.headers['content-length'], head.body.length], [url, 200, String(body.length), 0]);
  }
});

test('a path that is not in the index is 404 however it is written, and another method is 405', async (t) => {
  const h = tempHoard(t);
  const folder = build(h, { ...PAGES, 'app/core.js': 'x', 'v1/state': 'a file of the build, under the API' });
  symlinkSync(path.join(h.root, 'secret.txt'), path.join(folder, 'link.txt'));
  const { client } = await startServer(t, h, { web: folder });
  writeFileSync(path.join(folder, 'late.js'), 'added after the start');
  const paths = ['/nothing.js', '/late.js', '/link.txt', '/app', '/app/', '/capture/', '/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt',
    '/app/../../secret.txt', '/app/../index.html', '//index.html', `/${encodeURIComponent(path.join(h.root, 'secret.txt'))}`, '/%E0%A4%A'];
  for (const url of paths) {
    const r = await client.call('GET', url);
    assert.deepEqual([url, r.status, r.json?.code], [url, 404, 'not_found']);
  }
  for (const url of ['/', '/capture', '/app/core.js']) {
    for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
      const r = await client.call(method, url);
      assert.deepEqual([method, url, r.status, r.json.code], [method, url, 405, 'method_not_allowed']);
    }
  }
  assert.equal((await client.call('POST', '/nothing.js')).status, 404);
  // the API is matched first, whatever the build holds
  assert.equal((await client.call('GET', '/v1/state')).json.library, 'library/');
});

test('with no index.html the server says how to build it, on both pages and in one warning', async (t) => {
  const h = tempHoard(t);
  for (const folder of [path.join(h.root, 'absent'), build(h, { 'capture.html': '<p>half a build</p>' })]) {
    const { client, lines } = await startServer(t, tempHoard(t), { web: folder });
    for (const url of ['/', '/capture']) {
      const r = await client.call('GET', url);
      assert.deepEqual([url, r.status, r.json.code], [url, 503, 'web_not_built']);
      assert.match(r.json.message, /npm run web/);
    }
    assert.equal((await client.call('GET', '/capture.html')).status, 404);
    const warnings = lines.filter((l) => l.level === 'warn' && l.msg.startsWith('web.'));
    assert.deepEqual(warnings.map((l) => [l.msg, l.folder]), [['web.not_built', folder]]);
    assert.match(String(warnings[0].hint), /npm run web/);
  }
});

test('every file answer is to be checked again, and one the phone already holds is answered 304 with no body', async (t) => {
  const h = tempHoard(t);
  const folder = build(h, { ...PAGES, 'a.js': 'one', 'b.js': 'two', 'c.js': 'one' });
  const { client } = await startServer(t, h, { web: folder });
  const tagOf = async (url: string, c = client) => String((await c.call('GET', url)).headers.etag);
  const tag = await tagOf('/a.js');
  assert.match(tag, /^"[^"]+"$/);
  assert.deepEqual([await tagOf('/c.js'), await tagOf('/b.js') === tag], [tag, false]);

  const guarded = (r: { headers: Record<string, unknown> }) => [r.headers['cache-control'], r.headers['x-content-type-options'], r.headers['referrer-policy'], r.headers.etag];
  for (const held of [tag, `W/${tag}`, `"old", ${tag}`]) {
    const r = await client.call('GET', '/a.js', { headers: { 'If-None-Match': held } });
    assert.deepEqual([held, r.status, r.body.length, ...guarded(r)], [held, 304, 0, 'no-cache', 'nosniff', 'no-referrer', tag]);
  }
  const fresh = await client.call('GET', '/a.js', { headers: { 'If-None-Match': '"old"' } });
  assert.deepEqual([fresh.status, fresh.body.toString(), ...guarded(fresh)], [200, 'one', 'no-cache', 'nosniff', 'no-referrer', tag]);

  writeFileSync(path.join(folder, 'a.js'), 'rebuilt');
  const restarted = await startServer(t, tempHoard(t), { web: folder });
  assert.notEqual(await tagOf('/a.js', restarted.client), tag);
});

const MAIN = fileURLToPath(new URL('../../../server/main.ts', import.meta.url));

/** The real entry point on a free port; resolves with its address once it listens. */
async function launch(t: { after(fn: () => void): void }, args: string[]): Promise<string> {
  const child = spawn(process.execPath, [MAIN, '--port', '0', ...args], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => { child.kill('SIGKILL'); });
  let out = '';
  return new Promise((resolve, reject) => {
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
      const line = out.split('\n').slice(0, -1).map((l) => JSON.parse(l)).find((l) => l.msg === 'listening');
      if (line) resolve(`http://127.0.0.1:${line.address.port}`);
    });
    child.once('exit', (code) => reject(new Error(`the server stopped with ${code}: ${out}`)));
  });
}

test('the started server serves the folder named by --web', async (t) => {
  const h = tempHoard(t);
  const url = await launch(t, ['--repo', h.repo, '--state', h.state, '--web', build(h, PAGES)]);
  assert.equal(await (await fetch(`${url}/`)).text(), '<p>shelf</p>');
});
