// The built tray page names only files the build made, and every input in it has a label.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs, { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const out = path.join(mkdtempSync(path.join(tmpdir(), 'neo-tray-')), 'www');
after(() => { rmSync(path.dirname(out), { recursive: true, force: true }); });

test('npm run web makes the tray page with all it names, and the quick note links to it', () => {
  execFileSync(process.execPath, [path.join(root, 'tools', 'web-www.mjs'), '--out', out], { stdio: 'pipe' });
  const read = (file: string) => fs.readFileSync(path.join(out, file), 'utf8');
  const html = read('waiting.html');
  const named = [...html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="([^"]+)"/g)].map((m) => m[1]!);
  assert.deepEqual(named, ['capture.css', 'waiting.css', 'sign-in.css', 'waiting.js']);
  for (const file of named) assert.ok(fs.existsSync(path.join(out, file)), file);
  assert.match(html, /<title>[^<]*Neohoard/);
  assert.doesNotMatch(read('waiting.js'), /require\(|from ["']node:|import\(["']node:/);
  assert.match(read('capture.html'), /<a href="\/waiting">/);
  const fields = [...html.matchAll(/<(?:input|textarea)\b[^>]*\bid="([^"]+)"/g)].map((m) => m[1]!);
  assert.deepEqual(fields.filter((id) => !html.includes(`<label for="${id}"`)), []);
  assert.ok(fields.length >= 2);
});
