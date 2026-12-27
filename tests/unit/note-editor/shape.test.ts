// Rule: adding or taking out a row or a column changes that row's or column's own bytes and
// no other; every other cell keeps its source to the letter and its place beside its
// neighbours; and where a joined cell or the source itself is in the way, nothing is done.

import { describe, expect, it } from './kit.ts';
import { readGrid, type Cell } from '../../../src/note-editor/grid.ts';
import { applyChanges, type Change } from '../../../src/note-editor/patch.ts';
import { barred, offers, oneLineApart, reshaped, type Act } from '../../../src/note-editor/shape.ts';

const PRETTY = `<table>
  <thead>
    <tr><th>Day</th><th>High</th></tr>
  </thead>
  <tbody>
    <tr id="m" class="late">
      <th scope="row">Monday</th>
      <td class=x ><a id="k" href="keeper.html">05:10</a></td>
    </tr>
    <tr>
      <th scope="row">Tuesday</th>
      <td></td>
    </tr>
  </tbody>
</table>`;
const OPEN_ENDED = "<table><tr><td>one<td>two\n<tr><td>three\n<td>four\n</table>";
const JOINED = '<table>\n<tr><th colspan=2>wide</th><th>c</th></tr>\n<tr><td rowspan="2">tall</td><td>b</td><td>d</td></tr>\n<tr><td>e</td><td>f</td></tr>\n<tr><td>g</td><td>h</td><td>i</td></tr>\n</table>';
const TABLES: Record<string, string> = {
  'a row short of a joined cell': '<table><tr><td>a</td><td>b</td><td rowspan="2">c</td><td>d</td></tr><tr><td>e</td></tr></table>',
  'laid out over lines': PRETTY,
  'on one line': '<table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td></td></tr></table>',
  'ends left out': OPEN_ENDED,
  'some ends left out': '<table>\n<tr><td>one\n  <td>two</td>\n</tr>\n<tr><td>three</td>  <td class=x >four\n</tr>\n<tr><td>five</td><td>six</td>\n</table>',
  'capitals and odd spaces': '<TABLE class=x >\n <TR ><TD  id="k" >one</TD >\n\t<TD\n>two</TD></TR><!-- kept -->\n <tr><td> </td><td>&nbsp;x</td></tr>\n</TABLE  >',
  'joined cells': JOINED,
  'rows of unlike lengths': '<table><tr><td>a<td>b<td>c<tr><td>d<tr><td>e<td>f</table>',
  'space here and not there': '<table>\n<tr><td>a</td><td>b</td>  <td>c</td>\n</tr><tr><td>d</td>\n<td>e</td><td>f</td></tr>\n\n<tr><td>g</td> <td>h</td> <td>i</td></tr></table>',
  'one row': '<table><tr><td>a</td><td>b</td></tr></table>',
  'one column': '<table><tr><td>a</td></tr><tr><td>b</td></tr></table>',
  'headings alone': '<table>\n<thead>\n<tr><th>a</th><th>b</th></tr>\n</thead>\n<tbody></tbody>\n</table>',
  'a caption and a foot': '<table><caption>Bells</caption><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>c</td><td>d</td></tr></tbody><tfoot><tr><td>e</td><td>f</td></tr></tfoot></table>',
  'lists and a table in its cells': '<table><tr><td><ul><li>a</li></ul></td><td><table><tr><td>b</td></tr></table></td></tr><tr><td>c</td><td>d</td></tr></table>',
  'a row over the end of its table': '<table><tr><td rowspan=3>a</td><td>b</td></tr><tr><td>c</td></tr></table>',
  'headings with a comment before the end of their group': '<table><thead><tr><th>a</th><th>b</th></tr><!-- kept --></thead></table>',
  'a row all under another': '<table><tr><td rowspan=2>a</td><td rowspan=2>b</td></tr><tr></tr><tr><td>c</td><td>d</td></tr></table>',
};
const ACTS: Act[] = ['row-below', 'row-above', 'column-after', 'column-before', 'remove-row', 'remove-column'];

const cellOf = (source: string, text: string): Cell => readGrid(source)!.cells.find((c) => c.text === text)!;
const done = (source: string, cell: Cell, act: Act, col = 0) => reshaped(source, readGrid(source)!, cell, act, col);
const result = (source: string, text: string, act: Act) => applyChanges(source, done(source, cellOf(source, text), act).changes);
const asRaw = (changes: readonly Change[]) => changes.map(({ from, to, insert }) => ({ from, to, text: insert }));

/** The table by the browser's own parser: each row's cells as written in full, and where each covers. */
function seen(source: string): { rows: string[][]; covers: string[][] } {
  const table = new DOMParser().parseFromString(source, 'text/html').querySelector('table')!;
  const rows = [...table.rows].map((r) => [...r.cells].map((c) => c.outerHTML.replace(/\s+/g, ' ')));
  const covers: string[][] = rows.map(() => []);
  for (const group of [table.tHead, ...table.tBodies, table.tFoot].filter((g) => g !== null)) {
    for (const [i, tr] of [...group.rows].entries()) {
      let col = 0;
      for (const cell of tr.cells) {
        while (covers[tr.rowIndex]![col] !== undefined) col++;
        const last = cell.rowSpan === 0 ? group.rows.length : Math.min(i + cell.rowSpan, group.rows.length);
        for (let r = 0; r < last - i; r++) for (let c = 0; c < cell.colSpan; c++) covers[tr.rowIndex + r]![col + c] ??= `${tr.rowIndex}.${cell.cellIndex}`;
      }
    }
  }
  return { rows, covers };
}

const EMPTY = /^<(td|th)><\/\1>$/;

describe('what is written', () => {
  it('copies the layout and the tags of the row beside it, and no id, class, link or word', () => {
    const row = '\n    <tr>\n      <th></th>\n      <td></td>\n    </tr>';
    const monday = PRETTY.indexOf('\n    <tr>\n      <th scope="row">Tuesday');
    const under = `${PRETTY.slice(0, monday)}${row}${PRETTY.slice(monday)}`;
    expect(result(PRETTY, 'Monday', 'row-below')).toBe(under);
    expect(result(PRETTY, 'Tuesday', 'row-above')).toBe(under);
    expect(result(PRETTY, '05:10', 'column-after')).toBe(PRETTY
      .replace('<th>High</th>', '<th>High</th><th></th>')
      .replace('<td></td>', '<td></td>\n      <td></td>')
      .replace('</a></td>', '</a></td>\n      <td></td>'));
    // beside a heading of rows, a column of cells
    expect(result(PRETTY, 'Monday', 'column-after')).toContain('Monday</th>\n      <td></td>\n      <td class=x >');
    expect(result(PRETTY, 'Monday', 'column-before')).toContain('<tr id="m" class="late">\n      <th></th>\n      <th scope="row">Monday');
  });

  it('puts the first row of the body in from the headings', () => {
    expect(result(PRETTY, 'High', 'row-below')).toBe(PRETTY.replace('  <tbody>\n', '  <tbody>\n    <tr>\n      <th></th>\n      <td></td>\n    </tr>\n'));
    const alone = TABLES['headings alone']!;
    expect(result(alone, 'a', 'row-below')).toBe(alone.replace('</thead>', '</thead>\n<tr><td></td><td></td></tr>'));
    const bare = '<table><tr><th>a</th><th>b</th></tr></table>';
    expect(result(bare, 'b', 'row-below')).toBe(bare.replace('</tr>', '</tr><tr><td></td><td></td></tr>'));
  });

  it('is not taken into the words before it where the end tags are left out', () => {
    expect(result(OPEN_ENDED, 'four', 'row-below')).toBe('<table><tr><td>one<td>two\n<tr><td>three\n<td>four\n<tr><td></td><td></td></tr>\n</table>');
    expect(result(OPEN_ENDED, 'one', 'column-after')).toBe('<table><tr><td>one<td></td><td>two\n<tr><td>three\n<td></td><td>four\n</table>');
    expect(result(OPEN_ENDED, 'two', 'remove-column')).toBe('<table><tr><td>one<tr><td>three\n</table>');
    expect(result(OPEN_ENDED, 'one', 'remove-row')).toBe('<table><tr><td>three\n<td>four\n</table>');
  });

  it('leaves no blank line where a row or cell was', () => {
    expect(result(PRETTY, 'Tuesday', 'remove-row')).toBe(PRETTY.replace(/\n {4}<tr>\n[^]*<\/tr>(?=\n {2}<\/tbody>)/, ''));
    expect(result(PRETTY, 'Monday', 'remove-column')).toBe(PRETTY.replace('<th>Day</th>', '').replace(/\n {6}<th scope[^]*?<\/th>/g, ''));
  });
});

describe('every act at every cell of every table', () => {
  for (const [name, source] of Object.entries(TABLES)) {
    it(`keeps every other byte and cell, or is not to be had: ${name}`, () => {
      const before = seen(source);
      let made = 0;
      for (const cell of readGrid(source)!.cells) {
        for (const act of ACTS) {
          const [row, col] = [cell.row, cell.col];
          if (!offers(readGrid(source)!, cell, act)) continue;
          const why = [name, cell.text, act];
          if (barred(readGrid(source)!, cell, act)) continue;
          const { changes, to } = done(source, cell, act);
          const after = applyChanges(source, changes);
          const adds = !act.startsWith('remove');
          // nothing but what went in or came out differs
          for (const c of changes) expect([...why, adds ? c.from === c.to : c.insert === '']).toEqual([...why, true]);
          expect(changes.length).toBeGreaterThan(0);
          const [less, more] = adds ? [before, seen(after)] : [seen(after), before];
          const byRow = act.includes('row');
          const lines = byRow ? more.rows.length : Math.max(...more.covers.map((l) => l.length));
          // the longer table without one of its rows, or columns, is the shorter one
          const without = (at: number) => byRow ? more.rows.toSpliced(at, 1)
            : more.rows.map((cells, r) => cells.filter((_, i) => more.covers[r]![at] !== `${r}.${i}`));
          const spots = Array.from({ length: lines }, (_, i) => i).filter((i) => JSON.stringify(without(i)) === JSON.stringify(less.rows));
          expect([...why, spots.length > 0]).toEqual([...why, true]);
          const at = { 'row-below': row + cell.rowSpan, 'row-above': row, 'column-after': col + cell.colSpan, 'column-before': col, 'remove-row': row, 'remove-column': col, 'remove-table': -1 }[act];
          expect([...why, spots.includes(cell.heading && act === 'row-below' ? firstBodyRow(source) : at)]).toEqual([...why, true]);
          if (adds) {
            const pieces = (byRow ? more.rows[spots[0]!]! : more.rows.map((cells, r) => cells.find((_, i) => more.covers[r]![at] === `${r}.${i}`)).filter((c) => c !== undefined));
            for (const piece of pieces) expect([...why, piece]).toEqual([...why, expect.stringMatching(EMPTY)]);
          } else expect([...why, readGrid(source)!.cells.includes(to!) && !changes.some((c) => c.from <= to!.start && to!.end <= c.to)]).toEqual([...why, true]);
          // the check that an undo is held to says the same, there and back
          expect([...why, oneLineApart(source, after, asRaw(changes))]).toEqual([...why, true]);
          made++;
        }
      }
      expect(made).toBeGreaterThan(0);
    });
  }
  for (const [name, source] of Object.entries(TABLES)) {
    it(`takes out what it put in, to the letter: ${name}`, () => {
      let made = 0;
      for (const cell of readGrid(source)!.cells) {
        for (const act of ACTS.slice(0, 4)) {
          if (barred(readGrid(source)!, cell, act)) continue;
          const { changes, into } = done(source, cell, act);
          const after = applyChanges(source, changes);
          const caret = changes.reduce((pos, c) => pos + (c.from < into!.change.from ? c.insert.length : 0), into!.change.from + into!.at);
          const added = readGrid(after)!.cells.find((c) => c.from === caret)!;
          const back = act.startsWith('row') ? 'remove-row' : 'remove-column';
          if (barred(readGrid(after)!, added, back)) continue;
          expect([name, cell.text, act, applyChanges(after, done(after, added, back).changes)]).toEqual([name, cell.text, act, source]);
          made++;
        }
      }
      expect(made).toBeGreaterThan(0);
    });
  }
  const firstBodyRow = (source: string) => readGrid(source)!.cells.find((c) => !c.heading)?.row ?? readGrid(source)!.rows.length;
});

// Rule: a button is on just where its press is one whole row or column more or less, whichever
// tags are left out and wherever a comment stands.
describe('what is on', () => {
  const tables: { source: string; whole: boolean }[] = [];
  for (const head of [['', ''], ['<thead>', '</thead>'], ['<thead>', '']]) {
    for (const body of [['', ''], ['<tbody>', '</tbody>'], ['<tbody>', '']]) {
      for (const ends of [['</td>', '</td>'], ['', ''], ['</td>', ''], ['', '</td>']]) {
        for (const rowEnd of ['</tr>', '']) {
          for (const gap of ['', '\n', '<!-- k -->', ' <!-- k -->\n', '</td>']) {
            for (const rows of [0, 1, 2]) {
              const row = (r: number, tag: string) => `<tr><${tag}>${r}a${ends[0]!.replace('d', tag[1]!)}<${tag}>${r}b${ends[1]!.replace('d', tag[1]!)}${gap}${rowEnd}${gap}`;
              const source = `<table>${head[0]}${row(0, 'th')}${head[1]}${body[0]}${Array.from({ length: rows }, (_, r) => row(r + 1, 'td')).join('')}${body[1]}</table>`;
              tables.push({ source, whole: [head, body].every(([open, close]) => !open || !!close) && ends.every(Boolean) && !!rowEnd && !gap.trim() });
            }
          }
        }
      }
    }
  }

  it('does what it says, and what is off for the way the table is written could not', () => {
    const seen = { on: 0, odd: 0, whole: 0 };
    for (const { source, whole } of tables) {
      const grid = readGrid(source);
      if (!grid) continue;
      for (const cell of grid.cells) {
        for (const act of ACTS) {
          const bar = offers(grid, cell, act) ? barred(grid, cell, act) : 'joined';
          if (bar && bar !== 'odd') continue;
          const { changes } = done(source, cell, act);
          expect([source, cell.text, act, bar === null]).toEqual([source, cell.text, act, oneLineApart(source, applyChanges(source, changes), asRaw(changes))]);
          seen[bar ? 'odd' : 'on']++;
          if (!whole) continue;
          expect([source, cell.text, act, bar]).toEqual([source, cell.text, act, null]);
          seen.whole++;
        }
      }
    }
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(20);
  });
});

describe('what is in the way', () => {
  const bars = (source: string, text: string) => Object.fromEntries(ACTS.map((act) => [act, barred(readGrid(source)!, cellOf(source, text), act)]).filter(([, why]) => why));

  it('is a joined cell only where the row or column would cross it', () => {
    expect(bars(JOINED, 'g')).toEqual({ 'column-after': 'joined', 'remove-column': 'joined' });
    expect(bars(JOINED, 'i')).toEqual({});
    expect(bars(JOINED, 'h')).toEqual({ 'column-before': 'joined', 'remove-column': 'joined' });
    expect(bars(JOINED, 'b')).toEqual({ 'row-below': 'joined', 'remove-row': 'joined', 'column-before': 'joined', 'remove-column': 'joined' });
    expect(bars(JOINED, 'f')).toEqual({ 'row-above': 'joined', 'remove-row': 'joined' });
    // beside itself a joined cell is no bar
    expect(bars(JOINED, 'tall')).toEqual({ 'remove-row': 'joined', 'column-after': 'joined', 'remove-column': 'joined' });
  });

  it('is the end of a row joined past the table, which would take a new row in', () => {
    const over = TABLES['a row over the end of its table']!;
    expect(bars(over, 'c')['row-below']).toBe('joined');
    expect(bars(over.replace('=3', '=0'), 'c')['row-below']).toBe('joined');
    expect(bars(over.replace('=3', '=2'), 'c')['row-below']).toBe(undefined);
  });

  it('keeps the heading row first while the table stands', () => {
    expect(bars(PRETTY, 'High')).toEqual({ 'row-above': 'heading', 'remove-row': 'heading' });
  });

  it('is a row with no tag of its own in the source', () => {
    const short = TABLES['a row short of a joined cell']!;
    expect(['a', 'b', 'c', 'd'].map((text) => Object.keys(bars(short, text)).filter((act) => act.startsWith('column')).sort())).toEqual([[], [], ['column-after', 'column-before'], []]);
    expect(bars(short, 'c')).toEqual(expect.objectContaining({ 'column-after': 'odd', 'column-before': 'odd' }));
    expect(bars('<table><td>a<td>b<tr><td>c<td>d</table>', 'a')).toEqual({ 'row-below': 'odd', 'row-above': 'odd', 'remove-row': 'odd' });
    expect(bars('<table><td>a<td>b<tr><td>c<td>d</table>', 'c')).toEqual({});
  });
});

describe('taking out the table', () => {
  const offer = (source: string, text: string) => (['remove-row', 'remove-column', 'remove-table'] as const).filter((act) => offers(readGrid(source)!, cellOf(source, text), act));
  it('stands in for the last row of the body, or the last column', () => {
    expect(offer(JOINED, 'g')).toEqual(['remove-row', 'remove-column']);
    expect(offer(TABLES['one row']!, 'a')).toEqual(['remove-column', 'remove-table']);
    expect(offer(TABLES['one column']!, 'a')).toEqual(['remove-row', 'remove-table']);
    expect(offer('<table><tr><td>a</table>', 'a')).toEqual(['remove-table']);
    // the headings are no row of the body
    expect(offer('<table><tr><th>a<th>b<tr><td>c<td>d</table>', 'c')).toEqual(['remove-column', 'remove-table']);
    expect(offer('<table><tr><th>a<th>b<tr><td>c<td>d</table>', 'a')).toEqual(['remove-row', 'remove-column']);
    expect(offer(TABLES['headings alone']!, 'a')).toEqual(['remove-column', 'remove-table']);
  });
});

describe('the check on an edit to a table, and on its undo', () => {
  const T = '<table>\n<tr><th>a</th><th>b</th></tr>\n<tr><td>c</td><td>d</td></tr>\n<tr><td>e</td><td>f</td></tr>\n</table>';
  const put = (at: number, text: string) => [{ from: at, to: at, insert: text }];
  const out = (piece: string) => [{ from: T.indexOf(piece), to: T.indexOf(piece) + piece.length, insert: '' }];
  const says = (changes: Change[]) => oneLineApart(T, applyChanges(T, changes), asRaw(changes));
  const after = (piece: string) => T.indexOf(piece) + piece.length;

  it('takes one whole row or column, with words or without', () => {
    expect(says(put(after('d</td></tr>'), '\n<tr><td>x</td><td><b>y</b></td></tr>'))).toBe(true);
    expect(says(out('<tr><td>c</td><td>d</td></tr>\n'))).toBe(true);
    expect(says([...put(after('b</th>'), '<th></th>'), ...put(after('d</td>'), '<td>x</td>'), ...put(after('f</td>'), '<td></td>')])).toBe(true);
  });

  it('takes a column that a short row has no part in, as when the one it had is taken out', () => {
    expect(says([...put(after('b</th>'), '<th></th>'), ...put(after('d</td>'), '<td></td>')])).toBe(true);
  });

  it('refuses everything else', () => {
    const wrong: Record<string, Change[]> = {
      nothing: [],
      'a row in a cell': put(T.indexOf('c</td>'), '<tr><td>x</td><td>y</td></tr>'),
      'a row in a row': put(after('c</td>'), '<tr><td>x</td><td>y</td></tr>'),
      'a row between two tags': put(T.indexOf('<td>d'), '</tr><tr>'),
      'two rows': put(after('d</td></tr>'), '<tr><td>x</td><td>y</td></tr><tr><td>x</td><td>y</td></tr>'),
      'a row for the headings': put(after('b</th></tr>') - '<tr><th>a</th><th>b</th></tr>'.length, '<tr><th>x</th><th>y</th></tr>'),
      'a column short of a cell': [...put(after('a</th>'), '<th></th>'), ...put(after('c</td>'), '<td></td>')],
      'cells in two columns': [...put(after('a</th>'), '<th></th>'), ...put(after('d</td>'), '<td></td>'), ...put(after('f</td>'), '<td></td>')],
      'a joined cell': [...put(after('b</th>'), '<th></th>'), ...put(after('d</td>'), '<td colspan=2></td>'), ...put(after('f</td>'), '<td></td>')],
      'one cell gone': out('<td>c</td>'),
      'the cells of a row, and not the row': out('<td>e</td><td>f</td>'),
      'words of a cell': out('c'),
      'half a row': out('</td></tr>\n<tr><td>e'),
      'a row and a word': [...out('c'), ...out('<tr><td>e</td><td>f</td></tr>')],
      'a row out and one in': [...out('<tr><td>c</td><td>d</td></tr>'), ...put(after('f</td></tr>'), '<tr><td>x</td><td>y</td></tr>')],
      'a comment in the place of a row': [{ ...out('<tr><td>c</td><td>d</td></tr>')[0]!, insert: '<!-- x -->' }],
      'words beside a row': put(after('d</td></tr>'), 'x<tr><td>x</td><td>y</td></tr>'),
      'a comment beside a row': put(after('d</td></tr>'), '<!-- x --><tr><td>x</td><td>y</td></tr>'),
      'the end of the body beside a row': put(after('d</td></tr>'), '</tbody><tr><td>x</td><td>y</td></tr>'),
    };
    for (const [why, changes] of Object.entries(wrong)) expect([why, says(changes)]).toEqual([why, false]);
    // room that comes to stand in the words before it
    const room = [{ from: OPEN_ENDED.length - '</table>'.length, to: OPEN_ENDED.length - '</table>'.length, insert: '\n<tr><td></td><td></td></tr>' }];
    expect(oneLineApart(OPEN_ENDED, applyChanges(OPEN_ENDED, room), asRaw(room))).toBe(false);
  });
});
