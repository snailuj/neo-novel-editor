// Rule: after any run of statuses changed from a hub's table and taken back, `librarian tables`
// finds nothing to ask or refuse: it leaves every note as it is and at most sorts the rows and
// stamps them again, whether git has the table it last wrote or not.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { noteHref, noteMarkdown, pathFrom, propertyTags } from '../../../src/librarian/html-note.ts';
import { headOf, moveProperty, setProperty } from '../../../src/librarian/note-props.ts';
import { DEFAULT_SCHEME, HOARD_LAYOUT } from '../../../src/librarian/scheme.ts';
import { followNote } from '../../../src/librarian/tables/follow.ts';
import { refresh } from '../../../src/librarian/tables/refresh.ts';
import { digestOf } from '../../../src/librarian/tables/stamp.ts';
import { applyChanges } from '../../../src/note-editor/patch.ts';

const HUB = 'projects/Tide.html';
const LADDER = DEFAULT_SCHEME.draftStatuses;
const TODAY = '2026-04-05';
const SPEC = 'where:\n  project: self\n  type: writing\ncolumns: [page, draft_status, modified]\nsort: draft_status';
const html = (props: Record<string, string>, ...body: string[]) => ['<!doctype html>', ...Object.entries(props).map(([k, v]) => `<meta name="${k}" content="${v}">`), '<body>', ...body, '</body>', ''].join('\n');
const region = (spec = SPEC) => `<!-- hoard-table\n${spec}\n-->\n\n<!-- /hoard-table -->`;
const hub = (...body: string[]) => html({ type: 'project', project: 'tide' }, ...body);
const piece = (status: string) => html({ type: 'writing', project: 'tide', ...(status && { draft_status: status }), modified: '2026-03-01' }, '<p>Salt.</p>');
const statusOf = (note: string) => [...propertyTags(note)].find(({ name }) => name === 'draft_status')?.value ?? '';

type Disk = Map<string, string>;
/** A run over a copy of the files, with what git has of them, or with none. */
function tables(disk: Disk, saved: Disk | null) {
  const after = new Map(disk);
  const said = refresh({
    notes: [...disk].map(([rel, text]) => [rel, noteMarkdown(text)] as const), attachments: [], layout: HOARD_LAYOUT, scheme: DEFAULT_SCHEME, today: '2026-04-06', check: false,
    io: { read: (rel) => after.get(rel)!, write: (rel, text) => { after.set(rel, text); }, writable: () => {}, committed: (rel, digest) => (saved?.get(rel)?.includes(digest) ? saved.get(rel)! : null) },
  });
  return { after, said };
}
const pageAt = (disk: Disk) => (inner: string): string | null => {
  const to = noteHref(/href="([^"]*)"/.exec(inner)?.[1] ?? '');
  const page = to && pathFrom(HUB, to.file);
  return page && disk.has(page) ? page : null;
};
/** The hub with one note's rows as that note has them, as the window makes it. */
function follow(disk: Disk, page: string) {
  const was = disk.get(HUB)!;
  disk.set(HUB, applyChanges(was, followNote(was, { path: HUB, page, note: disk.get(page)!, vocabulary: DEFAULT_SCHEME.vocabulary, pageAt: pageAt(disk) })));
}
function change(disk: Disk, page: string, status: string) {
  const was = disk.get(page)!;
  const { html: now, refused } = setProperty(was, 'draft_status', status, { today: TODAY, vocabulary: DEFAULT_SCHEME.vocabulary, path: page });
  assert.equal(refused, null);
  disk.set(page, now);
  follow(disk, page);
  return { page, key: 'draft_status', from: headOf(was), to: headOf(now) };
}
/** A step taken back: the note first, and then its rows. False where the note was changed since. */
function back(disk: Disk, { page, key, from, to }: ReturnType<typeof change>): boolean {
  const now = moveProperty(disk.get(page)!, { key, from: to, to: from });
  if (now !== null) disk.set(page, now);
  follow(disk, page);
  return now !== null;
}
/** What must be so of a hub after any of it. */
function holds(disk: Disk, saved: Disk | null, what: string) {
  for (const [git, base] of [['with git', saved], ['with none', null]] as const) {
    const { after, said } = tables(disk, base);
    assert.deepEqual(said, { lines: [], dirty: false }, `${what}, ${git}`);
    for (const [rel, text] of disk) if (rel !== HUB) assert.equal(after.get(rel), text, `${what}, ${git}: ${rel} is as it was`);
    const text = after.get(HUB)!;
    assert.doesNotMatch(text, / pending -->|<blockquote/, `${what}, ${git}`);
    for (const [rel, note] of disk) {
      if (rel === HUB) continue;
      const rows = [...text.matchAll(/<tr><td>(<a[^>]*>[^<]*<\/a>)<\/td><td>([^<]*)<\/td><td>([^<]*)<\/td><\/tr>/g)].filter(([, inner]) => pageAt(disk)(inner!) === rel);
      assert.deepEqual(rows.map(([, , status]) => status), [statusOf(note)], `${what}, ${git}: the row of ${rel}`);
    }
  }
}

function library(statuses: string[], ...regions: string[]): { disk: Disk; saved: Disk } {
  const disk: Disk = new Map([[HUB, hub('<p>Above.</p>', ...(regions.length ? regions : [region()]), '<p>Below.</p>')]]);
  statuses.forEach((status, i) => disk.set(`writing/Piece ${i + 1}.html`, piece(status)));
  const { after } = tables(disk, null);
  return { disk: new Map(after), saved: new Map(after) };
}

test('one status changed is the note\'s own, the row\'s day with it, and the stamp is the table\'s', () => {
  const { disk, saved } = library(['updraft', 'pantsing', '']);
  const before = disk.get(HUB)!;
  const step = change(disk, 'writing/Piece 1.html', 'revised');
  const now = disk.get(HUB)!;
  assert.match(now, /Piece 1<\/a><\/td><td>revised<\/td><td>2026-04-05<\/td>/);
  assert.equal(now.replace('<td>revised</td><td>2026-04-05</td>', '<td>updraft</td><td>2026-03-01</td>').replace(/hoard-table [0-9a-f]{8}/, ''), before.replace(/hoard-table [0-9a-f]{8}/, ''));
  const block = /-->\n\n([\s\S]*?)\n<!-- \/hoard-table ([0-9a-f]{8})/.exec(now)!;
  assert.equal(block[2], digestOf(block[1]!));
  holds(disk, saved, 'one change');
  // and taken back, both files are the very bytes they were
  assert.equal(back(disk, step), true);
  assert.deepEqual(disk, saved);
  // a piece with no status takes one and loses it again
  const first = change(disk, 'writing/Piece 3.html', 'downdraft');
  holds(disk, saved, 'a first status');
  back(disk, first);
  assert.deepEqual(disk, saved);
});

test('a note\'s row follows it in every table of the hub, and another note\'s row never moves', () => {
  const { disk, saved } = library(['updraft', 'pantsing'], region(), region(SPEC.replace('sort: draft_status', 'sort: page')));
  change(disk, 'writing/Piece 2.html', 'submitted');
  assert.equal(disk.get(HUB)!.match(/<td>submitted<\/td>/g)!.length, 2);
  assert.equal(disk.get(HUB)!.match(/<td>updraft<\/td>/g)!.length, 2);
  assert.equal(disk.get(HUB)!.match(/Below\./g)!.length, 1);
  for (const git of [saved, null]) assert.deepEqual(tables(disk, git).said, { lines: [], dirty: false });
});

test('a table with a word typed in it keeps its old stamp, so the typed word is still read as one', () => {
  const { disk, saved } = library(['updraft', 'pantsing']);
  disk.set(HUB, disk.get(HUB)!.replace('<td>pantsing</td>', '<td>downdraft</td>'));
  change(disk, 'writing/Piece 1.html', 'revised');
  const { after, said } = tables(disk, saved);
  assert.equal(said.dirty, false);
  assert.equal(statusOf(after.get('writing/Piece 1.html')!), 'revised');
  assert.equal(statusOf(after.get('writing/Piece 2.html')!), 'downdraft');
  assert.doesNotMatch(after.get(HUB)!, / pending -->/);
});

test('a table that waits for a ruling, or is not as a run writes one, is left alone', () => {
  const { disk } = library(['updraft']);
  const text = disk.get(HUB)!;
  const page = 'writing/Piece 1.html';
  const note = piece('revised');
  const ask = (hub: string) => followNote(hub, { path: HUB, page, note, vocabulary: DEFAULT_SCHEME.vocabulary, pageAt: pageAt(disk) });
  assert.equal(ask(text).length, 2);
  for (const [from, to] of [
    [/(hoard-table [0-9a-f]{8})/, '$1 pending'], ['columns: [page, draft_status, modified]', 'columns: [page, modified]'],
    ['columns: [page, draft_status, modified]', 'columns: [page, draft_status, modified, stage]'], ['<td>updraft</td>', '<td class="x">updraft</td>'],
    ['<!-- /hoard-table', '<!-- /hoard'], ['</table>', '</table><p>Mine.</p>'],
  ] as const) {
    const other = text.replace(from, to);
    assert.notEqual(other, text);
    assert.deepEqual(ask(other), [], String(from));
  }
});

test('Windows line ends stay, and the stamp is that of the same table with any', () => {
  const { disk } = library(['updraft']);
  const page = 'writing/Piece 1.html';
  const one = { path: HUB, page, note: piece('revised'), vocabulary: DEFAULT_SCHEME.vocabulary, pageAt: pageAt(disk) };
  const [plain, windows] = [disk.get(HUB)!, disk.get(HUB)!.replaceAll('\n', '\r\n')];
  assert.equal(applyChanges(windows, followNote(windows, one)), applyChanges(plain, followNote(plain, one)).replaceAll('\n', '\r\n'));
});

function seeded(state: number) {
  return (n: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

test('any run of changes, undos and runs of the librarian leaves the tables clean and every status as last chosen', () => {
  const reached = { undone: 0, kept: 0, ran: 0, committed: 0, elsewhere: 0 };
  for (let seed = 1; seed <= 60; seed++) {
    const below = seeded(seed);
    let { disk, saved } = library(Array.from({ length: 1 + below(4) }, () => LADDER[below(LADDER.length)]!));
    const pieces = [...disk.keys()].filter((rel) => rel !== HUB);
    const steps: ReturnType<typeof change>[] = [];
    for (let i = 0; i < 12; i++) {
      const at = `seed ${seed}, step ${i}`;
      const page = pieces[below(pieces.length)]!;
      const roll = below(10);
      if (roll < 5) steps.push(change(disk, page, below(8) ? LADDER[below(LADDER.length)]! : 'half done'));
      else if (roll < 8 && steps.length) reached[back(disk, steps.pop()!) ? 'undone' : 'kept'] += 1;
      else if (roll === 8) {
        // someone writes the note itself, and no table hears of it
        disk.set(page, setProperty(disk.get(page)!, 'draft_status', LADDER[below(LADDER.length)]!, { today: TODAY, vocabulary: DEFAULT_SCHEME.vocabulary, path: page }).html);
        reached.elsewhere += 1;
      } else {
        disk = tables(disk, below(2) ? saved : null).after;
        reached.ran += 1;
        if (below(2)) { saved = new Map(disk); reached.committed += 1; }
      }
      holds(disk, saved, at);
    }
  }
  for (const [what, times] of Object.entries(reached)) assert.ok(times > 10, `${what} was reached ${times} times`);
});
