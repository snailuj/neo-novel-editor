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

const LIBRARIAN = 'Lib <lib@example.invalid>';
/** Where `npm run web` writes: web/www at the top of this code. */
const BUILT = fileURLToPath(new URL('../../../web/www', import.meta.url));

const refuses = (p: Promise<unknown>, pattern: RegExp) => assert.rejects(p, (e: unknown) => e instanceof ConfigError && pattern.test(e.message));

test('flags, environment and defaults combine, with flags winning over the environment', async (t) => {
  const h = tempHoard(t);
  const env = { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.state, NEO_SERVER_PORT: '9000', NEO_SERVER_HOST: '100.64.0.5', NEO_SERVER_LIBRARIAN: LIBRARIAN };
  assert.deepEqual(await parseConfig([], env), { repo: h.repo, library: 'library', host: '100.64.0.5', port: 9000, state: h.state, uv: 'uv', web: BUILT, allowHosts: [], author: null, librarian: { name: 'Lib', email: 'lib@example.invalid' }, idleSeconds: 60, syncSeconds: 300, embedDevice: 'cpu', checkAfterMinutes: 30, checkEveryHours: 12 });
  const flags = await parseConfig(['--port', '9100', '--library', 'shelf/', '--host', '127.0.0.2', '--repo', h.repo, '--state', h.state], { NEO_SERVER_PORT: '1', NEO_SERVER_LIBRARIAN: LIBRARIAN });
  assert.deepEqual([flags.port, flags.library, flags.host], [9100, 'shelf', '127.0.0.2']);
  const defaults = await parseConfig([], { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.state, NEO_SERVER_LIBRARIAN: LIBRARIAN });
  assert.deepEqual([defaults.host, defaults.port, defaults.library], ['127.0.0.1', 8417, 'library']);
});

test('uv is a command name or path from --uv, then NEO_SERVER_UV, then plain uv', async (t) => {
  const h = tempHoard(t);
  const base = { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.state, NEO_SERVER_LIBRARIAN: LIBRARIAN };
  assert.equal((await parseConfig([], base)).uv, 'uv');
  assert.equal((await parseConfig([], { ...base, NEO_SERVER_UV: '/opt/uv/bin/uv' })).uv, '/opt/uv/bin/uv');
  assert.equal((await parseConfig(['--uv', 'uv-custom'], { ...base, NEO_SERVER_UV: '/opt/uv/bin/uv' })).uv, 'uv-custom');
});

test('a wildcard host is refused with a pointer to the tailnet address', async (t) => {
  const h = tempHoard(t);
  for (const host of ['0.0.0.0', '::', '[::]', '0:0:0:0:0:0:0:0', '0', '0.0', '']) {
    await refuses(parseConfig(['--host', host], { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.state, NEO_SERVER_LIBRARIAN: LIBRARIAN }), /tailnet/);
  }
});

test('a state folder inside the repo is refused, and so is a missing one', async (t) => {
  const h = tempHoard(t);
  await refuses(parseConfig([], { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: path.join(h.repo, 'library', 'state'), NEO_SERVER_LIBRARIAN: LIBRARIAN }), /inside the repo/);
  await refuses(parseConfig([], { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.repo, NEO_SERVER_LIBRARIAN: LIBRARIAN }), /inside the repo/);
  await refuses(parseConfig([], { NEO_SERVER_REPO: h.repo }), /state/i);
});

test('a missing repo, a folder that is not a git work tree, a bad port and a bad library name are refused', async (t) => {
  const h = tempHoard(t);
  const plain = path.join(h.root, 'plain');
  mkdirSync(plain);
  await refuses(parseConfig([], { NEO_SERVER_STATE: h.state, NEO_SERVER_LIBRARIAN: LIBRARIAN }), /repo/i);
  await refuses(parseConfig([], { NEO_SERVER_REPO: path.join(h.root, 'absent'), NEO_SERVER_STATE: h.state, NEO_SERVER_LIBRARIAN: LIBRARIAN }), /does not exist/);
  await refuses(parseConfig([], { NEO_SERVER_REPO: plain, NEO_SERVER_STATE: h.state, NEO_SERVER_LIBRARIAN: LIBRARIAN }), /not a git work tree/);
  await refuses(parseConfig(['--port', '70000'], { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.state, NEO_SERVER_LIBRARIAN: LIBRARIAN }), /port/);
  await refuses(parseConfig(['--library', '../out'], { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.state, NEO_SERVER_LIBRARIAN: LIBRARIAN }), /library/);
  await refuses(parseConfig(['--nonsense'], { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.state, NEO_SERVER_LIBRARIAN: LIBRARIAN }), /nonsense/);
});

test('the state folder is compared with the top of the work tree, not with the --repo subfolder', async (t) => {
  const h = tempHoard(t);
  const sub = path.join(h.repo, 'sub');
  mkdirSync(sub);
  await refuses(parseConfig(['--repo', sub], { NEO_SERVER_STATE: path.join(h.repo, 'state'), NEO_SERVER_LIBRARIAN: LIBRARIAN }), /inside the repo/);
  assert.equal((await parseConfig(['--repo', sub], { NEO_SERVER_STATE: h.state, NEO_SERVER_LIBRARIAN: LIBRARIAN })).repo, sub);
});

test('the author, the idle period and the sync period come from flags or the environment, with flags winning', async (t) => {
  const h = tempHoard(t);
  const base = { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.state, NEO_SERVER_LIBRARIAN: LIBRARIAN };
  const fromEnv = await parseConfig([], { ...base, NEO_SERVER_AUTHOR: 'Server Pen <pen@example.invalid>', NEO_SERVER_IDLE_SECONDS: '90', NEO_SERVER_SYNC_SECONDS: '0' });
  assert.deepEqual([fromEnv.author, fromEnv.idleSeconds, fromEnv.syncSeconds], [{ name: 'Server Pen', email: 'pen@example.invalid' }, 90, 0]);
  const fromFlags = await parseConfig(['--author', 'Other <o@example.invalid>', '--idle-seconds', '5', '--sync-seconds', '60'], { ...base, NEO_SERVER_AUTHOR: 'Server Pen <pen@example.invalid>', NEO_SERVER_IDLE_SECONDS: '90' });
  assert.deepEqual([fromFlags.author, fromFlags.idleSeconds, fromFlags.syncSeconds], [{ name: 'Other', email: 'o@example.invalid' }, 5, 60]);
});

test('an author that is not "Name <email>", an idle period under a second and a sync period that is not a whole number are refused', async (t) => {
  const h = tempHoard(t);
  const env = { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.state, NEO_SERVER_LIBRARIAN: LIBRARIAN };
  for (const bad of ['Just A Name', '<only@example.invalid>', 'Name <>', 'Name <a b@c>']) await refuses(parseConfig(['--author', bad], env), /author/);
  for (const bad of ['0', '-1', '1.5', 'soon']) await refuses(parseConfig(['--idle-seconds', bad], env), /idle/);
  for (const bad of ['-1', '2.5', 'often']) await refuses(parseConfig(['--sync-seconds', bad], env), /sync/);
});

test('the embedding device comes from --embed-device or NEO_SERVER_EMBED_DEVICE', async (t) => {
  const h = tempHoard(t);
  const base = { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.state, NEO_SERVER_LIBRARIAN: LIBRARIAN };
  assert.equal((await parseConfig(['--embed-device', 'dml'], base)).embedDevice, 'dml');
  assert.equal((await parseConfig([], { ...base, NEO_SERVER_EMBED_DEVICE: 'cuda' })).embedDevice, 'cuda');
});

test('the librarian\'s identity comes from the flag or the environment, and the server does not start without one of its own', async (t) => {
  const h = tempHoard(t);
  const env = { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.state };
  assert.deepEqual((await parseConfig([], { ...env, NEO_SERVER_LIBRARIAN: LIBRARIAN })).librarian, { name: 'Lib', email: 'lib@example.invalid' });
  assert.deepEqual((await parseConfig(['--librarian', 'Flag <flag@example.invalid>'], { ...env, NEO_SERVER_LIBRARIAN: LIBRARIAN })).librarian, { name: 'Flag', email: 'flag@example.invalid' });
  await refuses(parseConfig([], env), /--librarian/);
  for (const bad of ['', 'Just A Name', 'Name <>']) await refuses(parseConfig(['--librarian', bad], env), /librarian/);
});

test('--folders or NEO_SERVER_FOLDERS names what of the clone\'s top is served, a dot making a file, and leaves no library folder', async (t) => {
  const h = tempHoard(t);
  const base = { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.state, NEO_SERVER_LIBRARIAN: LIBRARIAN };
  const flag = await parseConfig(['--folders', ' inbox, lore/ ,INDEX.html'], { ...base, NEO_SERVER_FOLDERS: 'writing' });
  assert.equal(flag.library, '');
  assert.deepEqual(flag.folders?.names(), ['.neo/', 'Conflicts/', 'INDEX.html', 'Unsaved/', 'book-*/', 'inbox/', 'library.json', 'lore/']);
  const env = await parseConfig([], { ...base, NEO_SERVER_FOLDERS: 'writing' });
  assert.equal(env.folders?.serves('writing/a.html'), true);
  assert.equal(env.folders?.serves('inbox/a.html'), false);
  assert.equal((await parseConfig([], base)).folders, undefined, 'without a list the server serves one folder, as before');
});

test('a list that could not be served as written is refused with the entry named', async (t) => {
  const h = tempHoard(t);
  const env = { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.state, NEO_SERVER_LIBRARIAN: LIBRARIAN };
  const cases: [string, RegExp][] = [
    ['', /names nothing/], ['  ', /names nothing/],
    ['inbox,,lore', /""/], ['inbox,lore,', /""/],
    ['inbox/sub', /"inbox\/sub"/], ['inbox//', /"inbox\/\/"/], ['/inbox', /"\/inbox"/], ['INDEX.html/', /"INDEX\.html\/"/],
    ['lore\\x', /"lore\\\\x"/], ['a*b', /"a\*b"/], ['con', /"con"/],
    ['.github', /"\.github"/], ['.neo', /"\.neo"/], ['_meta', /"_meta"/], ['_index.html', /"_index\.html"/],
    ['lore,Lore', /case.*"lore"|"lore".*case/i], ['a.html,A.html', /case/],
    ['backups', /"backups"/], ['EXPORTS', /"EXPORTS"/], ['Node_Modules', /"Node_Modules"/],
    ['library.json', /"library\.json"/], ['Library.JSON', /"Library\.JSON"/], ['book-fox', /"book-fox"/], ['Book-1', /"Book-1"/], ['unsaved', /"unsaved"/], ['Unsaved/', /"Unsaved\/"/],
    ['Conflicts', /"Conflicts"/], ['conflicts/', /"conflicts\/"/],
  ];
  for (const [list, pattern] of cases) await refuses(parseConfig(['--folders', list], env), pattern);
  // The twin: names that only look like the refused ones are served.
  const ok = await parseConfig(['--folders', 'backups.html,my_notes,books,library,v1.2'], env);
  for (const p of ['backups.html', 'my_notes/a', 'books/a', 'library/a', 'v1.2']) assert.equal(ok.folders?.serves(p), true, p);
});

test('a list and a library folder together are refused, wherever each comes from', async (t) => {
  const h = tempHoard(t);
  const env = { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.state, NEO_SERVER_LIBRARIAN: LIBRARIAN };
  const both = /--folders.*--library/;
  await refuses(parseConfig(['--folders', 'inbox', '--library', 'library'], env), both);
  await refuses(parseConfig(['--folders', 'inbox'], { ...env, NEO_SERVER_LIBRARY: 'library' }), both);
  await refuses(parseConfig(['--library', 'library'], { ...env, NEO_SERVER_FOLDERS: 'inbox' }), both);
});

test('the page folder is --web, then NEO_SERVER_WEB, then web/www beside the code', async (t) => {
  const h = tempHoard(t);
  const base = { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.state, NEO_SERVER_LIBRARIAN: LIBRARIAN };
  assert.equal((await parseConfig([], base)).web, BUILT);
  assert.equal((await parseConfig([], { ...base, NEO_SERVER_WEB: path.join(h.root, 'env') })).web, path.join(h.root, 'env'));
  assert.equal((await parseConfig(['--web', 'built/page'], { ...base, NEO_SERVER_WEB: path.join(h.root, 'env') })).web, path.resolve('built/page'));
});

test('the other names the server answers to are every --allow-host, else NEO_SERVER_ALLOW_HOSTS, as comma lists', async (t) => {
  const h = tempHoard(t);
  const base = { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.state, NEO_SERVER_LIBRARIAN: LIBRARIAN };
  const env = { ...base, NEO_SERVER_ALLOW_HOSTS: ' Books.Example.org ,, shelf.example.org,' };
  assert.deepEqual((await parseConfig([], env)).allowHosts, ['books.example.org', 'shelf.example.org']);
  assert.deepEqual((await parseConfig(['--allow-host', 'a.example', '--allow-host', 'B.example,c.example'], env)).allowHosts, ['a.example', 'b.example', 'c.example']);
  // a name that could never match a Host is refused instead of kept
  for (const name of ['books.example.org:8417', 'http://books.example.org', 'two words']) await refuses(parseConfig(['--allow-host', name], base), /bare names/);
});

test('the browser PDFs are made with is --browser, then NEO_SERVER_BROWSER, as a whole path, and none is named by default', async (t) => {
  const h = tempHoard(t);
  const base = { NEO_SERVER_REPO: h.repo, NEO_SERVER_STATE: h.state, NEO_SERVER_LIBRARIAN: LIBRARIAN };
  const [flag, env] = [path.join(h.root, 'flag.exe'), path.join(h.root, 'env.exe')];
  assert.equal((await parseConfig([], base)).browser, undefined);
  assert.equal((await parseConfig([], { ...base, NEO_SERVER_BROWSER: env })).browser, env);
  assert.equal((await parseConfig(['--browser', flag], { ...base, NEO_SERVER_BROWSER: env })).browser, flag);
  for (const bad of ['msedge', './msedge.exe', 'bin/chrome']) await refuses(parseConfig(['--browser', bad], base), /whole path/);
});
