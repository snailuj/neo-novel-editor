// Rule: a note is offered for filing only once its last commit is older than its window,
// its bytes are all committed and no standing decision holds it; the decisions file is
// read whole or not at all.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Row, DECISIONS_PATH, decisionLine, decisionRecord, inboxPath, standingDecisions, statusRows,
} from '../../../src/librarian/inbox/clock.ts';
import { captureLogs } from '../../../src/librarian/log.ts';
import { parseManifest, serialiseRecord } from '../../../src/librarian/manifest.ts';
import { splitlines } from '../../../src/librarian/py.ts';

const NOW = new Date('2026-12-04T12:00:00Z');
const hoursAgo = (h: number) => NOW.getTime() / 1000 - h * 3600;

interface Given {
  text?: string;
  age?: number;
  dirty?: boolean;
  decision?: { decision: 'keep' | 'defer'; sha256?: string };
  held?: [string, string];
}

function rows(notes: Record<string, Given>, quietHours = 24): Record<string, Row> {
  const files = Object.keys(notes).sort();
  const got = statusRows(files, {
    now: NOW, quietHours,
    committed: new Map(files.filter((f) => notes[f]!.age !== undefined).map((f) => [f, hoursAgo(notes[f]!.age!)])),
    dirty: new Set(files.filter((f) => notes[f]!.dirty)),
    decisions: new Map(files.filter((f) => notes[f]!.decision).map((f) => [f, { reason: `why ${f}`, ...notes[f]!.decision! } as never])),
  }, {
    text: (rel) => notes[rel]!.text ?? 'high water\n',
    sha: (rel) => `sha of ${rel}`,
    hold: (rel) => notes[rel]!.held ?? null,
  });
  return Object.fromEntries(got.map((r) => [r.path, r]));
}

const states = (got: Record<string, Row>) => Object.fromEntries(Object.entries(got).map(([p, r]) => [p, r.state]));

test('a note is ready once it has been quiet for the whole window', () => {
  const notes = { 'inbox/a.md': { age: 24.5 }, 'inbox/b.md': { age: 23 }, 'inbox/c.html': { age: 5 } };
  const got = rows(notes);
  assert.deepEqual(states(got), { 'inbox/a.md': 'ready', 'inbox/b.md': 'settling', 'inbox/c.html': 'settling' });
  assert.deepEqual(got['inbox/c.html'], {
    path: 'inbox/c.html', last_commit: '2026-12-04T07:00:00Z', quiet_hours: 5, state: 'settling', why: 'changed 5.0h ago; quiet window 24h',
  });
  assert.equal(got['inbox/a.md']!.why, 'quiet for 24.5h');
  assert.equal(rows(notes, 4)['inbox/c.html']!.state, 'ready');
});

test('uncommitted bytes are still being written, whatever the window', () => {
  const got = rows({ 'inbox/edited.md': { age: 90, dirty: true }, 'inbox/new.html': {} }, 0);
  assert.deepEqual(states(got), { 'inbox/edited.md': 'settling', 'inbox/new.html': 'settling' });
  assert.equal(got['inbox/new.html']!.why, 'uncommitted bytes in this checkout');
  assert.equal(got['inbox/new.html']!.last_commit, null);
});

test('a note sets its own window, in either format', () => {
  const html = (v: string) => `<!doctype html>\n<title>n</title>\n<meta name="settle_hours" content="${v}">\n<body>\n<p>x</p>\n</body>\n`;
  const got = rows({
    'inbox/long.md': { age: 30, text: '---\nsettle_hours: 72\n---\nx\n' },
    'inbox/long.html': { age: 30, text: html('72') },
    'inbox/quick.md': { age: 3, text: '---\nsettle_hours: 2.5\n---\nx\n' },
    'inbox/quick.html': { age: 3, text: html('2.5') },
    'inbox/now.html': { age: 0.01, text: html('0') },
  });
  assert.deepEqual(states(got), {
    'inbox/long.md': 'settling', 'inbox/long.html': 'settling', 'inbox/quick.md': 'ready', 'inbox/quick.html': 'ready', 'inbox/now.html': 'ready',
  });
  assert.equal(got['inbox/long.html']!.why, 'changed 30.0h ago; settle_hours 72h');
  assert.equal(got['inbox/quick.html']!.settle_hours, 2.5);
});

test('a window that is no number of hours is reported and the default applies', () => {
  for (const [name, value] of [['md', 'soon'], ['md', '-1'], ['md', 'true'], ['md', '.nan'], ['html', 'soon'], ['html', '-1'], ['html', '']] as const) {
    const text = name === 'md' ? `---\nsettle_hours: ${value}\n---\nx\n`
      : `<!doctype html>\n<title>n</title>\n<meta name="settle_hours" content="${value}">\n<body>\n<p>x</p>\n</body>\n`;
    const got = rows({ [`inbox/odd.${name}`]: { age: 1, text } })[`inbox/odd.${name}`]!;
    assert.equal(got.state, 'settling', `${name} ${value}`);
    assert.equal(got.settle_hours, undefined);
    assert.match(got.settle_problem!, /^settle_hours .* ignored: not a number of hours, 0 or more$/, `${name} ${value}`);
  }
});

test('properties that will not read are logged, and the default window applies', () => {
  const { result, records } = captureLogs(() => rows({ 'inbox/broken.md': { age: 30, text: '---\nsettle_hours: [\n---\nx\n' } }));
  assert.equal(result['inbox/broken.md']!.state, 'ready');
  assert.ok(records.some((r) => r.level === 'warning' && r.message.includes('inbox/broken.md')));
});

test('keep holds whatever the bytes do, defer only while they are the same', () => {
  const got = rows({
    'inbox/list.md': { age: 90, dirty: true, decision: { decision: 'keep' } },
    'inbox/same.md': { age: 90, decision: { decision: 'defer', sha256: 'sha of inbox/same.md' } },
    'inbox/edited.md': { age: 90, decision: { decision: 'defer', sha256: 'an older sha' } },
  });
  assert.deepEqual(states(got), { 'inbox/list.md': 'kept', 'inbox/same.md': 'deferred', 'inbox/edited.md': 'ready' });
  assert.equal(got['inbox/same.md']!.why, 'why inbox/same.md');
});

test('a media marker is ready at once, and a hold replaces what the clock said', () => {
  const got = rows({
    'inbox/media-arrived-memo.md': { age: 0.1 },
    'inbox/keys.md': { age: 90, held: ['held', 'a reason'] },
  });
  assert.equal(got['inbox/media-arrived-memo.md']!.state, 'media-marker');
  assert.deepEqual([got['inbox/keys.md']!.state, got['inbox/keys.md']!.why], ['held', 'a reason']);
});

const line = (path: string, decision: string) => `${JSON.stringify({ path, decision, reason: 'r' })}\n`;

test('the last decision for a path stands, and clear withdraws it', () => {
  const text = line('inbox/a.md', 'keep') + line('inbox/b.md', 'keep') + '\n' + line('inbox/a.md', 'defer') + line('inbox/b.md', 'clear');
  assert.deepEqual([...standingDecisions(text)].map(([p, d]) => [p, d.decision]), [['inbox/a.md', 'defer']]);
});

test('a decision record that does not read is an error naming its line, never a skip', () => {
  for (const [bad, why] of [['{"path": "inbox/a.md"}', 'malformed'], ['not json', 'malformed'], ['7', 'malformed'], [line('inbox/a.md', 'drop').trim(), "unknown decision 'drop'"]]) {
    assert.throws(() => standingDecisions(`${line('inbox/z.md', 'keep')}${bad}\n`), new RegExp(`${DECISIONS_PATH}:2: .*${why}`), bad);
  }
});

test('a decision is for a file in the inbox, with a reason, and a deferral pins its bytes', () => {
  const given = { decision: 'defer', reason: '  half a thought ', by: 'librarian', now: NOW, isFile: true, sha256: () => 'abc' };
  const record = decisionRecord({ ...given, path: './inbox//a.md' });
  assert.equal(decisionLine(record),
    '{"schema_version": 1, "ts": "2026-12-04T12:00:00Z", "path": "inbox/a.md", "decision": "defer", "reason": "half a thought", "by": "librarian", "sha256": "abc"}\n');
  assert.equal(decisionRecord({ ...given, path: 'inbox/a.md', decision: 'keep' }).sha256, undefined);
  assert.equal(decisionRecord({ ...given, path: 'inbox/gone.md', decision: 'clear', isFile: false }).decision, 'clear');
  for (const [change, why] of [
    [{ path: 'sources/a.md' }, /not an inbox path/], [{ path: 'inbox/../sources/a.md' }, /not an inbox path/], [{ reason: '  ' }, /needs a reason/],
    [{ isFile: false }, /not a file/], [{ decision: 'drop' }, /unknown decision/],
  ] as const) {
    assert.throws(() => decisionRecord({ ...given, path: 'inbox/a.md', ...change }), why);
  }
  assert.equal(inboxPath('inbox/x/a b.html'), 'inbox/x/a b.html');
});

test('no words make a line the librarian writes split in two, whatever breaks Python knows', () => {
  // every break str.splitlines() honours, built by number so that none sits in this file
  const breaks = [0x0a, 0x0b, 0x0c, 0x0d, 0x1c, 0x1d, 0x1e, 0x85, 0x2028, 0x2029].map((n) => String.fromCharCode(n)).join('+');
  const words = `before${breaks}after`;
  const record = decisionRecord({ path: `inbox/${words}.html`, decision: 'keep', reason: words, by: words, now: NOW, isFile: true, sha256: () => 'abc' });
  const lines = decisionLine(record) + decisionLine(record);
  assert.equal(splitlines(lines).length, 2);
  assert.deepEqual(standingDecisions(lines).get(`inbox/${words}.html`), record);
  const kept = { dest: `lore/${words}.html`, method: 'rename', reason: words } as const;
  const manifest = serialiseRecord(kept) + serialiseRecord(kept);
  assert.equal(splitlines(manifest).length, 2);
  assert.deepEqual(parseManifest(manifest), [kept, kept]);
});
