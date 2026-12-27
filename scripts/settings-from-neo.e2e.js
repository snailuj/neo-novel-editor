// Rule: the first time Neohoard opens on a computer that has NEO, it is the app the writer
// left: the same library, the same page and the same key for painted covers, with NEO's own
// folder unchanged. If the settings can't be copied, it says so, and opens nothing until the
// writer decides. The settings are made by the app itself, run in a folder called NEO.
// Run with `xvfb-run -a electron --no-sandbox scripts/settings-from-neo.e2e.js`. Each step is
// a launch of its own: this process starts them, one after another, on one throwaway home.

'use strict';

const { app, dialog } = require('electron');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const STEP = process.env.NEO_E2E_SETTINGS_STEP;
const home = process.env.NEO_E2E_SETTINGS_HOME || fs.mkdtempSync(path.join(os.tmpdir(), 'neo-settings-e2e-'));
const NEO = path.join(home, 'NEO');
const NEOHOARD = path.join(home, 'Neohoard');
const LIBRARY = path.join(home, 'My Books');
const DEFAULT = path.join(home, 'NEO Library');
const RECORD = path.join(NEOHOARD, 'settings-from-NEO.json');

// `answer` is the button pressed if the app asks; `refuse` names the file the disk refuses to write
const STEPS = {
  neo: { userData: NEO },
  early: { userData: NEOHOARD, refuse: 'settings-from-NEO.json', answer: 2 },
  quit: { userData: NEOHOARD, refuse: 'secrets.json', answer: 2 },
  brought: { userData: NEOHOARD },
  again: { userData: NEOHOARD },
  without: { userData: NEOHOARD, refuse: 'secrets.json', answer: 1 },
};

async function step({ userData, refuse, answer }) {
  app.setPath('userData', userData);
  app.setPath('documents', home);
  app.commandLine.appendSwitch('use-mock-keychain');
  app.commandLine.appendSwitch('password-store', 'basic');
  const asked = [];
  dialog.showMessageBoxSync = (options) => { asked.push(options.message); return answer; };
  const tell = (more) => fs.writeFileSync(path.join(home, 'said.json'), JSON.stringify({ asked, ...more }));
  const exit = app.exit;
  app.exit = (code) => { tell({ opened: false }); exit.call(app, code); };
  // the record is written under a temporary name first, so its name only starts the same
  for (const name of refuse ? ['copyFileSync', 'openSync'] : []) {
    const real = fs[name];
    fs[name] = (file, ...rest) => {
      if (path.basename(String(file)).startsWith(refuse)) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      return real(file, ...rest);
    };
  }
  const { BrowserWindow } = require('electron');
  const loadFile = BrowserWindow.prototype.loadFile;
  BrowserWindow.prototype.loadFile = function (file, opts) { return loadFile.call(this, path.resolve(__dirname, '..', file), opts); };
  require('./isolate-test-app.js').hideWindows();
  require('../main.js');

  await app.whenReady();
  let win;
  while (!(win = BrowserWindow.getAllWindows()[0])) await new Promise((resolve) => setTimeout(resolve, 50));
  const page = (code) => win.webContents.executeJavaScript(code);
  if (win.webContents.isLoading()) await new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
  if (STEP === 'neo') await page(`localStorage.setItem('neo-e2e', 'as I left it'); window.neo.setSecret('openai', 'a key')`);
  const seen = {
    look: await page(`localStorage.getItem('neo-e2e')`),
    key: await page(`window.neo.hasSecret('openai')`),
  };
  await require('electron').session.defaultSession.flushStorageData();
  await new Promise((resolve) => setTimeout(resolve, 500));
  tell({ opened: true, ...seen });
  app.quit();
}

function launch(name) {
  fs.rmSync(path.join(home, 'said.json'), { force: true });
  const run = spawnSync(process.execPath, process.argv.slice(1), {
    env: { ...process.env, NEO_E2E_SETTINGS_STEP: name, NEO_E2E_SETTINGS_HOME: home }, encoding: 'utf8', timeout: 90000,
  });
  assert.ok(fs.existsSync(path.join(home, 'said.json')), `the launch "${name}" said nothing:\n${run.stdout}${run.stderr}`);
  return JSON.parse(fs.readFileSync(path.join(home, 'said.json'), 'utf8'));
}

const bytes = (dir) => Object.fromEntries(fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name))
  .map((f) => [path.relative(dir, f), fs.readFileSync(f).toString('base64')]));
const state = () => JSON.parse(fs.readFileSync(RECORD, 'utf8')).state;

let failed = 0;
let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`ok   ${name}`); } catch (err) { failed++; console.log(`FAIL ${name}\n     ${String(err.stack || err).split('\n').join('\n     ')}`); }
}

function main() {
  fs.mkdirSync(NEO);
  fs.mkdirSync(LIBRARY);
  fs.writeFileSync(path.join(NEO, 'settings.json'), JSON.stringify({ libraryDir: LIBRARY }));
  let before;
  check('NEO keeps a library folder, a look and a key', () => {
    assert.deepEqual(launch('neo'), { asked: [], opened: true, look: 'as I left it', key: true });
    assert.ok(fs.existsSync(path.join(LIBRARY, 'library.json')));
    before = bytes(NEO);
  });
  check('a copy that can\'t even begin is told, and leaves no record', () => {
    const said = launch('early');
    assert.deepEqual({ ...said, asked: said.asked.length }, { asked: 1, opened: false });
    assert.equal(fs.existsSync(RECORD), false);
  });
  check('it is tried again at the next open. A copy the disk refuses is told, and quitting opens nothing', () => {
    const said = launch('quit');
    assert.equal(said.opened, false);
    assert.equal(said.asked.length, 1);
    assert.match(said.asked[0], /couldn't copy your settings/);
    assert.equal(state(), 'copying');
    assert.equal(fs.existsSync(path.join(NEOHOARD, 'settings.json')), false);
  });
  check('the next open brings them: the look, the key and the library', () => {
    assert.deepEqual(launch('brought'), { asked: [], opened: true, look: 'as I left it', key: true });
    assert.equal(state(), 'copied');
    assert.equal(JSON.parse(fs.readFileSync(path.join(NEOHOARD, 'settings.json'), 'utf8')).libraryDir, LIBRARY);
    assert.match(fs.readFileSync(path.join(NEOHOARD, 'neo-errors.log'), 'utf8'), /settings from NEO\] copied from/);
  });
  check('and the one after is an ordinary open', () => {
    const at = fs.readFileSync(RECORD, 'utf8');
    assert.deepEqual(launch('again'), { asked: [], opened: true, look: 'as I left it', key: true });
    assert.equal(fs.readFileSync(RECORD, 'utf8'), at);
  });
  check('no other library was made, and NEO\'s folder is the same, byte for byte', () => {
    assert.equal(fs.existsSync(DEFAULT), false);
    assert.deepEqual(bytes(NEO), before);
  });
  check('a writer who opens without them starts afresh, and is not asked again', () => {
    fs.rmSync(NEOHOARD, { recursive: true });
    const said = launch('without');
    assert.deepEqual({ ...said, asked: said.asked.length }, { asked: 1, opened: true, look: null, key: false });
    assert.equal(state(), 'declined');
    assert.deepEqual(launch('again'), { asked: [], opened: true, look: null, key: false });
    assert.deepEqual(bytes(NEO), before);
  });
  try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* the system clears its temp folder */ }
  console.log(`${passed} passed, ${failed} failed`);
  app.exit(failed ? 1 : 0);
}

if (STEP) step(STEPS[STEP]).catch((err) => { console.error(err); app.exit(1); });
else main();
