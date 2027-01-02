// Rule: a request is answered only when it is addressed to this server by a name of its own
// and was not sent by a page of another origin; a refused request changes nothing.
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { connect } from 'node:net';
import path from 'node:path';
import { request } from 'node:http';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { refusal, type GuardOptions } from '../../../server/guard.ts';
import { tempHoard } from './hoard.ts';
import { clientAt, launch, signInAt, startServer } from './support.ts';

type Headers = Record<string, string>;
type Case = [note: string, expected: string | null, headers: Headers, extra?: { method?: string; toPage?: boolean } & GuardOptions];

/** `names`: what the server goes by in every case that does not say otherwise. */
function decide([, , headers, { method = 'GET', ...options } = {}]: Case, names: GuardOptions): string | null {
  const out = refusal(method, headers, { ...names, ...options });
  return out && `${out.status} ${out.code}`;
}

const table = (cases: Case[], names: GuardOptions = {}) => () => {
  assert.deepEqual(cases.map((c) => [c[0], decide(c, names)]), cases.map((c) => [c[0], c[1]]));
};

const HOST = '421 foreign_host';
const ORIGIN = '403 foreign_origin';
const TAILNET = 'argos.tail1234.ts.net';
/** A computer called argos, as its system may give the name: capitals and a domain. */
const ARGOS = { hostName: 'Argos.home.example' };
const GIVEN = { ...ARGOS, allowHosts: [TAILNET] };

test('the Host must be an address or a name that is this server\'s own', table([
  ['IPv4', null, { host: '100.64.0.5:8417' }], ['not an IPv4 address', HOST, { host: '999.64.0.5:8417' }],
  ['loopback', null, { host: '127.0.0.1' }], ['a name that starts like it', HOST, { host: '127.0.0.1.evil.example' }],
  ['IPv6', null, { host: '[fd7a:115c::1]:8417' }], ['IPv6 without brackets', HOST, { host: 'fd7a:115c::1' }],
  ['IPv6 loopback', null, { host: '[::1]' }], ['not IPv6 in brackets', HOST, { host: '[cafe]' }],
  ['localhost', null, { host: 'LocalHost:8417' }], ['under another domain', HOST, { host: 'localhost.evil.example' }],
  ['the computer\'s name', null, { host: 'ARGOS:8417' }, ARGOS], ['another bare name', HOST, { host: 'router:8417' }, ARGOS],
  ['a bare name, the computer\'s not told', HOST, { host: 'argos:8417' }], ['the computer\'s name, part of it', HOST, { host: 'argo' }, ARGOS],
  ['the computer\'s name under a domain', HOST, { host: 'argos.example:8417' }, ARGOS], ['its whole name, which has dots', HOST, { host: 'argos.home.example' }, ARGOS],
  ['a trailing dot', HOST, { host: 'argos.:8417' }, ARGOS], ['localhost with a trailing dot', HOST, { host: 'localhost.' }],
  ['a tailnet name given', null, { host: 'Argos.Tail1234.TS.net:8417' }, GIVEN], ['a tailnet name, not given', HOST, { host: TAILNET }, ARGOS],
  ['another machine of the tailnet', HOST, { host: 'other.tail1234.ts.net' }, GIVEN], ['the same machine name in another tailnet', HOST, { host: 'argos.tail9999.ts.net' }, GIVEN],
  ['the given name with a trailing dot', HOST, { host: `${TAILNET}.` }, GIVEN], ['any other ts.net name', HOST, { host: 'argos.ts.net' }, ARGOS],
  ['ts.net inside a name', HOST, { host: 'argos.ts.net.evil.example' }, GIVEN], ['a look-alike of ts.net', HOST, { host: 'evil-ts.net' }, GIVEN],
  ['a bare bind host', null, { host: 'Shelf:8417' }, { bindHost: 'shelf' }],
  ['the bind host', null, { host: 'Books.Home.Example:8417' }, { bindHost: 'books.HOME.example' }], ['another beside the bind host', HOST, { host: 'other.home.example' }, { bindHost: 'books.home.example' }],
  ['an allowed name', null, { host: 'Books.Example.Org:8417' }, { allowHosts: ['one.example', 'books.example.org'] }],
  ['a name under an allowed one', HOST, { host: 'x.books.example.org' }, { allowHosts: ['books.example.org'] }],
  ['no Host', HOST, {}], ['an empty Host', HOST, { host: '' }],
  ['a port that is no number', HOST, { host: 'argos:x' }, ARGOS], ['user info in the Host', HOST, { host: 'argos@evil' }, ARGOS],
  ['a path in the Host', HOST, { host: 'argos/x' }, ARGOS],
]));

const at = (origin: string, host = 'argos:8417'): Headers => ({ host, origin });

test('an Origin, when sent, must be http or https on the same host and port as the Host', table([
  ['no Origin', null, { host: 'argos:8417' }],
  ['the same', null, at('http://argos:8417'), { method: 'POST' }], ['another port', ORIGIN, at('http://argos:9000'), { method: 'POST' }],
  ['the same in capitals', null, at('HTTP://ARGOS:8417')], ['another host', ORIGIN, at('http://other:8417')],
  ['https through a proxy', null, at('https://argos.tail1.ts.net', 'argos.tail1.ts.net')], ['https on another port', ORIGIN, at('https://argos.tail1.ts.net:8443', 'argos.tail1.ts.net')],
  ['https, the proxy writing its port', null, at('https://argos', 'argos:443')], ['http against that port', ORIGIN, at('http://argos', 'argos:443')],
  ['the default port left out', null, at('http://argos', 'argos:80')], ['a port that is not the default', ORIGIN, at('http://argos', 'argos:81')],
  ['IPv6', null, at('http://[::1]:8417', '[::1]:8417')], ['another IPv6', ORIGIN, at('http://[::2]:8417', '[::1]:8417')],
  ['a sandboxed page', ORIGIN, at('null')], ['a file', ORIGIN, at('file://')],
  ['another scheme', ORIGIN, at('ws://argos:8417')], ['no scheme', ORIGIN, at('argos:8417')],
  ['a longer host', ORIGIN, at('http://argos:8417.evil.example')], ['user info', ORIGIN, at('http://x@argos:8417')],
  ['two origins', ORIGIN, at('http://argos:8417, http://evil.example')],
  ['a navigation does not excuse a foreign Origin', ORIGIN, { ...at('http://evil.example'), 'sec-fetch-mode': 'navigate' }, { toPage: true }],
  ['a good Origin does not excuse a foreign Host', HOST, at('http://evil.example', 'evil.example')],
], { ...ARGOS, allowHosts: ['argos.tail1.ts.net'] }));

const fetched = (site: string, mode?: string, dest?: string): Headers => ({
  host: 'argos:8417', 'sec-fetch-site': site, ...(mode ? { 'sec-fetch-mode': mode } : {}), ...(dest ? { 'sec-fetch-dest': dest } : {}),
});
const link = fetched('cross-site', 'navigate', 'document');

test('with no Origin, a browser\'s word that another site asked is refused, except for following a link to a page', table([
  ['this page', null, fetched('same-origin', 'cors')], ['another site', ORIGIN, fetched('cross-site', 'cors')],
  ['typed by the reader', null, fetched('none', 'navigate')], ['a neighbouring site', ORIGIN, fetched('same-site', 'no-cors')],
  ['Node\'s client, which names no site', null, { host: 'argos:8417', 'sec-fetch-mode': 'cors' }], ['another site, no mode', ORIGIN, fetched('cross-site')],
  ['a link to a page', null, link, { toPage: true }], ['a link into the API', ORIGIN, link],
  ['a link from a neighbour', null, fetched('same-site', 'navigate'), { toPage: true }], ['an image from a neighbour', ORIGIN, fetched('same-site', 'no-cors', 'image'), { toPage: true }],
  ['a script\'s request to a page', ORIGIN, fetched('cross-site', 'no-cors'), { toPage: true }],
  ['a form sent to a page', ORIGIN, link, { toPage: true, method: 'POST' }], ['a HEAD dressed as a link', ORIGIN, link, { toPage: true, method: 'HEAD' }],
  ['a page framed by another site', ORIGIN, fetched('cross-site', 'navigate', 'iframe'), { toPage: true }],
], ARGOS));

/** A request with no Host at all, which only HTTP/1.0 lets through Node. */
function bare(port: number, line: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => { socket.write(`${line}\r\n\r\n`); });
    let out = '';
    socket.on('data', (c) => { out += c.toString('utf8'); });
    socket.on('end', () => resolve(out));
    socket.on('error', reject);
  });
}

test('through the server a refused request changes nothing, and the same request without the fault is answered', async (t) => {
  const h = tempHoard(t);
  const { tree, client, server, lines } = await startServer(t, h);
  const version = (await client.put('a.html', 'one', { 'If-None-Match': '*' })).json.version;
  const before = tree.currentSeq();
  const here = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const move = (headers: Headers) => client.call('POST', '/v1/moves', { body: JSON.stringify({ from: 'a.html', to: 'b.html', ifMatch: version }), headers: { 'Content-Type': 'text/plain', ...headers } });
  const faults: [Headers, number, string][] = [
    [{ Origin: 'http://evil.example' }, 403, 'foreign_origin'],
    [{ Origin: 'null' }, 403, 'foreign_origin'],
    [{ 'Sec-Fetch-Site': 'cross-site' }, 403, 'foreign_origin'],
    [{ Host: 'evil.example' }, 421, 'foreign_host'],
  ];
  for (const [headers, status, code] of faults) {
    for (const r of [await move(headers), await client.call('GET', '/v1/files/a.html', { headers }), await client.call('DELETE', '/v1/files/a.html', { headers: { 'If-Match': `"${version}"`, ...headers } })]) {
      assert.deepEqual([headers, r.status, r.json.code], [headers, status, code]);
    }
  }
  assert.match((await move({ Host: 'evil.example' })).json.message, /--allow-host/);
  assert.match(await bare((server.address() as AddressInfo).port, 'DELETE /v1/files/a.html HTTP/1.0'), /^HTTP\/1\.\d 421 /);
  assert.equal(tree.currentSeq(), before);
  assert.ok(existsSync(path.join(h.repo, 'library', 'a.html')));
  assert.equal(existsSync(path.join(h.repo, 'library', 'b.html')), false);
  const warned = lines.find((l) => l.msg === 'request.refused');
  assert.deepEqual([warned?.level, warned?.code, warned?.host, warned?.origin], ['warn', 'foreign_origin', here, 'http://evil.example']);
  // the refused name is there to be copied into --allow-host
  assert.equal(lines.find((l) => l.msg === 'request.refused' && l.code === 'foreign_host')?.host, 'evil.example');

  assert.equal((await move({ Origin: `http://${here}` })).status, 200);
  assert.equal(tree.currentSeq(), before + 1);
});

/** fetch writes the Host itself, so this asks with node:http. */
function statusAs(port: number, host: string): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port, path: '/v1/state', headers: { Host: host, ...signInAt(port) } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject).end();
  });
}

/** Loaded before main.ts, so the computer is called what the test says, whichever one runs it. */
const CALLED = (name: string) => `
import os from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
os.hostname = () => ${JSON.stringify(name)};
syncBuiltinESMExports();
`;

test('the started server answers to its computer\'s name and the names it was given, and to no other of the kind', async (t) => {
  const h = tempHoard(t);
  const preload = path.join(h.root, 'preload.mjs');
  writeFileSync(preload, CALLED('Quill-Box.lan.example'));
  const port = await launch(t, ['--repo', h.repo, '--state', h.state, '--allow-host', 'books.example.org', '--allow-host', TAILNET], ['--import', pathToFileURL(preload).href]);
  const expected: [string, number][] = [
    ['quill-box', 200], [`QUILL-BOX:${port}`, 200], ['books.example.org', 200], [TAILNET, 200],
    ['other-box', 421], ['quill-box.', 421], ['quill-box.lan.example', 421], ['other.example.org', 421], ['other.tail1234.ts.net', 421],
  ];
  const answered: [string, number | undefined][] = [];
  for (const [host] of expected) answered.push([host, await statusAs(port, host)]);
  assert.deepEqual(answered, expected);
});

test('on the started server an op or a job is asked for only by the page itself: anything else is refused before the op runs', async (t) => {
  const h = tempHoard(t);
  const port = await launch(t, ['--repo', h.repo, '--state', h.state, '--sync-seconds', '0', '--allow-host', 'books.example.org']);
  const client = clientAt(port);
  const here = `127.0.0.1:${port}`;
  const post = (channel: string, payload: unknown, headers: Headers) => client.call('POST', `/v1/ops/${channel}`, { body: JSON.stringify(payload), headers: { 'Content-Type': 'text/plain', ...headers } });
  const create = (headers: Headers) => post('pages.create', { tree: 'wiki', path: 'Lighthouse.html', html: '<p>A light.</p>' }, headers);
  const page = path.join(h.repo, 'library', 'wiki', 'Lighthouse.html');
  const faults: [Headers, number, string][] = [
    [{ Origin: 'http://evil.example', 'Sec-Fetch-Site': 'cross-site' }, 403, 'foreign_origin'],
    [{ 'Sec-Fetch-Site': 'cross-site' }, 403, 'foreign_origin'],
    [{ 'Sec-Fetch-Site': 'same-site' }, 403, 'foreign_origin'],
    // a public name re-pointed here: to the browser its page and this server are one origin
    [{ Host: 'evil.example', Origin: 'http://evil.example', 'Sec-Fetch-Site': 'same-origin' }, 421, 'foreign_host'],
  ];
  const readJob = (id: string, headers: Headers = {}) => client.call('GET', `/v1/ops/jobs/${encodeURIComponent(id)}`, { headers });
  /** A job still writing when the test ends would outlive the folders' removal. */
  const ended = async (id: string) => { while ((await readJob(id)).json.state === 'running') await new Promise((resolve) => setTimeout(resolve, 10)); };
  const job = (await post('ripple.run', {}, {})).json.job.id as string;
  await ended(job);
  for (const [headers, status, code] of faults) {
    for (const r of [await create(headers), await post('ripple.run', {}, headers), await readJob(job, headers)]) {
      assert.deepEqual([headers, r.status, r.json.code], [headers, status, code]);
    }
  }
  assert.equal(existsSync(page), false);

  const own = { Origin: `http://${here}`, 'Sec-Fetch-Site': 'same-origin' };
  assert.equal((await create(own)).status, 200);
  assert.ok(existsSync(page));
  const again = await post('ripple.run', {}, own);
  assert.equal(again.status, 202);
  assert.equal((await readJob(job, own)).status, 200);
  await ended(again.json.job.id as string);
  const named = { Host: 'books.example.org', Origin: 'https://books.example.org', 'Sec-Fetch-Site': 'same-origin' };
  assert.equal((await readJob(job, named)).status, 200);
});

// Rule: behind `tailscale serve`, which hands on plain http with the tailnet's name as Host and the
// page's https origin, the page's own requests are answered, once the server was given that name,
// and another origin's are not.

/** What the proxy adds. None of it is the guard's to believe. */
const served = (more: Headers = {}): Headers => ({
  host: TAILNET, 'x-forwarded-for': '100.64.0.9', 'x-forwarded-proto': 'https', 'x-forwarded-host': TAILNET,
  'tailscale-user-login': 'reader@example.com', 'tailscale-user-name': 'A Reader', ...more,
});
const own = { origin: `https://${TAILNET}`, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' };

test('through tailscale serve the guard lets the page\'s own requests by, and refuses another origin\'s', table([
  ['opened from the home screen', null, served({ 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }), { toPage: true }],
  ['its own GET, which sends no Origin', null, served({ 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' })],
  ['its own PUT', null, served(own), { method: 'PUT' }], ['its own move', null, served(own), { method: 'POST' }],
  ['its own DELETE', null, served(own), { method: 'DELETE' }],
  ['another tailnet machine\'s page', ORIGIN, served({ origin: 'https://other.tail1234.ts.net', 'sec-fetch-site': 'same-site' }), { method: 'PUT' }],
  ['the same, named by the proxy too', ORIGIN, served({ origin: 'https://other.tail1234.ts.net', 'x-forwarded-host': 'other.tail1234.ts.net' }), { method: 'PUT' }],
  ['another tailnet\'s page', ORIGIN, served({ origin: 'https://argos.tail9999.ts.net', 'sec-fetch-site': 'cross-site' }), { method: 'POST' }],
  ['http on another port', ORIGIN, served({ origin: `http://${TAILNET}:8417`, 'sec-fetch-site': 'same-site' }), { method: 'PUT' }],
  ['a neighbour\'s script, with no Origin', ORIGIN, served({ 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'no-cors' })],
  ['its own PUT to a server not given the name', HOST, served(own), { method: 'PUT', allowHosts: [] }],
], GIVEN));

test('through the server in that shape the page reads, writes, moves and logs, and another origin changes nothing', async (t) => {
  const h = tempHoard(t);
  const { tree, client, lines } = await startServer(t, h, { guard: { allowHosts: [TAILNET] } });
  const call = (method: string, url: string, headers: Headers, body?: string) => client.call(method, url, { headers, body });
  const json = { 'Content-Type': 'application/json' };

  const made = await call('PUT', '/v1/files/a.html', served({ ...own, 'If-None-Match': '*' }), 'one');
  assert.equal(made.status, 200);
  const read = await call('GET', '/v1/files/a.html', served({ 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' }));
  assert.deepEqual([read.status, read.body.toString()], [200, 'one']);
  const before = tree.currentSeq();
  const move = JSON.stringify({ from: 'a.html', to: 'b.html', ifMatch: made.json.version });
  for (const origin of ['https://other.tail1234.ts.net', `http://${TAILNET}:8417`]) {
    const foreign = served({ origin, ...json });
    for (const r of [
      await call('PUT', '/v1/files/a.html', served({ origin, 'If-Match': `"${made.json.version}"` }), 'two'),
      await call('POST', '/v1/moves', foreign, move),
      await call('POST', '/v1/log', foreign, '{"message":"not ours"}'),
    ]) assert.deepEqual([origin, r.status, r.json.code], [origin, 403, 'foreign_origin']);
  }
  assert.equal(tree.currentSeq(), before);
  assert.deepEqual(lines.filter((l) => l.msg === 'page.error'), []);

  assert.equal((await call('POST', '/v1/moves', served({ ...own, ...json }), move)).status, 200);
  assert.equal((await call('POST', '/v1/log', served({ ...own, ...json }), '{"message":"ours"}')).status, 200);
  assert.ok(existsSync(path.join(h.repo, 'library', 'b.html')));
  assert.deepEqual(lines.filter((l) => l.msg === 'page.error').map((l) => l.message), ['ours']);
});
