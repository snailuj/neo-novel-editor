'use strict';

// Rule: a trial copies the library the writer really uses, whether or not Neohoard has been
// opened since it got a settings folder of its own.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { productName } = require('../package.json');
const { realSettings } = require('./real-settings.js');

test('the settings are Neohoard\'s own, or NEO\'s until it has some, or none', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-real-settings-'));
  const appData = path.join(home, 'Library', 'Application Support'); // a Mac's; the others are told
  const was = { ...process.env };
  const put = (name) => {
    fs.mkdirSync(path.join(appData, name), { recursive: true });
    fs.writeFileSync(path.join(appData, name, 'settings.json'), JSON.stringify({ libraryDir: name }));
  };
  Object.assign(process.env, { HOME: home, APPDATA: appData, XDG_CONFIG_HOME: appData });
  try {
    assert.deepEqual(realSettings(), {});
    put('NEO');
    assert.deepEqual(realSettings(), { libraryDir: 'NEO' });
    put(productName);
    assert.deepEqual(realSettings(), { libraryDir: productName });
  } finally {
    for (const name of ['HOME', 'APPDATA', 'XDG_CONFIG_HOME']) if (was[name] === undefined) delete process.env[name]; else process.env[name] = was[name];
    fs.rmSync(home, { recursive: true, force: true });
  }
});
