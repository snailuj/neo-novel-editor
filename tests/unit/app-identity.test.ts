// Rule: a Neohoard install and an upstream NEO install never take each other's place, on any
// system. appId alone does not give that. electron-builder takes the Windows install folder
// and the updater's download folder from package.json's name, and the program, its shortcut
// and the Mac app from productName; Electron takes the settings folder from productName.
// With only a new appId, both Windows installers would still unpack into Programs\neo.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

type Json = { [key: string]: unknown };

const read = (file: string) => JSON.parse(readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')) as Json;
const pkg = read('package.json');

const UPSTREAM = ['com.hughhowey.neo', 'neo'];
// Every setting that names the app to the system, at the top of build or in one platform's block
const NAMING = ['appId', 'name', 'productName', 'executableName', 'guid', 'shortcutName', 'menuCategory', 'packageName'];

function identities(block: Json, where: string): { where: string; value: string }[] {
  return Object.entries(block).flatMap(([key, value]) => {
    if (NAMING.includes(key) && typeof value === 'string') return [{ where: `${where}.${key}`, value }];
    if (value && typeof value === 'object' && !Array.isArray(value)) return identities(value as Json, `${where}.${key}`);
    return [];
  });
}

// Folders on Windows and the Mac ignore case, so "Neo" would still be upstream's folder
const upstreams = (found: { where: string; value: string }[]) =>
  found.filter(({ value }) => UPSTREAM.includes(value.toLowerCase())).map(({ where }) => where);

const all = () => [
  { where: 'name', value: String(pkg.name) },
  { where: 'productName', value: String(pkg.productName) },
  ...identities(pkg.build as Json, 'build'),
];

test('nothing that names the app to the system is upstream NEO\'s', () => {
  const found = all();
  for (const needed of ['name', 'productName', 'build.appId', 'build.productName']) {
    assert.ok(found.some(({ where, value }) => where === needed && value !== 'undefined'), `${needed} is missing`);
  }
  assert.deepEqual(upstreams(found), []);
});

test('an upstream name in one platform\'s block is caught', () => {
  assert.deepEqual(upstreams(identities({ appId: 'x.y.z', win: { appId: 'com.hughhowey.neo' }, nsis: { shortcutName: 'Neo' } }, 'build')),
    ['build.win.appId', 'build.nsis.shortcutName']);
});

test('the packaged app and a run from source keep their settings in one folder', () => {
  assert.equal((pkg.build as Json).productName, pkg.productName);
});

test('package-lock.json names the same package', () => {
  const lock = read('package-lock.json');
  assert.equal(lock.name, pkg.name);
  assert.equal(((lock.packages as Json)[''] as Json).name, pkg.name);
});
