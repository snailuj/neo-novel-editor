// Rule (Typed-Word-Keeps-Its-Line): a word typed in one row, paragraph, item or cell of a note is
// put in that same one, wherever another device has moved it, or the answer is null and the writer
// is asked. Never in another, however alike the two read.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { followed } from '../../src/hoard/wiki/note-lines.ts';
import { merge, pickUp } from '../../src/hoard/wiki/note-merge.ts';

type Row = [string, string];
const cells = ([who, what]: Row) => `<tr><td>${who}</td><td>${what}</td></tr>`;
/** The same rows as the kinds of line a note can hold. */
const KINDS: Record<string, (rows: Row[]) => string> = {
  'table rows': (rows) => `<p>Top.</p>\n<table>\n<tr><th>Who</th><th>What</th></tr>\n${rows.map(cells).join('\n')}\n</table>\n<p>End.</p>\n`,
  'table rows on one line': (rows) => `<p>Top.</p><table>${rows.map(cells).join('')}</table><p>End.</p>`,
  'table rows over many lines': (rows) => `<table>\n<tbody>\n${rows.map(([who, what]) => `<tr>\n  <td>${who}</td>\n  <td>${what}</td>\n</tr>\n`).join('')}</tbody>\n</table>\n`,
  'paragraphs': (rows) => `<h1>Top</h1>\n${rows.map(([who, what]) => `<p>${who} is ${what}</p>\n`).join('')}<p>End.</p>\n`,
  'paragraphs with a line between': (rows) => `<h1>Top</h1>\n\n${rows.map(([who, what]) => `<p>${who} is ${what}</p>\n\n`).join('')}<p>End.</p>\n`,
  'list items': (rows) => `<ul>\n${rows.map(([who, what]) => `<li>${who} ${what}</li>`).join('\n')}\n</ul>\n`,
  'lines with breaks': (rows) => `<p>Top.<br>${rows.map(([who, what]) => `${who} ${what}<br>`).join('')}End.</p>\n`,
};
const OPEN: Row[] = [['Gull', 'open'], ['Tern', 'open'], ['Wren', 'open'], ['Ruff', 'open']];
const GULLS: Row[] = [['Gull', 'nest'], ['Gull', 'egg'], ['Gull', 'wing']];
const typeIn = (rows: Row[], row: number, cell: 0 | 1) => rows.map((r, i) => (i === row ? r.map((c, k) => (k === cell ? `${c} TYPED` : c)) as Row : r));

for (const [kind, note] of Object.entries(KINDS)) {
  test(`${kind}: a word typed in a line follows it when the line is moved elsewhere`, () => {
    const mine = typeIn(OPEN, 2, 1);
    const moved = (rows: Row[]) => [rows[0]!, rows[2]!, rows[1]!, rows[3]!];
    assert.equal(merge(note(OPEN), note(mine), note(moved(OPEN))), note(moved(mine)));
    const first = (rows: Row[]) => [rows[1]!, rows[2]!, rows[0]!, rows[3]!];
    assert.equal(merge(note(OPEN), note(mine), note(first(OPEN))), note(first(mine)));
  });

  test(`${kind}: a word typed in a line stays there when one like it is added above or below`, () => {
    const mine = typeIn(GULLS, 1, 0);
    for (const at of [0, 1, 2, 3]) {
      const added = (rows: Row[]) => rows.toSpliced(at, 0, ['Gull', 'NEW']);
      assert.equal(merge(note(GULLS), note(mine), note(added(GULLS))), note(added(mine)), `added at ${at}`);
    }
  });

  test(`${kind}: the writer is asked when the line typed in is gone, however like it the next one is`, () => {
    for (const cell of [0, 1] as const) {
      assert.equal(merge(note(GULLS), note(typeIn(GULLS, 1, cell)), note(GULLS.toSpliced(1, 1))), null);
      assert.equal(merge(note(OPEN), note(typeIn(OPEN, 1, cell)), note(OPEN.toSpliced(1, 1))), null);
    }
  });

  test(`${kind}: the writer is asked which of two lines the same it was, when one more is added`, () => {
    const same: Row[] = [['Gull', 'nest'], ['Gull', 'nest'], ['Tern', 'egg']];
    assert.equal(merge(note(same), note(typeIn(same, 1, 1)), note([same[0]!, ...same])), null);
    // nothing added: each is told by its place
    const other = (rows: Row[]) => rows.with(2, ['Tern', 'egg NEW']);
    assert.equal(merge(note(same), note(typeIn(same, 1, 1)), note(other(same))), note(other(typeIn(same, 1, 1))));
  });
}

test('a row that another has taken the place of is not the row typed in', () => {
  const note = KINDS['table rows']!;
  assert.equal(merge(note(OPEN), note(typeIn(OPEN, 1, 1)), note(OPEN.with(1, ['Skua', 'open']))), null);
  // its name is still there
  const longer = (rows: Row[]) => rows.with(1, ['Arctic Tern', rows[1]![1]]);
  assert.equal(merge(note(OPEN), note(typeIn(OPEN, 1, 1)), note(longer(OPEN))), note(longer(typeIn(OPEN, 1, 1))));
});

test('a column added elsewhere leaves the word in its own cell', () => {
  const row = (...texts: string[]) => `<table>\n<tr>${texts.map((t) => `<td>${t}</td>`).join('')}</tr>\n</table>\n`;
  assert.equal(merge(row('Gull', 'open'), row('Gull', 'open TYPED'), row('Gull', 'new', 'open')), row('Gull', 'new', 'open TYPED'));
  assert.equal(merge(row('Gull', 'open', 'shut'), row('Gull', 'open TYPED', 'shut'), row('Gull', 'open', 'open', 'shut')), null, 'which open it was cannot be told');
});

test('lines typed here and lines changed elsewhere are all kept, though each side changed several', () => {
  const lines = (...texts: string[]) => texts.map((t) => `<p>${t}</p>\n`).join('');
  assert.equal(
    merge(lines('One.', 'Two.', 'Three.', 'Four.', 'Five.'), lines('One mine.', 'Two.', 'Three.', 'Four mine.', 'Five.'), lines('One.', 'Two theirs.', 'Three.', 'Four.', 'Theirs.', 'Five.')),
    lines('One mine.', 'Two theirs.', 'Three.', 'Four mine.', 'Theirs.', 'Five.'),
  );
});

test('a line added or moved here goes where it was put, or the writer is asked', () => {
  const lines = (...texts: string[]) => texts.map((t) => `<p>${t}</p>\n`).join('');
  const base = lines('One.', 'Two.', 'Three.', 'Four.');
  const added = lines('One.', 'Two.', 'Mine.', 'Three.', 'Four.');
  assert.equal(merge(base, added, lines('Theirs.', 'One.', 'Two theirs.', 'Three.', 'Four.')), lines('Theirs.', 'One.', 'Two theirs.', 'Mine.', 'Three.', 'Four.'));
  assert.equal(merge(base, added, lines('One.', 'Two.', 'Theirs.', 'Three.', 'Four.')), null, 'one added there as well: which comes first?');
  assert.equal(merge(base, added, lines('One.', 'Three.', 'Two.', 'Four.')), null, 'the two it was put between are apart');
  assert.equal(merge(base, lines('One.', 'Three.', 'Two.', 'Four.'), lines('One.', 'Two.', 'Three.', 'Four theirs.')), lines('One.', 'Three.', 'Two.', 'Four theirs.'));
});

test('a line changed elsewhere is not looked for by its place alone when the one beside it is new too', () => {
  for (const [kind, note] of Object.entries(KINDS)) {
    assert.equal(merge(note(GULLS), note(typeIn(GULLS, 1, 0)), note([['Gull', 'egg shell'], ['Gull', 'NEW'], GULLS[2]!])), null, kind);
  }
});

test('words in one paragraph are not put beside others like them', () => {
  const p = (words: string) => `<p>${words}</p>\n`;
  assert.equal(merge(p('open open open'), p('open open TYPED open'), p('open open open open')), null);
  assert.equal(merge(p('The wall is old and the boats are new'), p('The wall is old and the boats are new TYPED'), p('The long wall is old and the boats are new')), p('The long wall is old and the boats are new TYPED'));
});

// Rule (Caret-Keeps-Its-Line): after a change from elsewhere the caret is between the same two
// letters of the same line, wherever that was moved to; else its place is not known.
test('a place in a line is found again wherever the line was moved, or is not known', () => {
  for (const [kind, note] of Object.entries(KINDS)) {
    const was = note(OPEN);
    const at = was.indexOf('Wren') + 2;
    for (const now of [note([OPEN[2]!, OPEN[0]!, OPEN[1]!, OPEN[3]!]), note([OPEN[0]!, OPEN[1]!, OPEN[3]!, OPEN[2]!]), note([['Skua', 'NEW'], ...OPEN])]) {
      assert.equal(followed(at, was, now), now.indexOf('Wren') + 2, kind);
    }
    assert.equal(followed(at, was, note(OPEN.toSpliced(2, 1))), null, `${kind}: gone`);
    assert.equal(followed(at, was, note(OPEN.with(2, ['Wren', 'shut']))), null, `${kind}: changed`);
  }
  assert.equal(followed(0, '', '<p>One.</p>'), null);
  assert.equal(followed(11, '<p>One.</p>', '<p>Two.</p>\n<p>One.</p>'), 23, 'at the very end');
});

// ---- any note, any change elsewhere ------------------------------------------------------
/** The same numbers for the same seed, so that a failure can be run again. */
function numbers(seed: number) {
  let s = seed;
  return (below: number) => {
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
    return Math.floor((s / 0x80000000) * below);
  };
}
const ALIKE: Record<string, (id: number) => Row> = {
  'nothing alike': (id) => [`name${id}`, `state${id}`],
  'the same start': (id) => ['Gull', `state${id}`],
  'an empty start': (id) => ['', `state${id}`],
  'the same end': (id) => [`name${id}`, 'open'],
};
interface Line { id: number; row: Row }
const ELSEWHERE: Record<string, (lines: Line[], int: (below: number) => number, fresh: () => Line) => void> = {
  'added': (lines, int, fresh) => { lines.splice(int(lines.length + 1), 0, fresh()); },
  'removed': (lines, int) => { lines.splice(int(lines.length), 1); },
  'moved': (lines, int) => { lines.splice(int(lines.length), 0, ...lines.splice(int(lines.length), 1)); },
  'added and removed': (lines, int, fresh) => { lines.splice(int(lines.length), 1); lines.splice(int(lines.length + 1), 0, fresh()); },
  'changed': (lines, int) => { const at = int(lines.length); lines[at] = { ...lines[at]!, row: [lines[at]!.row[0], `${lines[at]!.row[1]} THEIRS`] }; },
};
for (const [kind, note] of Object.entries(KINDS)) {
  for (const [alike, make] of Object.entries(ALIKE)) {
    test(`${kind} with ${alike}: a typed word is in its own line or the writer is asked, whatever changes elsewhere`, () => {
      const kept: Record<string, number> = {};
      for (const [how, change] of Object.entries(ELSEWHERE)) {
        for (let run = 1; run <= 150; run++) {
          const int = numbers(run * 7919);
          let id = 0;
          const fresh = (): Line => ({ id: ++id, row: make(id) });
          const lines = Array.from({ length: 2 + int(4) }, fresh);
          const [at, cell] = [int(lines.length), int(2) as 0 | 1];
          const own = lines[at]!.id;
          const base = lines.map((l) => l.row);
          change(lines, int, fresh);
          const both = lines.map((l) => (l.id === own ? typeIn([l.row], 0, cell)[0]! : l.row));
          const got = merge(note(base), note(typeIn(base, at, cell)), note(lines.map((l) => l.row)));
          if (got === null) continue;
          const seen = `${how}, run ${run}: typed in line ${at}\n${got}`;
          // THEIRS and TYPED at the end of one line may stand either way round
          const tidy = (html: string) => html.replaceAll('TYPED THEIRS', 'THEIRS TYPED');
          if (!lines.some((l) => l.id === own)) {
            // a line gone and another in its very place reads as that line changed
            assert.equal(how, 'added and removed', seen);
            assert.equal(tidy(got.replace(' TYPED', '')), note(lines.map((l) => l.row)), seen);
            continue;
          }
          assert.equal(tidy(got), tidy(note(both)), seen);
          kept[how] = (kept[how] ?? 0) + 1;
        }
      }
      // asking every time would hold the rule too: a line that is still there and told by its words is found
      assert.ok(kept['moved']! === 150 && kept['added']! === 150, JSON.stringify(kept));
      assert.ok(kept['removed']! > 60 && kept['changed']! > 60, JSON.stringify(kept));
    });
  }
}

test('words kept as NEO closed go back to their own row, or stand beside the note', () => {
  for (const [kind, note] of Object.entries(KINDS)) {
    const typed = note(typeIn(OPEN, 2, 1));
    const moved = (rows: Row[]) => [rows[0]!, rows[2]!, rows[1]!, rows[3]!];
    assert.deepEqual(pickUp({ base: note(OPEN), sent: typed, typed }, note(moved(OPEN))), { text: note(moved(typeIn(OPEN, 2, 1))), ask: true, beside: [] }, kind);
    const gone = note(OPEN.toSpliced(2, 1));
    const got = pickUp({ base: note(OPEN), sent: typed, typed }, gone);
    assert.equal(got.text, gone, kind);
    // the row alone, not the table it was in
    assert.equal(got.beside.length, 1, kind);
    assert.ok(got.beside[0]!.includes('Wren') && got.beside[0]!.includes('open TYPED') && !got.beside[0]!.includes('Tern'), `${kind}: ${got.beside[0]}`);
  }
});
