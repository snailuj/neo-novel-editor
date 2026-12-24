// Rule: the server starts only with a configuration that cannot expose or corrupt the
// library: a tailnet-style bind address (never a wildcard), a real git work tree, and a
// state folder outside it.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ConfigError, parseConfig } from '../../../server/config.ts';
import { tempHoard } from './hoard.ts';

/** Where `npm run web` writes: web/www at the top of this code. */
const BUILT = fileURLToPath(new URL('../../../web/www', import.meta.url));

const refuses = (p: Promise<unknown>, pattern: RegExp) => assert.rejects(p, (e: unknown) => e instanceof ConfigError && pattern.test(e.message));

test('flags, environment and defaults combine, with flags winning over the environment', async (t) => {
  const h = tempHoard(t);
  const env = { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.state, NEO_SERVER_PORT: '9000', NEO_SERVER_HOST: '100.64.0.5' };
  assert.deepEqual(await parseConfig([], env), { repo: h.repo, library: 'library', host: '100.64.0.5', port: 9000, state: h.state, uv: 'uv', web: BUILT, allowHosts: [] });
  const flags = await parseConfig(['--port', '9100', '--library', 'shelf/', '--host', '127.0.0.2', '--repo', h.repo, '--state', h.state], { NEO_SERVER_PORT: '1' });
  assert.deepEqual([flags.port, flags.library, flags.host], [9100, 'shelf', '127.0.0.2']);
  const defaults = await parseConfig([], { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.state });
  assert.deepEqual([defaults.host, defaults.port, defaults.library], ['127.0.0.1', 8417, 'library']);
});

test('uv is a command name or path from --uv, then NEO_SERVER_UV, then plain uv', async (t) => {
  const h = tempHoard(t);
  const base = { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.state };
  assert.equal((await parseConfig([], base)).uv, 'uv');
  assert.equal((await parseConfig([], { ...base, NEO_SERVER_UV: '/opt/uv/bin/uv' })).uv, '/opt/uv/bin/uv');
  assert.equal((await parseConfig(['--uv', 'uv-custom'], { ...base, NEO_SERVER_UV: '/opt/uv/bin/uv' })).uv, 'uv-custom');
});

test('a wildcard host is refused with a pointer to the tailnet address', async (t) => {
  const h = tempHoard(t);
  for (const host of ['0.0.0.0', '::', '[::]', '0:0:0:0:0:0:0:0', '0', '0.0', '']) {
    await refuses(parseConfig(['--host', host], { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.state }), /tailnet/);
  }
});

test('a state folder inside the repo is refused, and so is a missing one', async (t) => {
  const h = tempHoard(t);
  await refuses(parseConfig([], { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: path.join(h.repo, 'library', 'state') }), /inside the repo/);
  await refuses(parseConfig([], { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.repo }), /inside the repo/);
  await refuses(parseConfig([], { NEO_SERVER_REPO: h.repo }), /state/i);
});

test('a missing repo, a folder that is not a git work tree, a bad port and a bad library name are refused', async (t) => {
  const h = tempHoard(t);
  const plain = path.join(h.root, 'plain');
  mkdirSync(plain);
  await refuses(parseConfig([], { NEO_SERVER_STATE: h.state }), /repo/i);
  await refuses(parseConfig([], { NEO_SERVER_REPO: path.join(h.root, 'absent'), NEO_SERVER_STATE: h.state }), /does not exist/);
  await refuses(parseConfig([], { NEO_SERVER_REPO: plain, NEO_SERVER_STATE: h.state }), /not a git work tree/);
  await refuses(parseConfig(['--port', '70000'], { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.state }), /port/);
  await refuses(parseConfig(['--library', '../out'], { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.state }), /library/);
  await refuses(parseConfig(['--nonsense'], { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.state }), /nonsense/);
});

test('the state folder is compared with the top of the work tree, not with the --repo subfolder', async (t) => {
  const h = tempHoard(t);
  const sub = path.join(h.repo, 'sub');
  mkdirSync(sub);
  await refuses(parseConfig(['--repo', sub], { NEO_SERVER_STATE: path.join(h.repo, 'state') }), /inside the repo/);
  assert.equal((await parseConfig(['--repo', sub], { NEO_SERVER_STATE: h.state })).repo, sub);
});

test('the page folder is --web, then NEO_SERVER_WEB, then web/www beside the code', async (t) => {
  const h = tempHoard(t);
  const base = { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.state };
  assert.equal((await parseConfig([], base)).web, BUILT);
  assert.equal((await parseConfig([], { ...base, NEO_SERVER_WEB: path.join(h.root, 'env') })).web, path.join(h.root, 'env'));
  assert.equal((await parseConfig(['--web', 'built/page'], { ...base, NEO_SERVER_WEB: path.join(h.root, 'env') })).web, path.resolve('built/page'));
});

test('the other names the server answers to are every --allow-host, else NEO_SERVER_ALLOW_HOSTS, as comma lists', async (t) => {
  const h = tempHoard(t);
  const base = { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.state };
  const env = { ...base, NEO_SERVER_ALLOW_HOSTS: ' Books.Example.org ,, shelf.example.org,' };
  assert.deepEqual((await parseConfig([], env)).allowHosts, ['books.example.org', 'shelf.example.org']);
  assert.deepEqual((await parseConfig(['--allow-host', 'a.example', '--allow-host', 'B.example,c.example'], env)).allowHosts, ['a.example', 'b.example', 'c.example']);
  // a name that could never match a Host is refused instead of kept
  for (const name of ['books.example.org:8417', 'http://books.example.org', 'two words']) await refuses(parseConfig(['--allow-host', name], base), /bare names/);
});
