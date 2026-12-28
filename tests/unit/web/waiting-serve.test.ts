// The server serves the tray at /waiting, and lets that page alone play sound from the server.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { startServer, tempHoard } from '../server/support.ts';

test('/waiting is the tray page, and it alone may play what the server holds', async (t) => {
  const h = tempHoard(t);
  const web = path.join(h.root, 'www');
  mkdirSync(web);
  for (const name of ['index', 'capture', 'waiting']) writeFileSync(path.join(web, `${name}.html`), `<p>${name}</p>`);
  const { client } = await startServer(t, h, { web });
  const media = async (url: string) => {
    const { status, body, headers } = await client.call('GET', url);
    return [status, body.toString(), String(headers['content-security-policy']).split('; ').filter((d) => d.startsWith('media-src'))];
  };
  assert.deepEqual(await media('/waiting'), [200, '<p>waiting</p>', ["media-src 'self'"]]);
  assert.deepEqual(await media('/waiting.html'), [200, '<p>waiting</p>', ["media-src 'self'"]]);
  assert.deepEqual(await media('/capture'), [200, '<p>capture</p>', []]);
  assert.deepEqual(await media('/'), [200, '<p>index</p>', []]);
});
