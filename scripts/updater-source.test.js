'use strict';

// Rule: every update source the packaged app reads names the fork
// (snailuj/neo-novel-editor), never upstream hughhowey/neo. A fork install
// that looked upstream would download upstream NEO over the fork on its next
// quit. There are two sources: electron-builder writes the publish settings
// under package.json's build into app-update.yml, which electron-updater
// reads; and main.js asks the GitHub API for the latest release (version and
// release page) on the fallback path. Loads main.js the way updater-portable.test.js does.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { test } = require('node:test');

const FORK = { owner: 'snailuj', repo: 'neo-novel-editor' };
const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const source = fs.readFileSync(path.join(root, 'main.js'), 'utf8');

// Runs main.js with a stubbed electron and returns every URL main.js fetched
// while answering Help > Check for Update.
async function urlsFetchedByUpdateCheck({ portable }) {
  const handlers = new Map();
  const fetched = [];
  const autoUpdater = { on() {}, checkForUpdates: async () => ({ updateInfo: { version: '9.9.9' } }) };
  const electron = {
    app: { isPackaged: true, getVersion: () => '1.6.1', commandLine: { appendSwitch() {} }, getPath: () => os.tmpdir(), getLocale: () => 'en', requestSingleInstanceLock: () => true, whenReady: () => ({ then() {} }), on() {} },
    ipcMain: { on() {}, handle: (name, fn) => handlers.set(name, fn) },
    BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
    Menu: { buildFromTemplate: (items) => items, setApplicationMenu() {} },
    dialog: {},
    shell: {},
    utilityProcess: { fork: () => ({ on() {}, postMessage() {} }) },
    screen: {}
  };
  const localRequire = createRequire(path.join(root, 'main.js'));
  const context = vm.createContext({
    require: (name) => {
      if (name === 'electron') return electron;
      if (name === 'electron-updater') return { autoUpdater };
      return localRequire(name);
    },
    __dirname: root,
    process: { platform: 'win32', env: portable ? { PORTABLE_EXECUTABLE_FILE: 'C:\\NEO-portable.exe' } : {}, on() {} },
    console,
    fetch: async (url) => {
      fetched.push(String(url));
      return { ok: true, json: async () => ({ tag_name: 'v9.9.9', html_url: `https://github.com/${FORK.owner}/${FORK.repo}/releases/tag/v9.9.9` }) };
    }
  });
  vm.runInContext(source, context, { filename: path.join(root, 'main.js') });
  await handlers.get('update:check')();
  await new Promise((resolve) => setImmediate(resolve)); // the installed path looks up the release page without awaiting it
  return fetched;
}

// Every publish setting under build, at the top or inside a platform or
// target block (build.win, build.mac, build.nsis ...): electron-builder lets
// any of them override the top-level one for that build.
function publishSettings(build, where = 'build') {
  const found = [];
  for (const [key, value] of Object.entries(build || {})) {
    if (key === 'publish') {
      for (const p of [].concat(value)) found.push({ where: `${where}.publish`, p });
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      found.push(...publishSettings(value, `${where}.${key}`));
    }
  }
  return found;
}

// Each setting must be a full object: a bare "github" would take the owner
// from package.json's repository field instead.
function notTheFork({ p }) {
  return !(p && typeof p === 'object' && p.provider === 'github' && p.owner === FORK.owner && p.repo === FORK.repo);
}

test('electron-updater (app-update.yml, from every build publish setting) reads the fork\'s GitHub releases', () => {
  const settings = publishSettings(pkg.build);
  assert.ok(settings.length > 0, 'package.json build.publish is missing');
  assert.deepEqual(settings.filter(notTheFork), []);
});

test('an upstream publish setting under a platform block is caught', () => {
  const planted = { ...pkg.build, win: { ...pkg.build.win, publish: { provider: 'github', owner: 'hughhowey', repo: 'neo' } } };
  assert.deepEqual(publishSettings(planted).filter(notTheFork).map((s) => s.where), ['build.win.publish']);
  assert.deepEqual(publishSettings({ publish: 'github' }).filter(notTheFork).map((s) => s.where), ['build.publish']);
});

for (const portable of [false, true]) {
  test(`the ${portable ? 'portable' : 'installed'} build's release lookup asks the fork`, async () => {
    const urls = await urlsFetchedByUpdateCheck({ portable });
    assert.ok(urls.length > 0, 'the update check fetched nothing, so this test proves nothing');
    for (const url of urls) {
      assert.equal(url, `https://api.github.com/repos/${FORK.owner}/${FORK.repo}/releases/latest`);
    }
  });
}

test('main.js names no upstream release source', () => {
  assert.doesNotMatch(source, /hughhowey\/neo\/releases/);
});
