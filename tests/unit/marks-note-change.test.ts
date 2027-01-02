// Rules for a suggestion settled or put back in a note's file (marks/note-change.ts):
// - Only-Its-Own-Bytes: whatever another device did to the file since it was read, the
//   result is the file as that device left it with this one suggestion settled, or put back;
// - No-Guess: where its bytes are gone, or there more than once, nothing is written;
// - It-Gives-Up: a file that changes at each try is not tried for ever.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeNote, takenBack } from '../../src/hoard/marks/note-change.ts';
import { settleInLater, settleTyped, typedMarks, type Settled, type Verdict } from '../../src/librarian/typed-marks.ts';

const note = (body: string) => `<!doctype html>\n<title>Harbour</title>\n<body>\n${body}\n</body>\n`;
const ONE = '{author="Quill" ripple="rp_1"++one++}';
const TWO = '{author="Quill" ripple="rp_2"++two++}';
const NOTE = note(`<p>${ONE}</p>\n\n<p>${TWO}</p>\n\n<p>The tide turns.</p>`);

/** A file that another device writes `theirs` to, one text at each of the pane's reads or writes. */
function file(start: string, ...theirs: string[]) {
  const it = {
    text: start as string | null,
    writes: 0,
    read: async () => it.text,
    write: async (before: string, after: string) => {
      if (theirs.length) it.text = theirs.shift()!;
      if (it.text !== before) return { ok: false, reason: 'stale' };
      it.text = after;
      it.writes++;
      return { ok: true };
    },
  };
  return it;
}

/** As the cards settle one: where it was read in the text shown, and by its bytes in a later one. */
function settling(shown: string, at: number, verdict: Verdict): (html: string) => Settled {
  const marks = typedMarks(shown);
  return (html) => (html === shown ? settleTyped(html, marks[at]!, verdict) : settleInLater(html, marks[at]!, marks, verdict));
}

test('in a file as it was shown, the one chosen is settled, of two alike too', async () => {
  const twins = note('<p>a {++b++} c {++b++} d</p>');
  const disk = file(twins);
  assert.deepEqual(await changeNote(disk, twins, settling(twins, 1, 'accept')), { from: twins, to: note('<p>a {++b++} c b d</p>') });
  assert.equal(disk.text, note('<p>a {++b++} c b d</p>'));
});

test('words another device put beside a suggestion, or anywhere, stay where they are when it is settled', async () => {
  const theirs = [
    NOTE.replace(ONE, `Kept words. ${ONE}`), NOTE.replace(ONE, `${ONE} Kept words.`), NOTE.replace(TWO, `Kept words. ${TWO}`),
    NOTE.replace(`<p>${ONE}</p>\n\n`, `<p>Kept words.</p>\n\n<p>${ONE}</p>\n\n`), NOTE.replace(TWO, 'two'),
  ];
  for (const now of theirs) {
    assert.notEqual(now, NOTE);
    for (const [at, raw, word] of [[0, ONE, 'one'], [1, TWO, 'two']] as const) {
      if (!now.includes(raw)) continue;
      const disk = file(NOTE, now);
      const done = await changeNote(disk, NOTE, settling(NOTE, at, 'accept'));
      assert.deepEqual(done, { from: now, to: now.replace(raw, word) });
      assert.equal(disk.text, now.replace(raw, word));
    }
  }
  // the one that was lost to a merge
  const disk = file(NOTE, theirs[0]!);
  await changeNote(disk, NOTE, settling(NOTE, 0, 'decline'));
  assert.equal(disk.text, note(`<p>Kept words. </p>\n\n<p>${TWO}</p>\n\n<p>The tide turns.</p>`));
});

test('a suggestion changed, settled or copied by another device is refused, and nothing is written', async () => {
  const twins = note('<p>a {++b++} c {++b++} d</p>');
  const cases: [shown: string, now: string, why: string][] = [
    [NOTE, NOTE.replace('++one++', '++won++'), 'stale'],
    [NOTE, NOTE.replace(ONE, 'one'), 'stale'],
    [NOTE, NOTE.replace(ONE, `${ONE} ${ONE}`), 'several'],
    // of two alike, the one left may be the other
    [twins, twins.replace('a {++b++}', 'a b'), 'several'],
    [twins, twins.replace(' d', ' e'), 'several'],
  ];
  for (const [shown, now, why] of cases) {
    const disk = file(shown, now);
    assert.deepEqual(await changeNote(disk, shown, settling(shown, 0, 'accept')), { moved: true, refused: why });
    assert.deepEqual([disk.text, disk.writes], [now, 0]);
  }
});

test('a file that changes at each try is tried a few times, and one that is gone or refused not again', async () => {
  const grown = Array.from({ length: 9 }, (_, i) => NOTE.replace('The tide', `${'So '.repeat(i + 1)}the tide`));
  const twice = file(NOTE, grown[0]!, grown[1]!, grown[2]!);
  assert.deepEqual(await changeNote(twice, NOTE, settling(NOTE, 0, 'accept')), { from: grown[2], to: grown[2]!.replace(ONE, 'one') });
  const busy = file(NOTE, ...grown);
  assert.deepEqual(await changeNote(busy, NOTE, settling(NOTE, 0, 'accept')), { moved: true, unwritten: { ok: false, reason: 'stale' } });
  assert.equal(busy.writes, 0);
  const gone = file(NOTE, NOTE.replace('tide', 'wind'));
  gone.read = async () => null;
  assert.deepEqual(await changeNote(gone, NOTE, settling(NOTE, 0, 'accept')), { moved: true, unwritten: null });
  const held = { read: async () => assert.fail('read again'), write: async () => ({ ok: false, reason: 'held' }) };
  assert.deepEqual(await changeNote(held, NOTE, settling(NOTE, 0, 'accept')), { moved: false, unwritten: { ok: false, reason: 'held' } });
});

// ---- putting one back -----------------------------------------------------------------------

const settled = (before: string, at: number, verdict: Verdict) => {
  const done = settling(before, at, verdict)(before);
  assert.ok('html' in done);
  return { before, after: done.html };
};

test('a suggestion is put back in a note changed elsewhere, which keeps that change', () => {
  const long = note(`<p>The old wall leans ${ONE} over the grey water of the old harbour.</p>\n\n<p>The bell rings.</p>\n\n<p>${TWO}</p>\n\n<p>Gulls call over the roofs.</p>\n\n<p>The tide turns.</p>`);
  const changes = [(s: string) => s, (s: string) => s.replace('tide turns', 'tide runs'), (s: string) => s.replace('<p>The old wall', '<p>Kept words.</p>\n\n<p>The old wall'), (s: string) => s.replace('old harbour', 'new harbour')];
  for (const at of [0, 1]) {
    for (const verdict of ['accept', 'decline'] as const) {
      const was = settled(long, at, verdict);
      assert.notEqual(was.after, was.before);
      for (const change of changes) assert.deepEqual(takenBack(change(was.after), was), { html: change(was.before) }, `${at} ${verdict} ${change}`);
    }
  }
});

test('a suggestion is not put back where its words, or those beside them, have changed or stand twice', () => {
  const was = settled(NOTE, 0, 'accept');
  assert.deepEqual(takenBack(was.after.replace('one', 'won'), was), { why: 'stale' });
  assert.deepEqual(takenBack(was.after.replace('<p>one', '<p>Kept words. one'), was), { why: 'stale' });
  assert.deepEqual(takenBack(was.after.replace('<p>one</p>\n\n', '').replace('The tide turns.', 'one'), was), { why: 'stale' }, 'the same word elsewhere');
  assert.deepEqual(takenBack('', was), { why: 'stale' });
  assert.deepEqual(takenBack(was.after + was.after, was), { why: 'several' });
});

test('of words that stand in many places in a note, the suggestion goes back to its own', () => {
  const line = '<p>The bell rings at every turn of the tide, and rings again.</p>';
  const before = note([line, line, line.replace('and rings', `and ${ONE}rings`), line, line].join('\n'));
  const was = settled(before, 0, 'decline');
  assert.equal(was.after.split(line).length, 6);
  const grown = (s: string) => s.replace('<body>\n', '<body>\n<p>First of all.</p>\n');
  assert.deepEqual(takenBack(grown(was.after), was), { html: grown(was.before) });
});
