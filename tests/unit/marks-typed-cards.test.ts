// Rules for the card of a suggestion typed in a note (marks/typed-cards.ts):
// - it says what the suggestion changes, whole, who made it and when as the note gives them;
// - a change is accepted or declined, a highlight or comment only dismissed;
// - a comment that follows a highlight says which words it is about;
// - a refusal says why and what to do instead.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { typedMarks } from '../../src/librarian/typed-marks.ts';
import { cardOf, refusal, undoRefusal } from '../../src/hoard/marks/typed-cards.ts';

const cards = (body: string) => {
  const html = `<!doctype html>\n<body>\n${body}\n</body>\n`;
  const marks = typedMarks(html);
  return marks.map((_, i) => cardOf(html, marks, i));
};

test('a card says what it changes, with its words in full', () => {
  const long = 'wet '.repeat(100).trim();
  const said = cards([
    `<p>{++${long}++}</p>`, '<p>a {++b++} {--c--}{~~d~&gt;e~~}</p>', '<p>{++- f++}</p>', '<h2>{--g--}</h2>', '<p>{~~h~&gt;i~~}</p>',
  ].join('\n\n')).map(({ title, was, now }) => [title, was, now]);
  assert.deepEqual(said, [
    ['Insert paragraph', '', long], ['Insert', '', 'b'], ['Delete', 'c', ''], ['Replace', 'd', 'e'],
    ['Insert list item', '', 'f'], ['Delete heading', 'g', ''], ['Replace paragraph', 'h', 'i'],
  ]);
});

test('a card says who made it and when, as much as the note says', () => {
  const by = (attrs: string) => cards(`<p>a {${attrs}++b++}</p>`)[0]!.by;
  const day = new Date(2026, 10, 2).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  assert.equal(by('author="Quill" date="2026-11-02"'), `Quill · ${day}`);
  assert.equal(by('author="Quill" date="2026-11-02T12:15:00Z"'), `Quill · ${day}`);
  assert.equal(by('author="Quill" date="last spring"'), 'Quill · last spring');
  assert.equal(by('author="Quill"'), 'Quill');
  assert.equal(by('date="2026-11-02"'), `No name given · ${day}`);
  assert.equal(by(''), 'No name given');
});

test('a change is accepted or declined; a highlight and a comment are dismissed', () => {
  const labels = cards('<p>{++a++}{--b--}{~~c~&gt;d~~}{==e==}{&gt;&gt;f&lt;&lt;}</p>').map((c) => c.actions.map((a) => a.label).join(' '));
  assert.deepEqual(labels, ['Accept Decline', 'Accept Decline', 'Accept Decline', 'Dismiss', 'Dismiss']);
});

test('each comment has a card of its own, which names the highlighted words it follows', () => {
  const said = cards('<p>{==the gate==}{&gt;&gt;q&lt;&lt;}{&gt;&gt;r&lt;&lt;} then {&gt;&gt;s&lt;&lt;}</p>').map(({ title, was, note }) => [title, was, note]);
  assert.deepEqual(said, [['Highlight', 'the gate', ''], ['Comment on “the gate”', '', 'q'], ['Comment on “the gate”', '', 'r'], ['Comment', '', 's']]);
});

test('a refusal says why it cannot be done and what to do instead', () => {
  for (const verdict of ['accept', 'decline'] as const) {
    for (const why of ['stale', 'several'] as const) assert.match(refusal(why, verdict), /changed somewhere else.*nothing was changed.*shown again as it is now/);
    for (const why of ['formatting', 'list'] as const) {
      const said = refusal(why, verdict);
      assert.match(said, /Change the words in the note by hand/, said);
      assert.match(said, verdict === 'accept' ? /cannot be accepted.*decline it/ : /cannot be declined.*accept it/, said);
    }
  }
});

test('an undo that cannot be done says why, and that nothing was changed', () => {
  assert.match(undoRefusal('stale'), /have changed since.*nothing was changed/);
  assert.match(undoRefusal('several'), /more than once.*nothing was changed/);
});
