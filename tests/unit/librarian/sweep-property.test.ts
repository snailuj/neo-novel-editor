// Rules, over made-up notes: outside the marks a sweep adds, every byte of every note
// stays; accepting every card gives the note with only its tags, and a space beside each,
// gone; declining every card gives the note's bytes back; and a second run, whatever the
// writer answered, changes nothing.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { page, settled, sweepVault } from './sweep-support.ts';

function dice(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
}

type Pick = ReturnType<typeof dice>;

const WORDS = ['kite', 'kettle', 'anvil', 'moss', 'ferry', 'plum', 'sieve', 'cocoa'];

/** Lines of a note, and the same once its tags are taken out, both written by hand. */
type Piece = (word: () => string) => [was: string[], then: string[]];

const line = (was: string, then = was): [string[], string[]] => [[was], [then]];
const list = (a: string, b: string) => ['<ul>', `<li>${a}</li>`, `<li><input type="checkbox" checked> ${b}</li>`, '</ul>'];

const PIECES: Record<string, Piece> = {
  behind: (w) => { const [a, b] = [w(), w()]; return line(`<p>${a} ${b} #todo</p>`, `<p>${a} ${b}</p>`); },
  front: (w) => { const a = w(); return line(`<p>#todo ${a}</p>`, `<p>${a}</p>`); },
  middle: (w) => { const [a, b] = [w(), w()]; return line(`<p>${a} #todo ${b}</p>`, `<p>${a} ${b}</p>`); },
  twice: (w) => { const a = w(); return line(`<p>${a} #todo #todo</p>`, `<p>${a}</p>`); },
  hard: (w) => { const a = w(); return line(`<p>${a}&nbsp;#todo</p>`, `<p>${a}</p>`); },
  linked: (w) => { const a = w(); return line(`<p><a href="x.html">${a}</a> #todo</p>`, `<p><a href="x.html">${a}</a></p>`); },
  bold: (w) => { const [a, b] = [w(), w()]; return line(`<p><b>${a}</b> #todo ${b}</p>`, `<p><b>${a}</b> ${b}</p>`); },
  item: (w) => {
    const a = w();
    return [['<ul>', `<li><input type="checkbox"> ${a} #todo</li>`, '</ul>'], ['<ul>', `<li><input type="checkbox"> ${a}</li>`, '</ul>']];
  },
  heading: (w) => { const [a, b, c] = [w(), w(), w()]; return [[`<h2>${a} #todo</h2>`, ...list(b, c)], [`<h2>${a}</h2>`, ...list(b, c)]]; },
  lone: (w) => { const [a, b] = [w(), w()]; return [['<p>#todo</p>', ...list(a, b)], list(a, b)]; },
  // none of these is a tag that can be taken out
  nested: (w) => line(`<p>${w()} #todo/${w()}</p>`),
  quoted: (w) => line(`<p><code>#todo</code> ${w()}</p>`),
  cut: (w) => { const a = w(); return line(`<p><em>${a} #to</em>do</p>`); },
  ticked: (w) => { const a = w(); return [list(a, `${a} #todo`), list(a, `${a} #todo`)]; },
  plain: (w) => line(`<p>${w()}.</p>`),
};

function madeNote(pick: Pick, made: string[]) {
  const word = () => pick(WORDS);
  const pieces = Array.from({ length: pick([1, 2, 3, 5]) }, () => {
    const name = pick(Object.keys(PIECES));
    made.push(name);
    return PIECES[name]!(word);
  });
  return { was: page(...pieces.flatMap(([w]) => w)), then: page(...pieces.flatMap(([, t]) => t)) };
}

const ADDED = /\{author="Crispus" date="2027-03-05"--|--\}/g;

test('over random notes, a card is all a sweep adds, and it takes out the tags and no more', (t) => {
  const made: string[] = [];
  let cards = 0;
  for (let seed = 1; seed <= 80; seed++) {
    const pick = dice(seed);
    const notes = Object.fromEntries(['inbox/a.html', 'lore/b.html', 'writing/c.html'].map((rel) => [rel, madeNote(pick, made)]));
    const v = sweepVault(t, Object.fromEntries(Object.entries(notes).map(([rel, n]) => [rel, n.was])));
    const got = v.sweep();
    assert.equal(got.code, 0, got.err);
    const first = v.all();
    for (const [rel, { was, then }] of Object.entries(notes)) {
      const now = v.read(rel);
      const where = `seed ${seed}, ${rel}\n${now}`;
      cards += [...now.matchAll(/\{author=/g)].length;
      assert.equal(now.replace(ADDED, ''), was, where);
      assert.equal(settled(now, 'decline'), was, where);
      assert.equal(settled(now, 'accept'), then, where);
    }
    assert.deepEqual([v.sweep().out, v.all()], ['', first], `seed ${seed}: a second run`);
    for (const rel of Object.keys(notes)) v.write(rel, settled(v.read(rel), pick(['accept', 'decline'])));
    const answered = v.all();
    assert.deepEqual([v.sweep().out, v.all()], ['', answered], `seed ${seed}: a run after the answers`);
  }
  for (const name of Object.keys(PIECES)) assert.ok(made.filter((m) => m === name).length > 10, name);
  assert.ok(cards > 200, `only ${cards} cards`);
});
