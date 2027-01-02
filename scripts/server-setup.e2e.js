// The server address is asked for at launch until one is set. Rule: only an address where a
// hoard server answers is kept; a refused one says what happened and what to do, keeps what
// was typed, and leaves the keys in the dialog; once connected, the library's files reach the
// server with no further step. A server that lets in only devices it knows is given a code, once:
// its key is kept in the system's encryption or not at all.
// Run with `xvfb-run -a electron --no-sandbox scripts/server-setup.e2e.js`.

'use strict';

const { app, BrowserWindow, safeStorage } = require('electron');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `neo-server-setup-test-${process.pid}-`));
app.setPath('userData', path.join(tmp, 'app'));
app.setPath('documents', tmp);
const LIB = path.join(tmp, 'NEO Library');
fs.mkdirSync(LIB);
fs.writeFileSync(path.join(LIB, 'library.json'), JSON.stringify({
  authorName: 'Ada', penNames: [], firstRunDone: true, hintShown: true,
  shelves: [{ id: 'shelf-1', name: 'Works in Progress', bookIds: [] }]
}));
const loadFile = BrowserWindow.prototype.loadFile;
BrowserWindow.prototype.loadFile = function (file, opts) {
  return loadFile.call(this, path.resolve(__dirname, '..', file), opts);
};
const errors = [];
app.on('web-contents-created', (_e, contents) => {
  contents.on('console-message', (...args) => {
    const msg = typeof args[0] === 'object' && args[0] && 'message' in args[0] ? args[0].message : args[2];
    if (/Uncaught|is not defined|before initialization|server setup/.test(String(msg))) errors.push(String(msg));
  });
});
require('./isolate-test-app.js').hideWindows();
delete process.env.NEO_SERVER; // this test is the one that asks
require('../main.js');

const tick = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));

// the container these run in has no keyring, so the system's encryption is stood in for
const system = { backend: 'gnome_libsecret', encrypts: true };
const turned = (bytes) => Buffer.from(bytes).map((b) => b ^ 0x5a);
Object.assign(safeStorage, {
  isEncryptionAvailable: () => system.encrypts, getSelectedStorageBackend: () => system.backend,
  encryptString: (text) => turned(text), decryptString: (bytes) => turned(bytes).toString('utf8')
});

// what a file holds; null for one the running app has locked, as Windows does for some of Chromium's own
function held(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch (err) {
    if (!['EBUSY', 'EPERM', 'EACCES'].includes(err.code)) throw err;
    console.log(`     not read, the app has it locked: ${path.relative(tmp, file)}`);
    return null;
  }
}

// a hoard server on a loopback port, over a throwaway repo; `asks`: only devices it knows get in
async function startHoard(name, asks) {
  const repo = path.join(tmp, name);
  const state = path.join(tmp, `${name}-state`);
  execFileSync('git', ['init', '-q', repo]);
  const { openTree } = require('../server/tree.ts');
  const { createServer } = require('../server/http.ts');
  const { openSignIn } = require('../server/sign-in.ts');
  const log = () => {};
  const tree = await openTree({ repo, library: 'library', state, log });
  const server = createServer(tree, { log, signIn: asks ? await openSignIn({ state, log, checkAfterMinutes: 30, checkEveryHours: 12 }) : 'open-for-tests' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { tree, server, state, url: `http://127.0.0.1:${server.address().port}` };
}

async function main() {
  await app.whenReady();
  let failed = 0;
  let passed = 0;
  let hoard = null;
  let locked = null;
  try {
    hoard = await startHoard('hoard', false);
    locked = await startHoard('locked', true);
    let win;
    while (!(win = BrowserWindow.getAllWindows()[0])) await tick(50);
    const wc = win.webContents;
    const js = (code) => wc.executeJavaScript(code, true);
    while (!(await js(`!!document.querySelector('.server-setup')`).catch(() => false))) await tick(50);
    const check = async (name, fn) => {
      try { await fn(); passed++; console.log('ok   ' + name); } catch (err) { failed++; console.log('FAIL ' + name + '\n     ' + (err && err.message || err)); }
    };
    const submit = async (value, code = '') => {
      await js(`(() => { const i = document.getElementById('ss-url'); i.value = ${JSON.stringify(value)}; document.getElementById('ss-code').value = ${JSON.stringify(code)}; document.querySelector('.server-setup form').requestSubmit(); })()`);
      while (await js(`document.querySelector('.ss-connect') && document.querySelector('.ss-connect').disabled`)) await tick(50);
    };
    const shown = () => js(`JSON.stringify({ open: !!document.querySelector('.server-setup'), error: document.getElementById('ss-error') && !document.getElementById('ss-error').hidden ? document.getElementById('ss-error').textContent : null, invalid: document.getElementById('ss-url') && document.getElementById('ss-url').getAttribute('aria-invalid'), described: document.getElementById('ss-url') && document.getElementById('ss-url').getAttribute('aria-describedby'), value: document.getElementById('ss-url') && document.getElementById('ss-url').value, focus: document.activeElement && document.activeElement.id })`).then(JSON.parse);

    await check('with no server set, the dialog asks for the address with the field focused and labelled', async () => {
      const s = await shown();
      assert.equal(s.open, true);
      assert.equal(s.focus, 'ss-url');
      assert.equal(await js(`document.querySelector('label[for=ss-url]').textContent`), 'Server address');
      assert.equal(await js(`document.querySelector('.server-setup [role=dialog]').getAttribute('aria-modal')`), 'true');
    });
    await check('an address that is not one is refused with the next step, and what was typed stays', async () => {
      await submit('argos');
      const s = await shown();
      assert.match(s.error, /not a web address.*Connect/);
      assert.equal(s.invalid, 'true');
      assert.match(s.described, /ss-error/);
      assert.equal(s.value, 'argos');
      assert.equal(s.focus, 'ss-url');
    });
    await check('an address with nothing answering says so', async () => {
      await submit('http://127.0.0.1:9');
      assert.match((await shown()).error, /No server answered/);
    });
    await check('Tab keeps the keys inside the dialog', async () => {
      const ids = [];
      for (let i = 0; i < 4; i++) {
        wc.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
        await tick(60);
        ids.push(await js(`document.activeElement.id || document.activeElement.className`));
      }
      assert.ok(ids.every((id) => /ss-/.test(id)), ids.join(', '));
    });
    await check('a hoard server is accepted: the dialog closes, the writer is told, and the address is kept', async () => {
      await submit(hoard.url + '/');
      const s = await shown();
      assert.equal(s.open, false);
      assert.match(await js(`document.getElementById('hint').textContent`), /Connected to http:\/\/127\.0\.0\.1/);
      assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'app', 'settings.json'), 'utf8')).server, hoard.url);
    });
    await check('the library reaches the server with no further step', async () => {
      let listed = [];
      for (let i = 0; i < 100 && !listed.includes('library.json'); i++) { await tick(100); listed = hoard.tree.changes(0, 5000).changes.map((c) => c.path); }
      assert.ok(listed.includes('library.json'), listed.join(', '));
    });
    await check('a book written after connecting is sent in the background', async () => {
      const bookId = await js(`(async () => {
        await addImportedBooks([{ name: 'Synced Book', chapters: [{ title: 'One', paras: [{ text: 'Words for the server.' }] }] }], library.shelves[0]);
        const ids = library.shelves[0].bookIds; return ids[ids.length - 1];
      })()`);
      let listed = [];
      const sent = () => listed.includes(bookId + '/book.json') && listed.some((p) => p.startsWith(bookId + '/chapters/'));
      for (let i = 0; i < 100 && !sent(); i++) { await tick(100); listed = hoard.tree.changes(0, 5000).changes.map((c) => c.path); }
      assert.ok(listed.includes(bookId + '/book.json'), listed.join(', '));
      assert.ok(listed.some((p) => p.startsWith(bookId + '/chapters/')), listed.join(', '));
    });
    await check('Not now and Escape close the dialog without keeping anything', async () => {
      await js('showServerSetup()');
      await tick(100);
      wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
      await tick(100);
      assert.equal((await shown()).open, false);
      await js('showServerSetup()');
      await tick(100);
      await js(`document.querySelector('.ss-later').click()`);
      assert.equal((await shown()).open, false);
    });
    const KEY = path.join(tmp, 'app', 'server-key.json');
    const { codeFor } = require('../tests/support/sign-in-browser.ts');
    const { openFiles } = require('../server/sign-in/files.ts');
    const known = async () => (await (await openFiles(locked.state, () => {})).devices()).devices;
    const codePart = () => js(`JSON.stringify({ shown: !!document.getElementById('ss-code') && document.getElementById('ss-code').checkVisibility(), invalid: document.getElementById('ss-code').getAttribute('aria-invalid'), value: document.getElementById('ss-code').value, url: document.getElementById('ss-url').value })`).then(JSON.parse);
    await check('a server that lets in only devices it knows has its code asked for, and a wrong one is said to be', async () => {
      await js('showServerSetup()');
      assert.equal((await codePart()).shown, false);
      await submit(locked.url);
      let s = await shown();
      assert.deepEqual([s.open, s.error, s.focus], [true, null, 'ss-code']);
      assert.equal((await codePart()).shown, true);
      await submit(locked.url, 'zzzzz zzzzz');
      s = await shown();
      assert.match(s.error, /That code did not work/);
      assert.deepEqual([s.invalid, s.focus], [null, 'ss-code']);
      assert.deepEqual(await codePart(), { shown: true, invalid: 'true', value: 'zzzzz zzzzz', url: locked.url });
      assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'app', 'settings.json'), 'utf8')).server, hoard.url);
      assert.equal(fs.existsSync(KEY), false);
    });
    await check('with the right code it is connected, its key is kept encrypted, and the library goes up', async () => {
      await submit(locked.url, await codeFor(locked.state, 'app'));
      assert.equal((await shown()).open, false);
      assert.match(await js(`document.getElementById('hint').textContent`), /Your library is syncing/);
      assert.deepEqual((await known()).map((d) => d.kind), ['app']);
      const { value } = JSON.parse(fs.readFileSync(KEY, 'utf8'));
      const { server, token } = JSON.parse(turned(Buffer.from(value, 'base64')).toString('utf8'));
      assert.equal(server, locked.url);
      assert.ok(token.length >= 32);
      const written = new Map(fs.readdirSync(path.join(tmp, 'app'), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).map((file) => [file, held(file)]));
      assert.ok(written.get(KEY) && written.get(path.join(tmp, 'app', 'settings.json')), 'the app\'s own files are read');
      assert.deepEqual([...written].filter(([, text]) => text?.includes(token)).map(([file]) => file), [], 'the key is written as it is');
      let listed = [];
      for (let i = 0; i < 100 && !listed.includes('library.json'); i++) { await tick(100); listed = locked.tree.changes(0, 5000).changes.map((c) => c.path); }
      assert.ok(listed.includes('library.json'), listed.join(', '));
    });
    await check('at launch nothing is asked of a computer the server knows, and one it does not is asked for a code', async () => {
      await js('askForServer()');
      assert.equal((await shown()).open, false);
      const files = await openFiles(locked.state, () => {});
      for (const { id } of await known()) await files.removeDevice(id);
      await js('askForServer()');
      const s = await shown();
      assert.deepEqual([s.open, s.error, s.focus, s.value], [true, null, 'ss-code', locked.url]);
    });
    await check('where the system encrypts nothing the key is not written, and the writer is told', async () => {
      const before = fs.readFileSync(KEY, 'utf8');
      // Linux also says that it encrypts when it would only scramble
      const nothing = [{ encrypts: false }, ...(process.platform === 'linux' ? [{ encrypts: true, backend: 'basic_text' }] : [])];
      for (const way of nothing) {
        Object.assign(system, way);
        if (!(await shown()).open) await js('askForServer()');
        await submit(locked.url, await codeFor(locked.state, 'app'));
        assert.equal((await shown()).open, false);
        assert.match(await js(`document.getElementById('hint').textContent`), /asks for a new code the next time it starts/);
        assert.equal(fs.readFileSync(KEY, 'utf8'), before);
        await js('askForServer()');
        assert.equal((await shown()).open, false);
        const files = await openFiles(locked.state, () => {});
        for (const { id } of await known()) await files.removeDevice(id);
      }
    });
    await check('no uncaught error on the way', async () => assert.deepEqual(errors, []));
  } catch (err) {
    failed++;
    console.error(err);
  } finally {
    console.log(`\n${passed} passed, ${failed} failed`);
    for (const one of [hoard, locked]) if (one) { one.server.closeAllConnections(); one.server.close(); }
    app.exit(failed ? 1 : 0);
  }
}
main();
