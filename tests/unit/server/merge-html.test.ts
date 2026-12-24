// Rule: an HTML merge holds every change of the server, and every word written offline stands in
// the page or in a suggestion on it, at most one to a paragraph, or the merge is refused.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeHtml } from '../../../server/merge/html.ts';
import { blocks } from '../../../server/merge/page.ts';
import type { OpenMark } from '../../../server/merge/pending.ts';
import { paragraphTexts } from '../../../src/hoard/html.ts';
import { anchorPoint } from '../../../src/hoard/marks/anchor.ts';
import { acceptAll } from './accept.ts';

const run = (b: string, s: string, o: string) => mergeHtml(Buffer.from(b), Buffer.from(s), Buffer.from(o));
/** The merged page and each suggestion as [kind, the paragraph it sits on, what it proposes]; null when refused. */
const merge = (b: string, s: string, o: string) => {
  const r = run(b, s, o);
  return r === null ? null : [r.bytes.toString(), ...r.suggestions.map((x) => [x.kind, x.pIdx, ...(x.proposed === undefined ? [] : [x.proposed])])];
};
const page = (...paragraphs: string[]) => paragraphs.map((p) => `<p>${p}</p>`).join('');

test('blocks split at top-level paragraphs and headings and join back to the same text', () => {
  const html = '<h2>Title</h2><p>A <i>b</i></p><blockquote><p>q1</p><p>q2</p></blockquote><p>c</p><ul><li>x</li></ul>';
  const parts = blocks(html);
  assert.deepEqual(parts, ['<h2>Title</h2>', '<p>A <i>b</i></p>', '<blockquote><p>q1</p><p>q2</p></blockquote>', '<p>c</p><ul><li>x</li></ul>']);
  assert.equal(parts.join(''), html);
  assert.equal(blocks('<p>a</p>\n<p>b</p>\n').join(''), '<p>a</p>\n<p>b</p>\n');
});

test('edits with an untouched paragraph between them both land, and other bytes survive whole', () => {
  assert.deepEqual(
    merge('<h2>T</h2><p>Café ☕ 😀.</p>\n<p>Two.</p>', '<h2>T, server</h2><p>Café ☕ 😀.</p>\n<p>Two.</p>', '<h2>T</h2><p>Café ☕ 😀.</p>\n<p>Two, <b>naïve</b> 😀.</p>'),
    ['<h2>T, server</h2><p>Café ☕ 😀.</p>\n<p>Two, <b>naïve</b> 😀.</p>'],
  );
});

const base = page('One.', 'Two.', 'Three.', 'Four.', 'Five.');
const with2 = (x: string, from = base) => from.replace('<p>Two.</p>', x);

test('one paragraph edited on both sides keeps the server words and suggests the offline ones, and other offline edits go in', () => {
  const server = with2('<p>Two, server.</p>');
  assert.deepEqual(merge(base, server, with2('<p>Two, <i>offline</i>.</p>').replace('Five', 'Five, offline')), [server.replace('Five', 'Five, offline'), ['substitution', 1, 'Two, offline.']]);
  const mark = run(base, server, with2('<p>Two, offline.</p>'))!.suggestions[0];
  assert.deepEqual([mark.anchor.exact, mark.anchor.prefix, mark.anchor.off], ['Two, server.', 'One.\n', 0]);
});

test('paragraphs added on both sides at one place are both kept, the offline ones as suggestions in their order', () => {
  assert.deepEqual(merge(base, `${base}<p>Six, server.</p>`, `${base}<p>Six, offline.</p><p>Seven.</p>`), [`${base}<p>Six, server.</p>`, ['insertion', 4, ' Six, offline. Seven.']]);
  assert.deepEqual(merge(base, `<p>Zero.</p>${base}`, `<p>0</p>${base}`), [`<p>Zero.</p>${base}`, ['insertion', 0, '0 ']], 'at the top of the page');
  const both = run(page('Anna sat.', 'Bob ran.'), page('Anna sat.', 'Bob ran fast.'), page('Anna sat.', 'Bob ran.', 'O1.', 'O2.', 'O3.'))!;
  assert.deepEqual(acceptAll(paragraphTexts(both.bytes.toString()), both.suggestions).paragraphs, ['Anna sat.', 'Bob ran fast. O1. O2. O3.'], 'they read in the order they were written');
});

test('an offline edit is suggested on the paragraph the server made of it or moved it to, with the words it was given there, and after its place where the server deleted it', () => {
  const offline = with2('<p>Two, offline.</p>');
  assert.deepEqual(merge(base, with2('<p>New here.</p><p>Two or so. Two.</p>'), offline)?.slice(1), [['substitution', 2, 'Two or so. Two, offline.']]);
  assert.deepEqual(merge(base, page('One.', 'Three.', 'Four.', 'Two.', 'Five.'), offline)?.slice(1), [['substitution', 3, 'Two, offline.']]);
  assert.deepEqual(merge(base, with2(''), offline), [with2(''), ['insertion', 0, ' Two, offline.']]);
});

test('a suggestion holds the changes of both sides to one paragraph, and the offline words where both changed the same ones', () => {
  const was = page('The storm broke over the harbour. She watched the light go out.');
  assert.deepEqual(
    merge(was, was.replace('broke', 'broke at last'), was.replace('light go out.', 'lamp go out, and swore.'))?.slice(1),
    [['substitution', 0, 'The storm broke at last over the harbour. She watched the lamp go out, and swore.']],
  );
  assert.deepEqual(merge(page('He ran quickly home.'), page('He ran fast home.'), page('He ran slowly home.'))?.slice(1), [['substitution', 0, 'He ran slowly home.']]);
  assert.deepEqual(merge(base, with2('<p>Two, server.</p>'), with2('<p>Two. More.</p>'))?.slice(1), [['insertion', 1, ' More.']], 'words added after the server\'s are only an insertion');
});

test('an offline edit goes to the paragraph with its words, whatever else changed around it, and never takes the place of another', () => {
  const was = page('Anna sat down.', 'Bob ran home.', 'Cat slept late.');
  const edited = page('Anna sat down.', 'Bob ran home, singing.', 'Cat slept late.');
  const wanted = [['substitution', 'Bob ran straight home.', 'Bob ran straight home, singing.']];
  const target = (server: string, offline = edited) => run(was, server, offline)!.suggestions.map((x) => [x.kind, x.anchor.exact, x.proposed]);
  assert.deepEqual(target(page('Anna sat down.', 'A new scene opens.', 'Bob ran straight home.', 'Cat slept late.')), wanted);
  assert.deepEqual(target(page('Anna sat down.', 'Bob ran straight home.', 'A new scene opens.', 'Cat slept late.')), wanted);
  assert.deepEqual(target(page('Bob ran straight home.', 'Anna sat down.', 'Cat slept late.')), wanted);
  assert.deepEqual(target(page('Anna sat down.', 'A new scene opens.', 'Cat slept late.')), [['insertion', '', ' Bob ran home, singing.']], 'replaced by the server, it goes in after its place');
  assert.deepEqual(target(page('Anna sat down.', 'A new scene opens.', 'Cat slept late.'), page('Anna sat down.', 'Cat slept late.')), [], 'the device never saw what it would take out');
});

test('an offline delete, split or move in a clash proposes nothing that would take out server words, and leaves the server order', () => {
  const server = with2('<p>Two, server.</p>');
  assert.deepEqual(merge(base, server, with2('')), [server], 'the device never saw what the server made of it');
  assert.deepEqual(merge(base, with2('<p>Two.</p><p>New.</p>'), with2('')), [with2('<p>Two.</p><p>New.</p>'), ['deletion', 1]]);
  assert.deepEqual(merge(base, server, with2('<p>Two</p><p>and a half.</p>'))?.slice(1), [['substitution', 1, 'Two and a half.']]);
  assert.deepEqual(merge(base, server, page('One.', 'Three.', 'Four.', 'Two.', 'Five.')), [server]);
  assert.deepEqual(merge(base, server, page('One.', 'Three.', 'Four.', 'Two, moved.', 'Five.'))?.slice(1), [['substitution', 1, 'Two, moved.']], 'moved and edited, it is offered where the server has it, once');
});

test('a move the server order overrules is handed back, and one that goes in or that the server made too is not', () => {
  const server = with2('<p>Two, server.</p>');
  const moved = (s: string, o: string) => run(base, s, o)!.moved.map((x) => [x.pIdx, x.text]);
  assert.deepEqual(moved(server, page('One.', 'Three.', 'Four.', 'Two.', 'Five.')), [[1, 'Two, server.']]);
  assert.deepEqual(moved(server, page('One.', 'Three.', 'Four.', 'Two, moved.', 'Five.')), [[1, 'Two, server.']]);
  assert.deepEqual(moved(server, page('One.', 'Two, offline.', 'Three.', 'Four.', 'Five.')), [], 'edited in place');
  assert.deepEqual(moved(server, page('One.', 'Two.', 'Three.', 'Five.', 'Four.')), [], 'it goes in');
  const both = page('One.', 'Three.', 'Four.', 'Two.', 'Five.');
  assert.deepEqual(moved(both, both), []);
  assert.deepEqual(moved(with2(''), both), [], 'taken out on the server');
});

test('two offline edits to paragraphs the server joined are one suggestion with both', () => {
  const server = page('One.', 'Two. Three.', 'Four.', 'Five.');
  assert.deepEqual(merge(base, server, page('One.', 'Two, offline.', 'Three, offline.', 'Four.', 'Five.')), [server, ['substitution', 1, 'Two, offline. Three, offline.']]);
});

const note = (text: string) => `<span class="fn" data-note="${text}" contenteditable="false">\u200b</span>`;
test('a clash that would lose the text of a footnote refuses the merge, and words beside one are still suggested', () => {
  const rain = (words: string, fn = '') => page('One.', `${words}${fn}`);
  assert.equal(merge(rain('Rain.'), rain('Rain fell.'), rain('Rain.', note('New'))), null, 'a new footnote');
  assert.equal(merge(rain('Rain.', note('A')), rain('Rain fell.', note('A')), rain('Rain.', note('B'))), null, 'one rewritten');
  assert.equal(merge(rain('Rain.', note('A')), rain('Hard rain.', note('A')), rain('Soft rain.', note('A'))), null, 'one the suggestion would write over');
  assert.equal(merge(rain('Rain.'), rain('Rain fell.'), `${rain('Rain.')}<p>New.${note('N')}</p>`), null, 'one in a new paragraph');
  assert.equal(merge(rain('Rain.'), rain('Rain fell.'), rain('Rain. More.', note('N'))), null, 'one beside new words');
  assert.deepEqual(merge(rain('Rain.'), rain('Rain.', note('S')), page('One.')), [rain('Rain.', note('S'))], 'one the device never saw keeps its paragraph');
  assert.deepEqual(merge(rain('Rain.'), rain('Rain.', note('S')), rain('Rain. More.')), [rain('Rain.', note('S')), ['insertion', 1, ' More.']]);
  assert.deepEqual(merge(rain('Rain.'), rain('Rain fell.'), rain('Rain.').replace('One.', `One.${note('N')}`))?.length, undefined, 'the paragraphs touch, so this clashes too');
  assert.deepEqual(merge(base, base.replace('Five', 'Five, server'), base.replace('One.', `One.${note('N')}`)), [base.replace('Five', 'Five, server').replace('One.', `One.${note('N')}`)], 'clear of the server it goes in');
});

test('typing on after a clash changes the suggestion there is, and settles it when its words are taken out again', () => {
  const server = with2('<p>Two, server.</p>');
  const first = with2('<p>Two. More.</p>');
  const one = run(base, server, first)!.suggestions[0];
  const waits = [{ id: 'm-1', ...one }];
  const next = (offline: string, on = server) => { const r = mergeHtml(Buffer.from(first), Buffer.from(on), Buffer.from(offline), waits)!; return [r.bytes.toString() === on, r.suggestions.map((x) => [x.pIdx, x.proposed, x.replaces]), r.settled]; };
  assert.deepEqual(next(with2('<p>Two. More still.</p>')), [true, [[1, ' More still.', ['m-1']]], []]);
  assert.deepEqual(next(with2('<p>Two. More.</p><p>And on.</p>')), [true, [[1, ' More. And on.', ['m-1']]], []]);
  assert.deepEqual(next(with2('<p>Two.</p>')), [true, [], ['m-1']]);
  assert.deepEqual(next(first.replace('Five.', 'Five, offline.')), [false, [], []], 'an edit elsewhere goes in and leaves it be');
  const other = (mark: OpenMark, sent: string, on: string, offline: string) => {
    const r = mergeHtml(...([sent, on, offline].map((x) => Buffer.from(x)) as [Buffer, Buffer, Buffer]), [mark])!;
    return [r.bytes.toString(), r.suggestions.map((x) => [x.kind, x.pIdx, x.proposed, x.replaces]), r.settled];
  };
  const sub = { id: 'm-2', ...run(base, server, with2('<p>Two, offline.</p>'))!.suggestions[0] };
  const again = with2('<p>Two, server again.</p>');
  assert.deepEqual(other(sub, with2('<p>Two, offline.</p>'), again, with2('<p>Two, offline still.</p>'))[1], [['substitution', 1, 'Two, offline still.', ['m-2']]], 'the paragraph it was made on was edited since');
  const top = { id: 'm-5', ...run(base, `<p>Zero.</p>${base}`, `<p>0</p>${base}`)!.suggestions[0] };
  assert.deepEqual(other(top, `<p>0</p>${base}`, `<p>Zero.</p>${base}`, `<p>0 and on</p>${base}`)[1], [['insertion', 0, '0 and on ', ['m-5']]], 'at the start of a paragraph');
  const end = { id: 'm-6', ...run(base, `${base}<p>Six, server.</p>`, `${base}<p>Six, offline.</p>`)!.suggestions[0] };
  const changed = page('One.', 'Two.', 'Three.', 'Four.', 'Nothing alike.', 'Nor here.');
  assert.deepEqual(other(end, `${base}<p>Six, offline.</p>`, changed, `${base}<p>Six, offline. More.</p>`)[1], [['insertion', 3, ' Six, offline. More.', ['m-6']]], 'the paragraph it was made on is gone: it goes after the last one that is still there');
  const del = { id: 'm-3', ...run(base, with2('<p>Two.</p><p>New.</p>'), with2(''))!.suggestions[0] };
  assert.deepEqual(other(del, with2(''), with2(''), with2('').replace('Five', 'Five, offline')), [with2('').replace('Five', 'Five, offline'), [], ['m-3']], 'the paragraph it would take out is gone');
  assert.deepEqual(other(del, with2(''), with2('<p>Two.</p><p>New.</p>'), base), [with2('<p>Two.</p><p>New.</p>'), [], ['m-3']], 'the delete is undone');
  const less = { id: 'm-4', ...run(base, server, with2('<p>Two. a &lt; b</p>'))!.suggestions[0] };
  assert.deepEqual(other(less, with2('<p>Two. a &lt; b</p>'), base, with2('<p>Two. a &lt; b</p>').replace('Three', 'Three, offline')), [base.replace('Three', 'Three, offline'), [], []], 'the next paragraph touches no change');
});

test('a long run of paragraphs changed on both sides merges in seconds, not minutes', () => {
  const many = (extra: string) => Array.from({ length: 3000 }, (_, i) => `<p>${'the storm broke over the old harbour and she watched the light go out '.repeat(3)}${i}${extra}</p>`).join('');
  const started = performance.now();
  const r = run(many(''), many(' server'), many(' offline'))!;
  assert.equal(r.suggestions.length, 3000);
  assert.ok(r.suggestions.every((x, i) => x.pIdx === i && x.proposed === ' offline'), 'each on its own paragraph');
  assert.ok(performance.now() - started < 10000);
});

test('a change both sides made alike at one place needs no suggestion', () => {
  const both = with2('<p>Two, both.</p>');
  assert.deepEqual(merge(base, both, both.replace('Five', 'Five, offline')), [both.replace('Five', 'Five, offline')]);
  assert.deepEqual(merge(base, with2(''), with2('').replace('Five', 'Five, offline')), [with2('').replace('Five', 'Five, offline')]);
  const moved = page('One.', 'Three.', 'Four.', 'Two.', 'Five.');
  assert.deepEqual(merge(base, moved, moved), [moved]);
  assert.deepEqual(merge(base, `${base}<p>Six.</p>`, `${base}<p>Six.</p><p>Seven.</p>`), [`${base}<p>Six.</p>`, ['insertion', 5, ' Seven.']], 'typed on after a save that was let go of');
});

test('a clashing change no mark can carry refuses the merge: a heading, a list, an image, or markup alone', () => {
  const page2 = `<h2>Title</h2>${base}<ul><li>x</li></ul>`;
  assert.equal(merge(page2, page2.replace('Title', 'Title, server'), page2.replace('Title', 'Title, offline')), null);
  assert.equal(merge(page2, page2.replace('x', 'x, server'), page2.replace('x', 'x, offline')), null);
  assert.equal(merge(page2, page2.replace('One', 'One, server'), page2.replace('<h2>Title</h2>', '')), null);
  assert.equal(merge(base, with2('<p>Two, server.</p>'), with2('<p><i>Two.</i></p>')), null);
  assert.equal(merge(base, with2('<p>Two, both.</p>'), with2('<p><i>Two, both.</i></p>')), null);
  assert.equal(merge(base, with2('<p>Two, server.</p>'), with2('<p><img src="a.png"></p>')), null);
  assert.equal(merge(base, `${base}<p>Six.</p>`, `${base}<p><i>Six.</i></p>`), null, 'the same new words in other markup');
  assert.equal(merge('<h2>a</h2>', '<h2>b</h2>', '<h2>a</h2><p>Words.</p>'), null, 'no paragraph to sit on');
  assert.equal(merge(page2, page2.replace('One', 'One, server'), page2.replace('Four', 'Four, offline').replace('x', 'y'))?.length, 1, 'clear of the server, all of these go in');
});

test('a clash over an empty line or a line break inside a paragraph keeps the words', () => {
  assert.deepEqual(merge(page('One.', '', 'Three.'), page('One, server.', '', 'Three.'), page('One.', 'Written in.', 'Three.'))?.slice(1), [['insertion', 1, 'Written in.']], 'words written in an empty line go in that line');
  const server = with2('<p></p>');
  assert.deepEqual(merge(base, server, with2('<p>Two<br>lines.</p>')), [server, ['insertion', 0, ' Two lines.']]);
  assert.deepEqual(merge(base, with2('<p>Two, server.</p>'), with2('<p><br></p>')), [with2('<p>Two, server.</p>')]);
  assert.deepEqual(merge(base, with2('<p>Two.</p><p>Server.</p>'), with2('<p>Two.</p><p></p>')), [with2('<p>Two.</p><p>Server.</p>')], 'an empty line holds nothing to keep');
});

// Rule: a device that types on keeps one suggestion with each of its words in it once, wherever
// the paragraph it was made on has gone meanwhile, and asks for nothing the page has by now.
test('typing on finds the suggestion by the words of the device\'s own page, not by where it stood', () => {
  const three = (two: string) => page('One is here.', ...(two === '' ? [] : [two]), 'Three ends.');
  const first = run(three('Two is there.'), three('Two is there now.'), three('Two is there. q1'))!.suggestions.map((x) => ({ id: 'm-1', ...x }));
  const next = (on: string, offline = 'Two is there. q1 q2') => {
    const r = mergeHtml(...([three('Two is there. q1'), on, three(offline)].map((x) => Buffer.from(x)) as [Buffer, Buffer, Buffer]), first)!;
    return [r.suggestions.map((x) => [x.pIdx, x.proposed, x.replaces]), r.settled, r.taken];
  };
  assert.deepEqual(next(three('')), [[[0, ' Two is there. q1 q2', ['m-1']]], [], []], 'its paragraph was deleted');
  assert.deepEqual(next(three('Nobody came at all.')), [[[0, ' Two is there. q1 q2', ['m-1']]], [], []], 'or written anew');
  assert.deepEqual(next(page('One was here.', 'Two is there then.', 'Three did end.')), [[[1, ' q1 q2', ['m-1']]], [], []], 'everything around it was edited');
  assert.deepEqual(next(three(''), ''), [[], ['m-1'], []], 'the device deleted it too');
  assert.deepEqual(next(three(''), 'Two is there. q1'), [[], [], []], 'the device left it as it was, and so does the merge');
  assert.deepEqual(next(three('Two is there now. q1')), [[[1, ' q2', []]], [], ['m-1']], 'its words were accepted, so only what came after is asked for');
  assert.deepEqual(next(three('Two is there now. q1'), 'Two is there. q1'), [[], [], ['m-1']]);
});

test('a suggestion that holds two paragraphs of the device is replaced only by both of them', () => {
  const two = (first: string, second: string) => page('One is here.', first, ...(second === '' ? [] : [second]));
  const sent = two('Two was here at dawn. q1', 'New words q2.');
  const [mark, ...none] = run(page('One is here.', 'Two is here.'), page('One is here.', 'Two is here now.'), sent)!.suggestions;
  assert.deepEqual([mark.kind, mark.proposed, none], ['substitution', 'Two was here at dawn. q1 New words q2.', []]);
  const next = (offline: string) => mergeHtml(Buffer.from(sent), Buffer.from(page('One is here.')), Buffer.from(offline), [{ id: 'm-1', ...mark }])!;
  const one = (r: { suggestions: { proposed?: string; replaces: string[] }[]; settled: string[] }) => [r.suggestions.map((x) => [x.proposed, x.replaces]), r.settled];
  assert.deepEqual(one(next(two('Two was here at dawn. q1', 'New words q2. q3'))), [[[' Two was here at dawn. q1 New words q2. q3', ['m-1']]], []]);
  assert.deepEqual(one(next(two('Two was here at dawn. q1', ''))), [[[' Two was here at dawn. q1', ['m-1']]], []], 'one of them taken out');
  assert.deepEqual(one(next(page('One is here.'))), [[], ['m-1']], 'both');
});

test('words accepted elsewhere for a deleted paragraph are not asked for again while the page they are in is on its way', () => {
  const sent = page('One is here.', 'Two is here now.', 'Three.');
  const server = page('One is here.', 'Three.');
  const lines = ['One is here.', 'Three.'];
  const accepted = { id: 'm-1', kind: 'insertion', state: 'accepted', anchor: anchorPoint(lines, { pIdx: 0, off: 12 }), proposed: ' Two is here' };
  const later = { id: 'm-2', kind: 'insertion', state: 'open', anchor: anchorPoint(['One is here. Two is here', 'Three.'], { pIdx: 0, off: 24 }), proposed: ' now.' };
  const merged = mergeHtml(Buffer.from(sent), Buffer.from(server), Buffer.from(page('One is here.', 'Two is here now. And more.', 'Three.')), [accepted, later])!;
  assert.deepEqual(merged.suggestions.map((x) => [x.proposed, x.replaces]), [[' now. And more.', ['m-2']]]);
});

test('typing on in a paragraph of which a part was rejected and the rest accepted does not ask for the accepted words again', () => {
  const lines = ['One is here.', 'Three.'];
  const accepted = { id: 'm-1', kind: 'insertion', state: 'accepted', anchor: anchorPoint(lines, { pIdx: 0, off: 12 }), proposed: ' q3' };
  const [sent, now] = ['q1 q2 q3', 'q1 q2 q3 q4'].map((mine) => page('One is here.', mine, 'Three.'));
  for (const [name, first] of [['on its way', 'One is here.'], ['there', 'One is here. q3']]) {
    const merged = mergeHtml(Buffer.from(sent), Buffer.from(page(first, 'Three.')), Buffer.from(now), [accepted])!;
    assert.deepEqual(merged.suggestions.map((s) => [s.pIdx, s.proposed]), [[0, ' q1 q2 q4']], name);
  }
});

test('words the device accepted itself go into the page with the save that has them, whatever is left of the paragraph it typed them in', () => {
  const lines = ['One is here.', 'Four.'];
  const mark = { id: 'm-1', kind: 'insertion', state: 'accepted', anchor: anchorPoint(lines, { pIdx: 0, off: 12 }), proposed: ' Three is new' };
  // it typed the third paragraph after a second that the server has deleted meanwhile
  const sent = page('One is here.', 'Two.', 'Three is new', 'Four.');
  const into = (...paragraphs: string[]) => {
    const r = mergeHtml(Buffer.from(sent), Buffer.from(page(...lines)), Buffer.from(page(...paragraphs)), [mark])!;
    return [r.bytes.toString(), r.suggestions.map((x) => x.proposed)];
  };
  const both = page('One is here. Three is new', 'Four.');
  assert.deepEqual(into('One is here. Three is new', 'Two.', 'Three is new', 'Four.'), [both, [' Three is new']], 'its page has them twice');
  assert.deepEqual(into('One is here. Three is new', 'Two.', 'Four.'), [both, []]);
  assert.deepEqual(into('One is here. Three is new', 'Four.'), [both, []]);
  assert.deepEqual(into('One <i>is</i> here. Three is new and more', 'Four.'), [page('One <i>is</i> here. Three is new and more', 'Four.'), []]);
  // Accepted on the other device, they are still on their way.
  assert.deepEqual(into('One is here.', 'Two.', 'Three is new and more', 'Four.'), [page(...lines), [' and more']]);
});

test('a rewritten paragraph that reached the page before its suggestion was closed is not asked for twice', () => {
  const [old, taken] = ['Two was here.', 'So Two was here. Three and four.'];
  const mark = run(page('One.', 'Two is here.'), page('One.', old), page('One.', taken))!.suggestions[0];
  assert.equal(mark.kind, 'substitution');
  const asked = { ...mark, id: 'm-1', proposed: taken };
  const next = mergeHtml(Buffer.from(page('One.', taken)), Buffer.from(page('New.', 'One.', taken)), Buffer.from(page('One.', 'So Two was here. Not three. Three and four.')), [asked])!;
  assert.deepEqual([next.bytes.toString(), next.suggestions, next.taken], [page('New.', 'One.', 'So Two was here. Not three. Three and four.'), [], ['m-1']]);
});

test('a line break between two words keeps them apart, however the suggestion came about', () => {
  const verse = (text: string, ...more: string[]) => page(text, ...more, 'End.');
  const typed = (server: string, sent: string, more: string) => {
    const [b, s, o, o2] = [verse('alpha beta<br>gamma delta'), server, verse(sent), verse(more)];
    const [mark] = run(b, s, o)!.suggestions;
    return mergeHtml(Buffer.from(o), Buffer.from(s), Buffer.from(o2), [{ id: 'm-1', ...mark }])!.suggestions.map((x) => [x.kind, x.proposed, x.replaces]);
  };
  assert.deepEqual(typed(verse('alpha beta<br>gamma delta', 'New.'), 'alpha beta<br>gamma delta q1', 'alpha beta<br>gamma delta q1 q2'), [['insertion', ' q1 q2', ['m-1']]]);
  assert.deepEqual(typed(verse('alpha big beta<br>gamma delta'), 'alpha beta<br>gamma small delta', 'alpha beta<br>gamma small delta q2'), [['substitution', 'alpha big beta gamma small delta q2', ['m-1']]]);
});
