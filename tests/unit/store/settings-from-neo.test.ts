import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mock, test } from 'node:test';
import { bringSettingsFromNeo, declineSettingsFromNeo } from '../../../src/store/index.ts';

// Rules: the first time Neohoard opens on a computer, it has every setting NEO had, or it
// says it could not get them. It copies once, never over settings of its own, and NEO's
// folder is the same afterwards, byte for byte.

const KEPT: Record<string, string> = {
  'settings.json': '{"libraryDir":"D:\\\\Books","server":"http://here"}',
  'secrets.json': '{"openai":{"enc":true,"value":"abc"}}',
  'secrets.json.bak': '{}',
  'Local State': '{"os_crypt":{"encrypted_key":"k"}}',
  'Local Storage/leveldb/000003.log': 'look=night',
  'Local Storage/leveldb/CURRENT': 'MANIFEST-1',
  'Unsaved/book-a-ch-1.html': '<p>words nobody else has</p>',
  'hoard/vaults.json': '{"last":"D:\\\\Books","names":{}}',
};
const LEFT: Record<string, string> = {
  'Local Storage/leveldb/LOCK': '', 'Cache/data_0': 'x', 'hoard/gitattributes': 'x', 'neo-errors.log': 'x', SingletonCookie: '1',
};

const put = (dir: string, files: Record<string, string>) => {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
};
const files = (dir: string): Record<string, string> => !fs.existsSync(dir) ? {} : Object.fromEntries(
  fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name))
    .map((f) => [path.relative(dir, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')] as const).sort(([a], [b]) => a < b ? -1 : 1),
);
const RECORD = 'settings-from-NEO.json';
const settings = (dir: string) => Object.fromEntries(Object.entries(files(dir)).filter(([name]) => !name.startsWith(RECORD)));
const sorted = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a < b ? -1 : 1));
const state = (dir: string) => JSON.parse(files(dir)[RECORD] ?? '{}').state;

function computer({ neo = { ...KEPT, ...LEFT } as Record<string, string>, own = {} as Record<string, string> } = {}) {
  const base = fs.mkdtempSync(path.join(tmpdir(), 'neo-settings-'));
  const from = path.join(base, 'NEO');
  const to = path.join(base, 'Neohoard');
  put(from, neo);
  put(to, own);
  return { from, to, before: files(from) };
}

test('the first open copies every setting and nothing else, and NEO\'s folder is unchanged', () => {
  // Electron has made the folder, and the lock's files in it, by the time this runs
  for (const own of [{}, { SingletonCookie: '2' }] as Record<string, string>[]) {
    const c = computer({ own });
    const out = bringSettingsFromNeo(c.to);
    assert.equal(out.outcome, 'copied');
    assert.deepEqual(settings(c.to), sorted({ ...KEPT, ...own }));
    assert.equal(state(c.to), 'copied');
    assert.deepEqual(files(c.from), c.before);
  }
});

test('a folder Neohoard has used is left alone, whichever of its settings it has', () => {
  for (const name of Object.keys(KEPT).filter((n) => n !== 'Local State')) {
    const own = { [name]: 'its own', 'Local State': 'its own key' };
    const c = computer({ own });
    assert.equal(bringSettingsFromNeo(c.to).outcome, 'not needed', name);
    assert.deepEqual(files(c.to), sorted(own));
  }
});

test('a failure too early to be recorded is not forgotten, though Chromium leaves its Local State behind', () => {
  // On Windows Chromium writes Local State as the app quits, even from the "couldn't copy" message
  const c = computer();
  assert.ok(failingAt('openSync', 1, () => assert.equal(bringSettingsFromNeo(c.to).outcome, 'failed')));
  assert.equal(state(c.to), undefined);
  put(c.to, { 'Local State': '{"os_crypt":{"encrypted_key":"new"}}' });
  assert.equal(bringSettingsFromNeo(c.to).outcome, 'copied');
  assert.deepEqual(settings(c.to), sorted(KEPT));
});

test('NEO\'s settings that can\'t be read are a failure, never a reason to start afresh', () => {
  const real = fs.lstatSync;
  for (const name of ['settings.json', 'Local Storage', 'Unsaved']) {
    const c = computer();
    const m = mock.method(fs, 'lstatSync', ((f: string) => {
      if (f === path.join(c.from, name)) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      return real(f);
    }) as never);
    try { assert.equal(bringSettingsFromNeo(c.to).outcome, 'failed', name); } finally { m.mock.restore(); }
    assert.deepEqual(settings(c.to), {}, name);
  }
});

test('the record says "copying" from before the first setting lands until after the last', () => {
  const c = computer();
  const real = fs.copyFileSync;
  const seen: string[] = [];
  const m = mock.method(fs, 'copyFileSync', ((from: string, to: string) => { seen.push(state(c.to)); real(from, to); seen.push(state(c.to)); }) as never);
  try { bringSettingsFromNeo(c.to); } finally { m.mock.restore(); }
  assert.equal(seen.length, 2 * Object.keys(KEPT).length);
  assert.deepEqual([...new Set(seen)], ['copying']);
  assert.equal(state(c.to), 'copied');
});

test('a copy is made once: later changes in NEO, or settings deleted from Neohoard, bring no second one', () => {
  const c = computer();
  bringSettingsFromNeo(c.to);
  put(c.from, { 'settings.json': 'changed since' });
  for (const name of fs.readdirSync(c.to)) if (name !== RECORD) fs.rmSync(path.join(c.to, name), { recursive: true });
  assert.equal(bringSettingsFromNeo(c.to).outcome, 'not needed');
  assert.deepEqual(settings(c.to), {});
});

test('with no settings of NEO\'s there is nothing to do, and nothing is written', () => {
  for (const neo of [{}, { 'Cache/data_0': 'x', 'neo-errors.log': 'x' }] as Record<string, string>[]) {
    const c = computer({ neo });
    assert.equal(bringSettingsFromNeo(c.to).outcome, 'not needed');
    assert.deepEqual(files(c.to), {});
  }
});

test('any other settings folder, such as a trial\'s, takes nothing', () => {
  const c = computer();
  const trial = path.join(path.dirname(c.to), 'settings');
  assert.equal(bringSettingsFromNeo(trial).outcome, 'not needed');
  assert.equal(fs.existsSync(trial), false);
});

const refusal = () => Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
// fs fails at its nth call of `name`; returns whether it got that far
function failingAt(name: 'copyFileSync' | 'renameSync' | 'mkdirSync' | 'readdirSync' | 'openSync', n: number, run: () => void): boolean {
  const real = fs[name] as (...a: unknown[]) => unknown;
  let calls = 0;
  const m = mock.method(fs, name, ((...a: unknown[]) => { if (++calls === n) throw refusal(); return real(...a); }) as never);
  try { run(); } finally { m.mock.restore(); }
  return calls >= n;
}

test('a disk that refuses at any step is reported, leaves none of the settings, and the next open copies them all', () => {
  let failed = 0;
  for (const name of ['copyFileSync', 'renameSync', 'mkdirSync', 'readdirSync', 'openSync'] as const) {
    for (let n = 1; ; n++) {
      const c = computer();
      let out!: ReturnType<typeof bringSettingsFromNeo>;
      if (!failingAt(name, n, () => { out = bringSettingsFromNeo(c.to); })) break;
      const at = `${name} ${n}`;
      if (out.outcome === 'copied') { // a refusal that costs nothing, such as pushing the folder to disk
        assert.deepEqual(settings(c.to), sorted(KEPT), at);
        continue;
      }
      failed++;
      assert.equal(out.outcome, 'failed', at);
      assert.match(out.outcome === 'failed' ? out.error.message : '', /EBUSY/);
      assert.deepEqual(settings(c.to), {}, at);
      assert.deepEqual(files(c.from), c.before, at);
      assert.equal(bringSettingsFromNeo(c.to).outcome, 'copied', at);
      assert.deepEqual(settings(c.to), sorted(KEPT), at);
    }
  }
  assert.ok(failed > 10, `only ${failed} refusals were tried`);
});

test('a copy cut short by a crash is made again, over what it left', () => {
  const c = computer({ own: { [RECORD]: '{"state":"copying"}', 'settings.json': '{"half":', 'Unsaved/other.html': 'x' } });
  assert.equal(bringSettingsFromNeo(c.to).outcome, 'copied');
  assert.deepEqual(settings(c.to), sorted(KEPT));
});

test('settings that were there at a failed copy and are gone now are not taken for a new computer', () => {
  const c = computer({ neo: {}, own: { [RECORD]: '{"state":"copying"}' } });
  assert.equal(bringSettingsFromNeo(c.to).outcome, 'failed');
});

test('a folder in use is never cleared, even when its record can\'t be read', () => {
  const own = { [RECORD]: '{"state":"copied"}', 'settings.json': 'mine', 'Unsaved/a.html': 'my words' };
  const c = computer({ own });
  const m = mock.method(fs, 'readFileSync', (() => { throw refusal(); }) as never);
  try { assert.equal(bringSettingsFromNeo(c.to).outcome, 'failed'); } finally { m.mock.restore(); }
  assert.deepEqual(files(c.to), sorted(own));
  const spoiled = computer({ own: { ...own, [RECORD]: 'not json' } });
  assert.equal(bringSettingsFromNeo(spoiled.to).outcome, 'not needed');
  assert.deepEqual(settings(spoiled.to), { 'Unsaved/a.html': 'my words', 'settings.json': 'mine' });
});

test('after the writer opens without them, no copy is made', () => {
  const c = computer();
  failingAt('copyFileSync', 2, () => bringSettingsFromNeo(c.to));
  declineSettingsFromNeo(c.to);
  assert.equal(bringSettingsFromNeo(c.to).outcome, 'not needed');
  assert.deepEqual(settings(c.to), {});
  assert.equal(state(c.to), 'declined');
});

test('opening without them opens with none of them, even if the failed copy could not be cleared', () => {
  const c = computer({ own: { [RECORD]: '{"state":"copying"}', 'settings.json': 'half copied', 'Unsaved/a.html': 'x', 'Local State': 'the key in use' } });
  declineSettingsFromNeo(c.to);
  assert.deepEqual(settings(c.to), { 'Local State': 'the key in use' });
  assert.equal(state(c.to), 'declined');
});

test('if what a failed copy left can\'t be removed, opening without them is refused and the copy still waits', () => {
  const c = computer({ own: { [RECORD]: '{"state":"copying"}', 'settings.json': 'half copied' } });
  const m = mock.method(fs, 'rmSync', (() => { throw refusal(); }) as never);
  try { assert.throws(() => declineSettingsFromNeo(c.to), /EBUSY/); } finally { m.mock.restore(); }
  assert.equal(state(c.to), 'copying');
  assert.equal(bringSettingsFromNeo(c.to).outcome, 'copied');
  assert.deepEqual(settings(c.to), sorted(KEPT));
});

test('opening without them removes nothing from a folder that was in use', () => {
  const own = { 'settings.json': 'mine', 'Unsaved/a.html': 'my words' };
  for (const record of [{}, { [RECORD]: '{"state":"copied"}' }, { [RECORD]: 'not json' }] as Record<string, string>[]) {
    const c = computer({ own: { ...own, ...record } });
    declineSettingsFromNeo(c.to);
    assert.deepEqual(settings(c.to), sorted(own));
  }
});
