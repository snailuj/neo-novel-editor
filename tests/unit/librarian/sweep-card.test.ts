// Rule: a card takes out one tag and the space beside it and nothing else, as the app itself
// settles it; where the app would refuse the mark, or a chapter's comments could not quote
// the words, no card is made.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chapterAnchor, typedCards } from '../../../src/librarian/sweep/card.ts';
import { found } from '../../../src/librarian/sweep/find.ts';
import { settleTyped, typedMarks } from '../../../src/librarian/typed-marks.ts';

const page = (...body: string[]) => ['<!doctype html>', '<body>', ...body, '</body>', ''].join('\n');
const cutsOf = (html: string) => found(html).groups.flatMap((g) => g.tags);
const carded = (html: string) => typedCards(html, cutsOf(html), '2027-03-05');
const OPEN = '{author="Crispus" date="2027-03-05"--';

/** The note with every card in it answered, by the app's own reading of them. */
function settled(html: string, verdict: 'accept' | 'decline'): string {
  let out = html;
  for (let marks = typedMarks(out); marks.length; marks = typedMarks(out)) {
    const got = settleTyped(out, marks[0]!, verdict);
    assert.ok('html' in got, JSON.stringify(got));
    out = got.html;
  }
  return out;
}

test('a card wraps the tag and its space, and no other byte changes', () => {
  const was = page('<p>Oil the gate #todo</p>', '<h2>Errands #todo</h2>', '<ul>', '<li>sweep</li>', '</ul>', '<p><b>#todo</b> rake</p>');
  const got = carded(was);
  assert.equal(got.refused.length, 0);
  assert.equal(got.html, page(`<p>Oil the gate${OPEN} #todo--}</p>`, `<h2>Errands${OPEN} #todo--}</h2>`, '<ul>', '<li>sweep</li>', '</ul>', `<p><b>${OPEN}#todo--}</b> rake</p>`));
  assert.equal(settled(got.html, 'decline'), was);
  assert.equal(settled(got.html, 'accept'), page('<p>Oil the gate</p>', '<h2>Errands</h2>', '<ul>', '<li>sweep</li>', '</ul>', '<p><b></b> rake</p>'));
});

test('two tags side by side take one space each between them, never the same one twice', () => {
  const was = page('<p>#todo #todo oil the gate</p>', '<p>rake #todo #todo</p>');
  const got = carded(was);
  assert.equal(got.refused.length, 0);
  assert.equal(settled(got.html, 'decline'), was);
  assert.equal(settled(got.html, 'accept'), page('<p>oil the gate</p>', '<p>rake</p>'));
});

test('a tag that fills its own paragraph goes with the paragraph, as the app accepts it', () => {
  const was = page('<p>#todo</p>', '<ul>', '<li>sweep</li>', '</ul>');
  const got = carded(was);
  assert.equal(got.html, page(`<p>${OPEN}#todo--}</p>`, '<ul>', '<li>sweep</li>', '</ul>'));
  assert.equal(settled(got.html, 'accept'), page('<ul>', '<li>sweep</li>', '</ul>'));
});

test('no card is made across part of a bold phrase or a link, or inside a highlight', () => {
  for (const line of ['<em>oil #to</em>do', '<a href="x.html">#to</a>do oil', '#to<b>do</b> oil', '{== oil #todo ==} gate']) {
    const was = page(`<p>${line}</p>`, '<p>rake #todo</p>');
    const got = carded(was);
    assert.equal(got.refused.length, 1, line);
    assert.equal(got.html, page(`<p>${line}</p>`, `<p>rake${OPEN} #todo--}</p>`), line);
  }
});

test('a chapter\'s card quotes the tag and its space, with the chapter\'s words either side', () => {
  const html = '<p>Rain all week.</p>\n<p>Name the ferry &amp; pier #todo</p>\n<p>Dry.</p>\n';
  assert.deepEqual(chapterAnchor(html, cutsOf(html)[0]!), {
    exact: ' #todo', prefix: ' all week.\nName the ferry & pier', suffix: '\nDry.', pIdx: 1, off: 21, commit: null,
  });
});

test('a chapter\'s card is not made for a tag outside its paragraphs or across formatting', () => {
  for (const html of ['<ul><li>oil #todo</li></ul>\n', '<p>oil #<em>todo</em></p>\n']) assert.equal(chapterAnchor(html, cutsOf(html)[0]!), null, html);
});
