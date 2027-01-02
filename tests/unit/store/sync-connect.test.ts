import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkServer } from '../../../src/store/sync/remote.ts';
import { startServer, tempHoard } from '../server/support.ts';

// Rule: an address is saved only when a hoard API server answers at it, and it is saved as its origin.
test('a server that answers is accepted as its origin', async (t) => {
  const { client } = await startServer(t, tempHoard(t));
  assert.deepEqual(await checkServer(`${client.url}/some/path?x=1`, 'd'), { ok: true, server: client.url });
});

test('an address that is not http or https, or not an address, is refused before any request', async () => {
  for (const url of ['', 'argos', 'file:///etc/passwd', 'ftp://host', 42]) assert.deepEqual(await checkServer(url, 'd'), { ok: false, reason: 'bad_address' }, String(url));
});

test('an address with nothing answering is unreachable', async () => {
  assert.deepEqual(await checkServer('http://127.0.0.1:9', 'd', { timeoutMs: 2000 }), { ok: false, reason: 'unreachable' });
});

test('a web server that is not a hoard API server is not_hoard', async (t) => {
  const { createServer } = await import('node:http');
  let body = '<html></html>';
  const server = createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(body); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address() as { port: number };
  for (body of ['<html></html>', '{}', 'null', '{"epoch":"","seq":0}']) assert.deepEqual(await checkServer(`http://127.0.0.1:${port}`, 'd'), { ok: false, reason: 'not_hoard' }, body);
});
