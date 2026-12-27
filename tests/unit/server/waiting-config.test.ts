// Rule: the server takes a scribe store only where nothing it writes can land inside it, and
// without one the tray's routes say they are not served.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { ConfigError, parseConfig } from '../../../server/config.ts';
import { tempHoard, type Hoard } from './hoard.ts';
import { startServer } from './support.ts';

const env = (h: Hoard) => ({ NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.state, NEO_SERVER_LIBRARIAN: 'Lib <lib@example.invalid>' });

test('the scribe store comes from --scribe-store, then NEO_SERVER_SCRIBE_STORE, and is otherwise absent', async (t) => {
  const h = tempHoard(t);
  const [flagged, named] = [path.join(h.root, 'flagged'), path.join(h.root, 'named')];
  assert.equal((await parseConfig([], env(h))).scribeStore, undefined);
  assert.equal((await parseConfig([], { ...env(h), NEO_SERVER_SCRIBE_STORE: named })).scribeStore, named);
  assert.equal((await parseConfig(['--scribe-store', flagged], { ...env(h), NEO_SERVER_SCRIBE_STORE: named })).scribeStore, flagged);
});

test('a scribe store that holds, or lies inside, the state folder or the clone is refused', async (t) => {
  const h = tempHoard(t);
  mkdirSync(h.state, { recursive: true });
  for (const store of [h.state, path.join(h.state, 'scribe'), h.repo, path.join(h.repo, 'scribe'), h.root]) {
    await assert.rejects(parseConfig(['--scribe-store', store], env(h)), (e: unknown) => e instanceof ConfigError && /never writes in the store/.test(e.message), store);
  }
  // the twin: a folder beside both is taken, though its name begins as the state folder's does
  assert.equal((await parseConfig(['--scribe-store', `${h.state}-scribe`], env(h))).scribeStore, `${h.state}-scribe`);
});

test('without a scribe store every waiting route is 404 not_served', async (t) => {
  const h = tempHoard(t);
  const { client } = await startServer(t, h);
  const id = 'ab'.repeat(32);
  const routes = [['GET', '/v1/waiting'], ['GET', `/v1/waiting/${id}/original`], ['POST', `/v1/waiting/${id}/keep`], ['POST', `/v1/waiting/${id}/set-aside`], ['POST', `/v1/waiting/${id}/put-back`]];
  for (const [method, route] of routes) {
    const reply = await client.call(method, route);
    assert.deepEqual([route, reply.status, reply.json.code, typeof reply.json.message], [route, 404, 'not_served', 'string']);
  }
  // the twin: a route that only starts like the tray's is an unknown route
  assert.equal((await client.call('GET', '/v1/waitingroom')).json.code, 'not_found');
});
