// Rule: `npm run web` leaves a folder a browser can load with nothing missing: every file the
// pages name is there, the bridge loads around Pocket's in the right order, and no bundle asks
// for a node module.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs, { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../..', import.meta.url));

/** One build for the tests of this file. */
const out = path.join(mkdtempSync(path.join(tmpdir(), 'neo-web-')), 'www');
before(() => { execFileSync(process.execPath, [path.join(root, 'tools', 'web-www.mjs'), '--out', out], { stdio: 'pipe' }); });
after(() => { rmSync(path.dirname(out), { recursive: true, force: true }); });
const built = (file: string) => fs.readFileSync(path.join(out, file));
const text = (file: string) => built(file).toString('utf8');

test('the built pages name only files the build made', () => {
  for (const page of ['index.html', 'capture.html']) {
    const html = fs.readFileSync(path.join(out, page), 'utf8');
    const named = [...html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(named.length > 1, `${page} names its scripts and styles`);
    for (const file of named) assert.ok(fs.existsSync(path.join(out, file)), `${page} names ${file}`);
    assert.match(html, /<title>[^<]*Neohoard/);
    assert.doesNotMatch(html, /<title>[^<]*NEO Pocket/);
  }
  const index = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
  assert.match(index, /<h1>Neohoard<\/h1>/, 'the shelf is headed with the name the app goes by');
  const at = (file: string) => index.indexOf(`src="${file}"`);
  assert.ok(at('web-shell.js') > 0 && at('web-shell.js') < at('pocket-bridge.js'), 'the shell comes before the Pocket bridge');
  assert.ok(at('pocket-bridge.js') < at('web-bridge.js') && at('web-bridge.js') < at('app/core.js'), 'the web bridge comes after it, before the app');
  for (const file of ['plugins.js', 'split-column.js', 'notes-screen.js']) assert.ok(at('web-bridge.js') < at(file) && at(file) < at('app/core.js'), `${file} comes after the bridge, before the app`);
  for (const id of ['places', 'notes-view', 'notes-list', 'notes-section', 'notes-tabs', 'notes-page', 'notes-all', 'split-column', 'split-body']) assert.equal(index.split(` id="${id}"`).length, 2, `one #${id}`);
  for (const file of ['renderer.js', 'style.css']) assert.ok(built(`plugins/hoard/${file}`).length > 1000, `the plugin's ${file}`);
  for (const bundle of ['web-shell.js', 'web-bridge.js', 'capture.js', 'plugins/hoard/renderer.js']) {
    assert.doesNotMatch(fs.readFileSync(path.join(out, bundle), 'utf8'), /require\(|from ["']node:|import\(["']node:/, bundle);
  }
});

// Rule: each page names a manifest of its own, every icon named is there at the size it is said
// to be, and the two installed apps differ in name, identity and picture.
const size = (png: Buffer) => [png.subarray(1, 4).toString(), png.readUInt32BE(16), png.readUInt32BE(20)];
/** The PNG's colour type: 2 is opaque colour, which iOS needs or it paints the gaps black. */
const colourType = (png: Buffer) => png.readUInt8(25);
const meta = (html: string, name: string) => [...html.matchAll(new RegExp(`<meta name="${name}"( media="([^"]*)")? content="([^"]*)"`, 'g'))].map((m) => [m[2] ?? '', m[3]]);
const link = (html: string, rel: string) => [...html.matchAll(new RegExp(`<link rel="${rel}" href="([^"]+)"`, 'g'))].map((m) => m[1]);

const PAGES = [
  { page: 'index.html', manifest: 'app.webmanifest', name: 'Neohoard', start: '/', icon: 'app' },
  { page: 'capture.html', manifest: 'capture.webmanifest', name: 'Quick note', start: '/capture', icon: 'capture' },
];

for (const { page, manifest, name, start, icon } of PAGES) {
  test(`${page} can be put on a home screen as ${name}`, () => {
    const html = text(page);
    assert.deepEqual(link(html, 'manifest'), [manifest]);
    const got = JSON.parse(text(manifest));
    assert.deepEqual([got.name, got.id, got.start_url, got.scope, got.display], [name, start, start, start, 'standalone']);
    assert.deepEqual(got.icons.map((i: { src: string; sizes: string; type: string }) => [i.src, i.sizes, i.type]), [
      [`/icons/${icon}-192.png`, '192x192', 'image/png'], [`/icons/${icon}-512.png`, '512x512', 'image/png'],
    ]);
    for (const px of [192, 512]) assert.deepEqual(size(built(`icons/${icon}-${px}.png`)), ['PNG', px, px]);
    assert.deepEqual(link(html, 'apple-touch-icon'), [`icons/${icon}-180.png`]);
    assert.deepEqual([...size(built(`icons/${icon}-180.png`)), colourType(built(`icons/${icon}-180.png`))], ['PNG', 180, 180, 2]);
    assert.deepEqual(meta(html, 'apple-mobile-web-app-capable'), [['', 'yes']]);
    assert.deepEqual(meta(html, 'apple-mobile-web-app-title'), [['', name]]);
    assert.deepEqual(meta(html, 'apple-mobile-web-app-status-bar-style'), [['', 'default']]);
  });
}

test('the main app offers the quick note as a shortcut, and the two have pictures of their own', () => {
  assert.deepEqual(JSON.parse(text('app.webmanifest')).shortcuts.map((s: { name: string; url: string }) => [s.name, s.url]), [['Quick note', '/capture']]);
  for (const px of [180, 192, 512]) assert.notDeepEqual(built(`icons/app-${px}.png`), built(`icons/capture-${px}.png`), `${px}`);
});

// Rule: the bar the phone draws around a page is given the page's own ground, light and dark.
test('each page says what colour its bar is', () => {
  assert.deepEqual(meta(text('capture.html'), 'theme-color'), [['(prefers-color-scheme: light)', '#efede8'], ['(prefers-color-scheme: dark)', '#191919']]);
  // the writing page's light and dark are the app's own page themes, which the bridge follows
  assert.deepEqual(meta(text('index.html'), 'theme-color'), [['', '#191919']]);
});

// Rule: the worker's own script changes when any file it holds changes, and at no other time, so a
// phone takes up a build exactly when the quick note is different.
test('the worker is renamed by a change to any file it holds, and by no other', () => {
  const worker = () => { execFileSync(process.execPath, [path.join(root, 'tools', 'web-capture-sw.mjs'), out], { stdio: 'pipe' }); return text('capture-sw.js'); };
  const first = text('capture-sw.js');
  assert.equal(worker(), first, 'the same files make the same worker');
  const changed = (file: string) => {
    const was = built(file);
    fs.appendFileSync(path.join(out, file), ' ');
    const got = worker();
    fs.writeFileSync(path.join(out, file), was);
    return got !== first;
  };
  const held = ['capture.html', 'capture.css', 'capture.js', 'capture.webmanifest', 'fonts/gelasio-latin-400-normal.ttf', 'icons/capture-180.png', 'icons/capture-192.png', 'icons/capture-512.png', 'sign-in.css'];
  assert.deepEqual(held.map((file) => [file, changed(file)]), held.map((file) => [file, true]));
  for (const file of ['index.html', 'web-bridge.js', 'app.webmanifest', 'icons/app-192.png']) assert.equal(changed(file), false, file);
  assert.equal(worker(), first);
});
