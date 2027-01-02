// NEO in a browser, for launch.mjs: the page server/main.ts serves, on a server of its own over the
// profile's library, in Chromium. The drivers here are the browser's half of launch.mjs's.
import { expect, chromium } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { seedLibrary } from './electron-profile.mjs';
import { withoutHooks } from './without-hooks.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
// what Electron's window holds in the tests, so that a spec which asks for no size is laid out as it was
const VIEWPORT = { width: 1200, height: 800 };
const LIBRARY = 'NEO Library';
const WRITER = 'Writer <writer@example.invalid>';

// a test that timed out never reaches its close: the worker then ends, and takes its servers with it
const running = new Set();
process.on('exit', () => { for (const child of running) child.kill('SIGKILL'); });

/** The phone's page as built now, in `out`. */
export function buildPage(out) {
  execFileSync(process.execPath, [path.join(root, 'tools/web-www.mjs'), '--out', out], { cwd: root, stdio: 'pipe' });
  return out;
}
let built;
const page = () => process.env.NEO_WEB_BUILD ?? (built ??= buildPage(path.join(mkdtempSync(path.join(tmpdir(), 'neo-page-')), 'www')));

const readJSON = async (file, fallback) => {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
};

/** The names a library that is a clone of its own has at its top, and those a spec may come to make. */
async function folders(library) {
  const own = (await readdir(library)).filter((name) => !/^[._]|^book-|^(library\.json|Conflicts|Unsaved|backups|exports|node_modules)$/i.test(name));
  return [...new Set(['inbox', 'lore', 'projects', 'sources', 'wiki', 'writing', ...own])].join(',');
}

/**
 * The server commits in a git work tree. A library that has no history of its own is served whole, as one
 * folder of a clone made around it, as the desktop takes all of its library. One a spec made a clone of
 * is served as that clone, by a list of the names at its top, since a server has no way to serve a clone's
 * whole top.
 */
async function serving(profile, env) {
  const library = path.join(profile, 'documents', LIBRARY);
  await mkdir(library, { recursive: true });
  const own = existsSync(path.join(library, '.git'));
  const repo = own ? library : path.dirname(library);
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=Writer', '-c', 'user.email=writer@example.invalid', ...args], { env, encoding: 'utf8', stdio: 'pipe' });
  if (!existsSync(path.join(repo, '.git'))) git('init', '-q');
  withoutHooks(repo);
  try {
    git('rev-parse', '--verify', '-q', 'HEAD');
  } catch {
    git('add', '.');
    git('commit', '-qm', 'library', '--allow-empty');
  }
  return ['--repo', repo, ...(own ? ['--folders', await folders(library)] : ['--library', LIBRARY])];
}

/** The port, once the server says that it listens. */
function listening(child) {
  return new Promise((resolve, reject) => {
    let said = '';
    const read = (chunk) => {
      said += chunk;
      // whole lines only: a chunk may end in the middle of one
      const line = said.split('\n').slice(0, -1).find((l) => l.includes('"listening"'));
      if (!line) return;
      done();
      resolve(JSON.parse(line).address.port);
    };
    const failed = (err) => { done(); reject(err); };
    const stopped = (code) => failed(new Error(`the server stopped (${code}): ${said}`));
    const late = setTimeout(() => failed(new Error(`the server did not start within 20 s: ${said}`)), 20_000);
    const done = () => {
      clearTimeout(late);
      child.off('error', failed).off('exit', stopped);
      // read on with nobody listening, so that the pipes never fill
      for (const pipe of [child.stdout, child.stderr]) pipe.off('data', read).resume();
    };
    child.on('error', failed).on('exit', stopped);
    child.stdout.on('data', read);
    child.stderr.on('data', read);
  });
}

async function stopServer(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((resolve) => { child.once('exit', resolve); });
  // asked first, so that it finishes the write it is in and makes its last commit
  child.kill('SIGTERM');
  const late = setTimeout(() => { console.warn('the server did not stop when asked, and was killed'); child.kill('SIGKILL'); }, 5_000);
  await gone;
  clearTimeout(late);
}

async function startServer(profile, kept, options) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('NEO_')));
  Object.assign(env, { HOME: profile, USERPROFILE: profile, XDG_CONFIG_HOME: path.join(profile, 'xdg', 'config'), GIT_CONFIG_NOSYSTEM: '1' }, options.env);
  const settings = await readJSON(path.join(profile, 'userData', 'settings.json'), {});
  const idle = settings.plugins?.hoard?.git?.idleSeconds;
  const args = [
    path.join(root, 'server/main.ts'), ...await serving(profile, env), '--state', path.join(profile, 'server-state'), '--web', page(),
    // a spec that gave the profile a git name has its commits made in it
    ...(existsSync(path.join(profile, '.gitconfig')) ? [] : ['--author', WRITER]),
    '--librarian', 'Shelf Hand <shelf@example.invalid>', '--port', String(kept.port ?? 0), '--sync-seconds', '0',
    ...(idle ? ['--idle-seconds', String(idle)] : []),
  ];
  const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  running.add(child);
  child.on('exit', () => running.delete(child));
  try {
    return { child, port: await listening(child) };
  } catch (err) {
    child.kill('SIGKILL');
    throw err;
  }
}

/** A glob over a library path, `*` within a name and `**` across folders, as a regular expression's source. */
export const globSource = (pattern) => `^${pattern.split(/(\*\*|\*)/).map((part) => (part === '**' ? '.*' : part === '*' ? '[^/]*' : part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))).join('')}$`;

const FAILED = { status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'failed', message: 'the disk could not be reached' }) };
const REFUSED = { status: 200, contentType: 'application/json', body: JSON.stringify({ result: { ok: false, reason: 'refused', findings: [{ message: 'A tag is left open.' }] }, seq: 0 }) };

/** Keeps a request till `release`; one the page has given up on and sent again takes its place. */
function hold(state, key, route, act) {
  let now = route;
  state.stuck.set(key, (again) => { now = again; });
  state.held.push(() => { state.stuck.delete(key); return act(now); });
}

const WAYS = {
  fail: (state, key, route) => route.fulfill(FAILED),
  refuse: (state, key, route) => route.fulfill(REFUSED),
  hang: (state, key, route) => {
    state.hung.push(route);
    state.stuck.set(key, (again) => state.hung.push(again));
  },
  hold: (state, key, route) => hold(state, key, route, (now) => now.continue()),
  'fail late': (state, key, route) => hold(state, key, route, (now) => now.fulfill(FAILED)),
  'made late': async (state, key, route) => {
    const response = await route.fetch();
    hold(state, key, route, (now) => now.fulfill({ response }));
  },
  // made, and the answer never arrives: the page sends it again, and hears nothing of those either
  lost: async (state, key, route) => {
    await route.fetch();
    state.stuck.set(key, (again) => again.abort());
    await route.abort();
  },
};

async function become(state, route, how) {
  // one key goes with every send of one call (src/web/plugin.ts), so a call stays what it was made
  const key = route.request().headers()['idempotency-key'] ?? `unkeyed ${state.unkeyed++}`;
  try {
    const stuck = state.stuck.get(key);
    if (stuck) await stuck(route);
    else if (how === undefined) await route.continue();
    else if (typeof how === 'object') {
      const response = await route.fetch();
      const body = await response.json();
      await route.fulfill({ response, json: { ...body, result: { ...body.result, ...how } } });
    } else if (WAYS[how]) await WAYS[how](state, key, route);
    else throw new Error(`no way of answering is called ${how}`);
  } catch (err) {
    // the page may be gone, or have given the request up
    console.warn(JSON.stringify({ event: 'test.route-failed', url: route.request().url(), message: err.message }));
  }
}

function opRoute(state, route) {
  const how = state.how;
  const channel = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop());
  const payload = route.request().postDataJSON();
  const passed = how.only && !(payload?.page ?? payload?.id)?.startsWith(how.only);
  return become(state, route, passed ? undefined : how[channel]);
}

function fileRoute(state, route) {
  const file = decodeURIComponent(new URL(route.request().url()).pathname.replace('/v1/files/', ''));
  const saves = route.request().method() === 'PUT' ? state.files : [];
  return become(state, route, saves.find(([source]) => new RegExp(source).test(file))?.[1]);
}

/** Closes a page as a writer closes a window: what it does on the way out is done. */
async function shutPage(page) {
  if (page.isClosed()) return;
  page.once('dialog', (dialog) => { dialog.accept().catch((err) => console.warn(err.message)); });
  const gone = page.waitForEvent('close', { timeout: 5_000 });
  await page.close({ runBeforeUnload: true });
  await gone.catch(() => console.warn('a page did not close when asked'));
}

/** The app as a spec holds it. What Electron's main process has, it has none of: launch.mjs's drivers stand in. */
class BrowserApp {
  #context;
  #server;
  #url;
  #shutting;
  #closed = Promise.withResolvers();
  #routed = new Set();
  ops = { how: {}, files: [], held: [], hung: [], stuck: new Map(), unkeyed: 0 };
  errors = [];

  constructor(context, server, url) {
    this.#context = context;
    this.#server = server;
    this.#url = url;
    context.on('page', (page) => this.#watch(page));
    for (const page of context.pages()) this.#watch(page);
  }

  #watch(page) {
    page.on('pageerror', (e) => this.errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) this.errors.push(m.text()); });
  }

  context() { return this.#context; }
  windows() { return this.#context.pages().filter((page) => !page.isClosed()); }
  async firstWindow() { return this.windows()[0]; }
  waitForEvent(name) {
    if (name === 'close') return this.#closed.promise;
    if (name === 'window') return this.#context.waitForEvent('page');
    throw new Error(`the browser's app has no ${name} event`);
  }
  evaluate() { throw new Error('app.evaluate reaches Electron\'s main process, which the browser run has none of: use a driver of tests/support/launch.mjs'); }
  process() { throw new Error('the browser run has no Electron process'); }

  /** Routes of the context, so that a second tab has them too; none until a spec asks, so a page is else as it is served. */
  async route(glob, take) {
    if (this.#routed.has(glob)) return;
    this.#routed.add(glob);
    await this.#context.route(glob, (route) => take(this.ops, route));
  }

  /** A page opened on the app and ready. */
  async open(page) {
    await page.goto(this.#url);
    // Electron's readiness, and then what a server's answers add to it: the sign-in, and the shelf read
    await page.waitForFunction(() => !!window.neo && document.readyState === 'complete' && typeof openBook === 'function'
      && !document.documentElement.classList.contains('signed-out') && !!library && (!library.shelves.length || document.getElementById('shelves').childElementCount > 0));
    return page;
  }

  close() {
    return (this.#shutting ??= (async () => {
      let timer;
      try {
        for (const page of this.windows()) await shutPage(page);
        await this.#context.unrouteAll({ behavior: 'ignoreErrors' });
        const late = new Promise((_resolve, reject) => { timer = setTimeout(reject, 15_000, new Error('the browser did not close within 15 s')); });
        await Promise.race([this.#context.close(), late]);
      } finally {
        clearTimeout(timer);
        await stopServer(this.#server);
        this.#closed.resolve();
      }
    })());
  }
}

export async function launchProfile(existingProfile, options = {}) {
  if (options.main || options.server) throw new Error('a main script or a sync server is the desktop app\'s own: the browser run has neither');
  const profile = existingProfile ?? await mkdtemp(path.join(tmpdir(), 'neo-test-'));
  let app;
  let server;
  let context;
  try {
    if (!existingProfile) await seedLibrary(profile);
    const startedAt = performance.now();
    const keptIn = path.join(profile, 'browser.json');
    // localStorage belongs to an origin, so a profile keeps its port, and its device with it
    const kept = await readJSON(keptIn, {});
    server = await startServer(profile, kept, options);
    const state = path.join(profile, 'server-state');
    if (!kept.headers) kept.headers = (await (await import('./sign-in.ts')).appDevice(state)).headers;
    await writeFile(keptIn, JSON.stringify({ ...kept, port: server.port }));
    const settings = await readJSON(path.join(profile, 'userData', 'settings.json'), {});
    context = await chromium.launchPersistentContext(path.join(profile, 'chromium'), {
      viewport: VIEWPORT,
      extraHTTPHeaders: kept.headers,
      permissions: ['clipboard-read', 'clipboard-write'],
      // Electron's window has scrollbars that take their width
      ignoreDefaultArgs: ['--hide-scrollbars'],
      headless: options.visible !== true,
      ...(options.userAgent ? { userAgent: options.userAgent } : {}),
      // the page takes its language from the browser, where the desktop takes it from its settings
      ...(settings.uiLanguage ? { locale: settings.uiLanguage } : {}),
    });
    app = new BrowserApp(context, server.child, `http://127.0.0.1:${server.port}/`);
    const first = await app.open(context.pages()[0] ?? await context.newPage());
    console.log(JSON.stringify({ testProfile: profile, startupMs: performance.now() - startedAt }));
    return { app, page: first, profile, errors: app.errors, async close({ remove = true } = {}) {
      await app.close();
      if (remove) await rm(profile, { recursive: true, force: true, maxRetries: 5 });
    } };
  } catch (error) {
    try {
      if (app) await app.close();
      else {
        await context?.close();
        await stopServer(server?.child);
      }
      if (!existingProfile) await rm(profile, { recursive: true, force: true, maxRetries: 5 });
    } catch (cleanupError) {
      console.warn(JSON.stringify({ event: 'test.profile-cleanup-refused', profile, message: cleanupError.message }));
    }
    throw error;
  }
}

const first = (app) => app.windows()[0];

export async function resize(app, page, width, height) {
  await page.setViewportSize({ width, height });
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
}
/** What the click of a menu's item sends to the window, through the listener the page gave onMenu (pocket-bridge.js). Not waited for, as a send is not. */
export const sendMenu = (app, msg) => first(app).evaluate((msg) => { window.pocketMenu(msg); }, msg);
export const editCommand = (app, name) => first(app).evaluate((name) => { document.execCommand(name); }, name);

/** Raw, as Electron's clipboard takes it: the async clipboard cleans HTML of what a spec may be about. */
export const writeClipboard = (app, data) => first(app).evaluate(({ text, html }) => {
  const give = (e) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (text !== undefined) e.clipboardData.setData('text/plain', text);
    if (html !== undefined) e.clipboardData.setData('text/html', html);
  };
  addEventListener('copy', give, true);
  try {
    if (!document.execCommand('copy')) throw new Error('the page would not copy');
  } finally {
    removeEventListener('copy', give, true);
  }
}, data);
export const readClipboard = (app) => first(app).evaluate(async () => {
  const [item] = await navigator.clipboard.read({ unsanitized: ['text/html'] });
  const of = async (type) => (item?.types.includes(type) ? (await item.getType(type)).text() : '');
  return { text: await of('text/plain'), html: await of('text/html') };
});
export const clearClipboard = (app) => first(app).evaluate(() => navigator.clipboard.writeText(''));

export async function answers(app, how) {
  app.ops.how = how;
  await app.route('**/v1/ops/*', opRoute);
}
export async function fileAnswers(app, how) {
  app.ops.files = Object.entries(how).map(([pattern, way]) => [globSource(pattern), way]);
  await app.route('**/v1/files/**', fileRoute);
}
export async function release(app) {
  for (const go of app.ops.held.splice(0)) await go();
}
export const holding = async (app) => app.ops.held.length;

export async function closeWindow(app, page) {
  await shutPage(page);
  // with its last window gone the desktop app has quit, and a second launch of the profile needs that
  if (!app.windows().length) await app.close();
}
export const quit = (app) => app.close();
export const secondWindow = async (app) => app.open(await app.context().newPage());
