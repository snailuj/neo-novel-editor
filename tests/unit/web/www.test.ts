// Rule: `npm run web` leaves a folder a browser can load with nothing missing: every file the
// pages name is there, the bridge loads around Pocket's in the right order, and no bundle asks
// for a node module.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { tempDir } from '../git-support.ts';

const root = fileURLToPath(new URL('../../..', import.meta.url));

test('the built pages name only files the build made', (t) => {
  const out = path.join(tempDir(t, 'neo-web-'), 'www');
  execFileSync(process.execPath, [path.join(root, 'tools', 'web-www.mjs'), '--out', out], { stdio: 'pipe' });
  for (const page of ['index.html', 'capture.html']) {
    const html = fs.readFileSync(path.join(out, page), 'utf8');
    const named = [...html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(named.length > 1, `${page} names its scripts and styles`);
    for (const file of named) assert.ok(fs.existsSync(path.join(out, file)), `${page} names ${file}`);
    assert.match(html, /<title>[^<]*Neohoard/);
    assert.doesNotMatch(html, /<title>[^<]*NEO Pocket/);
  }
  const index = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
  const at = (file: string) => index.indexOf(`src="${file}"`);
  assert.ok(at('web-shell.js') > 0 && at('web-shell.js') < at('pocket-bridge.js'), 'the shell comes before the Pocket bridge');
  assert.ok(at('pocket-bridge.js') < at('web-bridge.js') && at('web-bridge.js') < at('app/core.js'), 'the web bridge comes after it, before the app');
  for (const bundle of ['web-shell.js', 'web-bridge.js', 'capture.js']) {
    assert.doesNotMatch(fs.readFileSync(path.join(out, bundle), 'utf8'), /require\(|from ["']node:|import\(["']node:/, bundle);
  }
});
