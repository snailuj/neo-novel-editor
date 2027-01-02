// Rule: the server answers a page request only with a file it indexed in the built folder when
// it started, and it never turns a request path into a path on disk.
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createServer } from '../../../server/http.ts';
import { createLogger } from '../../../server/log.ts';
import { openTestTree, tempHoard, type Hoard } from './hoard.ts';
import { clientFor, launch, startServer } from './support.ts';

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
    'a.js.map': 'application/json; charset=utf-8', 'LICENSE': 'application/octet-stream', 'a.webmanifest': 'application/manifest+json',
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

test('text over 1 KB goes gzipped to a client that takes gzip, and everything else goes as it is', async (t) => {
  const h = tempHoard(t);
  const long = 'the same line again\n'.repeat(200);
  const folder = build(h, { ...PAGES, 'long.js': long, 'at.js': 'x'.repeat(1024), 'over.js': 'x'.repeat(1025), 'long.png': long });
  const { client } = await startServer(t, h, { web: folder });
  const get = (url: string, accept?: string, more: Record<string, string> = {}, method = 'GET') =>
    client.call(method, url, { headers: { ...(accept === undefined ? {} : { 'Accept-Encoding': accept }), ...more } });
  const seen = (r: Awaited<ReturnType<typeof get>>) => [r.status, r.headers['content-encoding'], r.headers.vary, r.headers['content-length']];

  const plain = await get('/long.js');
  assert.deepEqual([...seen(plain), plain.body.toString()], [200, undefined, 'Accept-Encoding', String(long.length), long]);
  for (const accept of ['gzip', 'br, gzip', 'GZIP;q=0.5']) {
    const r = await get('/long.js', accept);
    assert.deepEqual([accept, ...seen(r), gunzipSync(r.body).toString()], [accept, 200, 'gzip', 'Accept-Encoding', String(r.body.length), long]);
    assert.ok(r.body.length < long.length / 4);
  }
  for (const accept of ['br', 'gzip;q=0', 'identity', 'x-gzip-not']) assert.equal((await get('/long.js', accept)).headers['content-encoding'], undefined, accept);
  assert.equal((await get('/at.js', 'gzip')).headers['content-encoding'], undefined);
  assert.equal((await get('/over.js', 'gzip')).headers['content-encoding'], 'gzip');
  assert.deepEqual(seen(await get('/long.png', 'gzip')), [200, undefined, undefined, String(long.length)]);

  const zipped = await get('/long.js', 'gzip');
  assert.notEqual(zipped.headers.etag, plain.headers.etag);
  assert.deepEqual(seen(await get('/long.js', 'gzip', {}, 'HEAD')), seen(zipped));
  assert.equal((await get('/long.js', 'gzip', { 'If-None-Match': String(zipped.headers.etag) })).status, 304);
  assert.equal((await get('/long.js', 'gzip', { 'If-None-Match': String(plain.headers.etag) })).status, 200);
  // compressed once and kept: the copy does not follow a change on disk
  writeFileSync(path.join(folder, 'long.js'), 'other\n'.repeat(500));
  assert.deepEqual((await get('/long.js', 'gzip')).body, zipped.body);
});

/** `printf '<the script>' | openssl dgst -sha256 -binary | base64` of each script that runs below. */
const HASHES = [
  "'sha256-zNRG+3FNcAc3J2NLImWFqTeU7m72PetsptJqkxWCv0A='",
  "'sha256-2xviY1wG2nqQuWWXdxJOv8FIWqit1Qp5dUbWXo4g9og='",
  "'sha256-0bnzLGKLySOo1wL7UvSUbCpELiH/nlQ44qUdyTOOgt8='",
];

const policy = (scripts: string) => `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'${scripts}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; `
  + "font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; frame-src blob: data:; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

test('a page allows its own inline scripts by their hashes and no others, and only pages carry a policy', async (t) => {
  const h = tempHoard(t);
  const html = '<script>window.first = 1;</script>\n<script src="a.js"></script>\n<!-- <script>never();</script> -->\n'
    + '<script type="module">\n  let two = "<!-- not a comment -->";\n</script>\r\n<SCRIPT data-src="x">const three = 3;\r\nconst four = 4;</SCRIPT >';
  const { client } = await startServer(t, h, { web: build(h, { 'index.html': html, 'capture.html': '<script src="a.js"></script>', 'a.js': 'x' }) });
  const shelf = await client.call('GET', '/');
  assert.equal(shelf.headers['content-security-policy'], policy(` ${HASHES.join(' ')}`));
  const again = await client.call('GET', '/', { headers: { 'If-None-Match': String(shelf.headers.etag) } });
  assert.deepEqual([again.status, again.headers['content-security-policy']], [304, shelf.headers['content-security-policy']]);
  assert.equal((await client.call('GET', '/capture')).headers['content-security-policy'], policy(''));
  assert.equal((await client.call('GET', '/a.js')).headers['content-security-policy'], undefined);
});

test('the started server serves the folder named by --web', async (t) => {
  const h = tempHoard(t);
  const port = await launch(t, ['--repo', h.repo, '--state', h.state, '--web', build(h, PAGES)]);
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), '<p>shelf</p>');
});

test('a page error is one warning line with the device and the message, and nothing goes in the library', async (t) => {
  const h = tempHoard(t);
  const { tree } = await openTestTree(h);
  const written: string[] = [];
  const server = createServer(tree, { log: createLogger((line) => { written.push(line); }), signIn: 'open-for-tests' });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); server.close(); await tree.close(); });
  const client = clientFor(server, 'phone');
  const report = (body: string, headers: Record<string, string> = {}, method = 'POST') => client.call(method, '/v1/log', { body, headers });
  const errors = () => written.filter((line) => line.includes('page.error'));
  const before = tree.currentSeq();

  const message = 'TypeError: no\r\n    at the shelf\n{"level":"info"}';
  const sent = await report(JSON.stringify({ message }));
  assert.deepEqual([sent.status, sent.json], [200, {}]);
  assert.equal(errors().length, 1);
  assert.equal(errors()[0].indexOf('\n'), errors()[0].length - 1);
  const line = JSON.parse(errors()[0]);
  assert.deepEqual([line.level, line.msg, line.device, line.message], ['warn', 'page.error', 'phone', message]);

  // 8 KB of body is taken, a byte more is not; `{"message":""}` is 14 of them
  assert.equal((await report(JSON.stringify({ message: 'x'.repeat(8192 - 14) }))).status, 200);
  const big = await report(JSON.stringify({ message: 'x'.repeat(8193 - 14) }));
  assert.deepEqual([big.status, big.json.code], [413, 'too_large']);
  for (const body of ['', 'not json', 'null', '"text"', '{}', '{"message":7}']) {
    const r = await report(body);
    assert.deepEqual([body, r.status, r.json.code], [body, 400, 'bad_json']);
  }
  assert.equal((await report('', {}, 'GET')).status, 405);
  assert.equal((await report('{"message":"x"}', { Origin: 'http://evil.example' })).status, 403);
  assert.equal(errors().length, 2);
  assert.equal(tree.currentSeq(), before);
  assert.deepEqual(readdirSync(path.join(h.repo, 'library')), []);
});

test('a page file that is served writes no log line, and a request that fails or asks the API still does', async (t) => {
  const h = tempHoard(t);
  const { client, lines } = await startServer(t, h, { web: build(h, { ...PAGES, 'a.js': 'x' }) });
  const tag = String((await client.call('GET', '/a.js')).headers.etag);
  for (const url of ['/', '/capture', '/a.js']) await client.call('GET', url);
  await client.call('GET', '/a.js', { headers: { 'If-None-Match': tag } });
  await client.call('HEAD', '/a.js');
  await client.call('GET', '/nothing.js');
  await client.call('POST', '/a.js');
  await client.call('GET', '/v1/state');
  assert.deepEqual(lines.filter((l) => l.msg === 'request').map((l) => [l.method, l.path, l.status]), [
    ['GET', '(not a page)', 404], ['POST', '/a.js', 405], ['GET', '/v1/state', 200],
  ]);
});
