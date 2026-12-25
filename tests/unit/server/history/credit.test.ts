// Rule: whatever the writer typed before a librarian edit, after it, or over it, each line of
// the edit still on the page as the librarian wrote it is the librarian's, and no line the
// writer typed is.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { creditedText, piecesOf } from '../../../../server/history/credit.ts';

const p = (...lines: string[]) => lines.map((l) => `<p>${l}</p>\n`).join('');
/** Who a two-commit history would say wrote each line of `disk`: librarian, author, or neither (it was in head). */
function owners(head: string, disk: string, claim: { before: string; after: string }) {
  const mid = piecesOf(creditedText(head, disk, claim));
  const base = piecesOf(head);
  return Object.fromEntries(piecesOf(disk).map((l) => [/<p>(.*)<\/p>/.exec(l)?.[1] ?? l, base.includes(l) ? 'old' : mid.includes(l) ? 'librarian' : 'author']));
}

test('the edit alone is all the librarian\'s', () => {
  const [before, after] = [p('one', 'two'), p('one', 'TWO', 'three')];
  assert.equal(creditedText(before, after, { before, after }), after);
});

test('an edit no longer on the page credits nothing, and neither does one committed already', () => {
  const [before, after] = [p('one', 'two'), p('one', 'TWO', 'three')];
  assert.equal(creditedText(before, before, { before, after }), before);
  assert.equal(creditedText(before, p('one', 'two', 'typed'), { before, after }), before);
  assert.equal(creditedText(after, after + p('typed'), { before, after }), after);
});

test('what the writer typed offline before and after the edit stays theirs, and so does a line of it they changed', () => {
  const head = p('one', 'two', 'three');
  const before = p('typed first', 'one', 'two', 'three');
  const after = p('typed first', 'one', 'TWO', 'added', 'added too', 'three');
  const disk = p('typed first', 'one', 'TWO', 'added', 'added too, by hand', 'three', 'typed last');
  assert.equal(creditedText(head, disk, { before, after }), p('one', 'TWO', 'added', 'three'));
  assert.deepEqual(owners(head, disk, { before, after }), {
    'typed first': 'author', one: 'old', TWO: 'librarian', added: 'librarian', 'added too, by hand': 'author', three: 'old', 'typed last': 'author',
  });
});

test('a page written without line breaks is credited by the paragraph', () => {
  const flat = (...l: string[]) => l.map((x, i) => `<p data-block="${i}">${x}</p>`).join('');
  const [before, after] = [flat('one', 'two'), flat('one', 'TWO')];
  const disk = flat('one by hand', 'TWO');
  assert.equal(creditedText(before, disk, { before, after }), after);
});

test('a page the librarian made is theirs but for what was typed into it', () => {
  const after = p('made');
  assert.equal(creditedText('', after + p('typed'), { before: '', after }), after);
});

// A small generator, seeded so a failure can be run again.
function random(seed: number) {
  let s = seed;
  return (n: number) => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return Math.floor((s / 2 ** 32) * n); };
}

test('random histories: every line goes to whoever wrote it last', () => {
  let credited = 0;
  for (let seed = 1; seed <= 3000; seed++) {
    const r = random(seed);
    let n = 0;
    const wrote = new Map<string, string>();
    /** Changes, adds and removes a few lines, each new one unique and noted as `who`'s. */
    const edit = (lines: string[], who: string, times: number) => {
      const out = [...lines];
      const fresh = () => { const l = `${who} ${n++}`; wrote.set(l, who); return l; };
      for (let i = 0; i < times; i++) {
        const at = r(out.length + 1);
        const kind = r(3);
        if (kind === 0 || at === out.length) out.splice(at, 0, fresh());
        else if (kind === 1) out[at] = fresh();
        else out.splice(at, 1);
      }
      return out;
    };
    const head = Array.from({ length: 1 + r(6) }, (_, i) => `head ${i}`);
    const before = edit(head, 'author', r(3));
    const after = edit(before, 'librarian', 1 + r(3));
    const disk = edit(after, 'author', r(3));
    const who = owners(p(...head), p(...disk), { before: p(...before), after: p(...after) });
    for (const [line, by] of Object.entries(who)) {
      const real = wrote.get(line) ?? 'old';
      if (real === 'author') assert.equal(by, 'author', `seed ${seed}: ${line}`);
      if (real === 'librarian' && by === 'librarian') credited++;
      // a line that took the place of one the writer had typed and not committed has no place in head
      if (real === 'librarian' && before.join() === head.join()) assert.equal(by, 'librarian', `seed ${seed}: ${line}\n${JSON.stringify({ head, before, after, disk })}`);
    }
  }
  assert.ok(credited > 1000, `the histories reached the case: ${credited}`);
});
