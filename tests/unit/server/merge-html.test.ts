// Rule: an HTML merge holds every change of the server, and every paragraph written offline
// stands in the page or whole on one card, or the merge is refused.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeHtml, type OpenCard } from '../../../server/merge/html.ts';
import { blocks } from '../../../server/merge/page.ts';
import { letters } from '../../../src/hoard/html.ts';

const run = (b: string, s: string, o: string, cards: OpenCard[] = []) => mergeHtml(Buffer.from(b), Buffer.from(s), Buffer.from(o), cards);
/** The merged page and each card as [paragraph, what it would take out, what it would put in]; null when refused. */
const merge = (b: string, s: string, o: string) => {
  const r = run(b, s, o);
  return r === null ? null : [r.bytes.toString(), ...r.suggestions.map((x) => [x.pIdx, x.swap.page.map(letters), x.swap.card.map(letters)])];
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

test('a paragraph edited on both sides keeps the server words, and the device\'s whole paragraph goes on a card, with its markup', () => {
  const server = with2('<p>Two, server.</p>');
  assert.deepEqual(merge(base, server, with2('<p>Two, <i>offline</i>.</p>').replace('Five', 'Five, offline')), [server.replace('Five', 'Five, offline'), [1, ['Two, server.'], ['Two, offline.']]]);
  const [card] = run(base, server, with2('<p>Two, <i>offline</i>.</p>'))!.suggestions;
  assert.deepEqual([card.kind, card.anchor.exact, card.anchor.prefix, card.proposed, card.swap], ['substitution', 'Two, server.', 'One.\n', 'Two, offline.', { page: ['<p>Two, server.</p>'], card: ['<p>Two, <i>offline</i>.</p>'] }]);
});

test('what only resembles the other side\'s words is not taken for them', () => {
  const was = page('She came in.', 'It was late.');
  const [phone, laptop] = ['She came in. He looked at the door.', 'She came in. He looked at the window.'];
  assert.deepEqual(merge(was, page(phone, 'It was late.'), page(laptop, 'It was late.'))?.slice(1), [[0, [phone], [laptop]]]);
  assert.deepEqual(merge(was, page(`${phone} "Yes," he said. Yes.`, 'It was late.'), page('She came in. Yes.', 'It was late.'))?.slice(1), [[0, [`${phone} "Yes," he said. Yes.`], ['She came in. Yes.']]]);
  assert.deepEqual(merge(was, `${was}<p>He looked at the door.</p>`, `${was}<p>He looked at the window.</p>`), [`${was}<p>He looked at the door.</p><p>He looked at the window.</p>`]);
});

test('changes to neighbouring paragraphs both go in, each paragraph on its own', () => {
  assert.deepEqual(merge(base, with2('<p>Two, server.</p>'), base.replace('Three.', 'Three, offline.')), [with2('<p>Two, server.</p>').replace('Three.', 'Three, offline.')]);
  assert.deepEqual(merge(base, with2('<p>Two, server.</p>'), with2('<p>Two.</p><p>New.</p>')), [with2('<p>Two, server.</p><p>New.</p>')]);
});

test('paragraphs added on both sides at one place all go in, the server\'s first, and the same one once', () => {
  assert.deepEqual(merge(base, `${base}<p>Six, server.</p>`, `${base}<p>Six, offline.</p><p>Seven.</p>`), [`${base}<p>Six, server.</p><p>Six, offline.</p><p>Seven.</p>`]);
  assert.deepEqual(merge(base, `<p>Zero.</p>${base}`, `<p>0</p>${base}`), [`<p>Zero.</p><p>0</p>${base}`], 'at the top of the page');
  assert.deepEqual(merge(base, `${base}<p>Six.</p>`, `${base}<p>Six.</p><p>Seven.</p>`), [`${base}<p>Six.</p><p>Seven.</p>`], 'typed on after a save that was let go of');
});

test('a device that writes on at the end of a chapter keeps its new paragraphs in the page, whatever the other wrote there', () => {
  const was = page('One.', 'He went out.');
  assert.deepEqual(merge(was, `${was}<p>M.</p>`, page('One.', 'He went out. It rained.', 'N.')), [page('One.', 'He went out. It rained.', 'N.', 'M.')], 'the server only added');
  assert.deepEqual(
    merge(was, page('One.', 'He went out. She slept.', 'M.'), page('One.', 'He went out. It rained.', 'N.')),
    [page('One.', 'He went out. She slept.', 'M.', 'N.'), [1, ['He went out. She slept.'], ['He went out. It rained.']]],
    'only the paragraph both went on with is asked about',
  );
  assert.deepEqual(merge(page('One.', '<br>'), page('One.', 'Server.'), page('One.', 'Offline.')), [page('One.', 'Server.', 'Offline.')], 'an empty paragraph is no more than a place to write');
});

test('a paragraph split or joined on one side and edited on the other is one card with all of its pieces', () => {
  const was = page('One.', 'He came in and he sat down.', 'Three.');
  const edited = page('One.', 'He came in, wet, and he sat down.', 'Three.');
  const split = page('One.', 'He came in.', 'And he sat down.', 'Three.');
  assert.deepEqual(merge(was, split, edited), [split, [1, ['He came in.', 'And he sat down.'], ['He came in, wet, and he sat down.']]]);
  assert.deepEqual(merge(was, edited, split), [edited, [1, ['He came in, wet, and he sat down.'], ['He came in.', 'And he sat down.']]]);
  const joined = page('One.', 'Two. Three.', 'Four.', 'Five.');
  assert.deepEqual(merge(base, joined, base.replace('Three.', 'Three, offline.')), [joined, [1, ['Two. Three.'], ['Two.', 'Three, offline.']]]);
  assert.deepEqual(merge(base, base, joined), [joined]);
});

test('a paragraph taken out on one side and edited on the other is not gone: a card asks', () => {
  const server = with2('<p>Two, server.</p>');
  assert.deepEqual(merge(base, server, with2('')), [server, [1, ['Two, server.'], []]]);
  assert.equal(run(base, server, with2(''))!.suggestions[0].kind, 'deletion');
  assert.deepEqual(merge(base, with2(''), with2('<p>Two, offline.</p>')), [with2(''), [0, [], ['Two, offline.']]]);
  const [card] = run(base, with2(''), with2('<p>Two, offline.</p>'))!.suggestions;
  assert.deepEqual([card.kind, card.swap.after, card.anchor.off], ['insertion', '<p>One.</p>', 4]);
  assert.equal(run(base, base.replace('<p>One.</p>', ''), base.replace('One.', 'One, offline.'))!.suggestions[0].swap.after, null, 'at the top of the page');
  const both = run(base, page('One.', 'Four.', 'Five.'), page('One.', 'Two, offline.', 'Three, offline.', 'Four.', 'Five.'))!.suggestions;
  assert.deepEqual(both.map((x) => x.proposed), ['Two, offline.\nThree, offline.'], 'two in a row are one card');
});

test('a moved paragraph stands once: a move goes in, and where the server changed the paragraph it stays there', () => {
  const server = with2('<p>Two, server.</p>');
  const down = (two: string) => page('One.', 'Three.', 'Four.', two, 'Five.');
  const r = run(base, server, down('Two.'))!;
  assert.deepEqual([r.bytes.toString(), r.suggestions, r.moved], [server, [], [{ pIdx: 1, text: 'Two, server.' }]]);
  assert.deepEqual(merge(base, base.replace('Five', 'Five, server'), down('Two.')), [down('Two.').replace('Five', 'Five, server')]);
  assert.deepEqual(merge(base, down('Two.'), with2('<p>Two, offline.</p>')), [down('Two, offline.')], 'moved on the server, edited offline');
  assert.deepEqual(merge(base, down('Two.'), with2('')), [page('One.', 'Three.', 'Four.', 'Five.')], 'or taken out');
  assert.deepEqual(merge(base, down('Two.'), down('Two.')), [down('Two.')]);
  assert.deepEqual(merge(base, page('One.', 'Three.', 'Two.', 'Four.', 'Five.'), page('Two.', 'Three.', 'Four.', 'Five.', 'One.')), [page('Three.', 'Two.', 'Four.', 'Five.', 'One.')], 'each its own');
  assert.deepEqual(merge(base, server, down('Two, moved.')), [page('One.', 'Two, server.', 'Three.', 'Four.', 'Two, moved.', 'Five.'), [1, ['Two, server.'], []]], 'moved and edited, both stand and the card offers to take out the server\'s');
});

const note = (text: string) => `<span class="fn" data-note="${text}" contenteditable="false">\u200b</span>`;
test('a card keeps the footnotes of the device\'s paragraph', () => {
  const [card] = run(page('One.', 'Rain.'), page('One.', `Rain fell.${note('S')}`), page('One.', `Rain.${note('A &amp; B')}`))!.suggestions;
  assert.deepEqual(card.swap, { page: [`<p>Rain fell.${note('S')}</p>`], card: [`<p>Rain.${note('A &amp; B')}</p>`] });
});

test('typing on after a clash changes the words on the device\'s own card, and settles it when the paragraphs are the same again', () => {
  const server = with2('<p>Two, server.</p>');
  const sent = with2('<p>Two, offline.</p>');
  const mark = { id: 'm-1', ...run(base, server, sent)!.suggestions[0] };
  const next = (offline: string, on = server) => { const r = run(sent, on, offline, [mark])!; return [r.bytes.toString(), r.suggestions.map((x) => [x.pIdx, ...x.swap.page.map(letters), '>', ...x.swap.card.map(letters), x.replaces]), r.settled]; };
  assert.deepEqual(next(with2('<p>Two, offline. More.</p>')), [server, [[1, 'Two, server.', '>', 'Two, offline. More.', ['m-1']]], []]);
  assert.deepEqual(next(with2('<p>Two, offline. More.</p><p>And on.</p>')), [with2('<p>Two, server.</p><p>And on.</p>'), [[1, 'Two, server.', '>', 'Two, offline. More.', ['m-1']]], []]);
  assert.deepEqual(next(server), [server, [], ['m-1']]);
  assert.deepEqual(next(with2('')), [server, [[1, 'Two, server.', '>', ['m-1']]], []], 'the device took it out: the card asks for that');
  assert.deepEqual(next(sent.replace('Five.', 'Five, offline.')), [server.replace('Five.', 'Five, offline.'), [], []], 'an edit elsewhere goes in and leaves it be');
  const again = with2('<p>Nothing alike at all.</p>');
  assert.deepEqual(next(with2('<p>Two, offline. More.</p>'), again), [again, [[1, 'Nothing alike at all.', '>', 'Two, offline. More.', ['m-1']]], []], 'the server\'s was written anew since');
  assert.deepEqual(next(with2('<p>Two, offline. More.</p>'), with2('')), [with2(''), [[0, '>', 'Two, offline. More.', ['m-1']]], []], 'or taken out');
  assert.deepEqual(next(with2('<p>Two, offline. More.</p>'), sent), [with2('<p>Two, offline. More.</p>'), [], []], 'accepted, the page has it');
});

test('typing on in some of the paragraphs of a card, on what the other device cut, stays on that card', () => {
  const was = page('One.', 'Two.', 'Three.', 'Four.', 'Five.');
  const server = page('One.', 'Five.');
  const sent = page('One.', 'Two, mine.', 'Three.', 'Four, mine.', 'Five.');
  const cards = run(was, server, sent)!.suggestions.map((x, i) => ({ id: `m-${i + 1}`, ...x }));
  const shown = (r: ReturnType<typeof run>) => r!.suggestions.map((x) => [x.swap.card.map(letters), x.replaces]);
  assert.deepEqual(cards.map((x) => x.swap.card.map(letters)), [['Two, mine.'], ['Four, mine.']], 'Three is cut, and is on no card');
  const next = run(sent, server, sent.replace('Two, mine.', 'Two, mine. More.').replace('Four, mine.', 'Four, mine. More.'), cards);
  assert.deepEqual(shown(next), [[['Two, mine. More.'], ['m-1']], [['Four, mine. More.'], ['m-2']]]);
});

test('a card with several paragraphs is replaced only by all of them', () => {
  const was = page('One.', 'He came in and he sat down.', 'Three.');
  const server = page('One.', 'He came in, wet, and he sat down.', 'Three.');
  const sent = page('One.', 'He came in.', 'And he sat down.', 'Three.');
  const mark = { id: 'm-1', ...run(was, server, sent)!.suggestions[0] };
  const next = (offline: string, on = server) => run(sent, on, offline, [mark])!.suggestions.map((x) => [x.swap.page.map(letters), x.swap.card.map(letters), x.replaces]);
  assert.deepEqual(next(sent.replace('sat down', 'lay down')), [[['He came in, wet, and he sat down.'], ['He came in.', 'And he lay down.'], ['m-1']]]);
  assert.deepEqual(next(sent.replace('sat down', 'lay down'), page('One.', 'Three.')), [[[], ['He came in.', 'And he lay down.'], ['m-1']]]);
});

test('two cards with the same words stay two', () => {
  const was = page('One.', 'Two.', 'Three.');
  const server = page('One, server.', 'Two.', 'Three, server.');
  const sent = page('Yes.', 'Two.', 'Yes.');
  const cards = run(was, server, sent)!.suggestions.map((x, i) => ({ id: `m-${i + 1}`, ...x }));
  const next = (offline: string) => run(sent, server, offline, cards)!.suggestions.map((x) => [x.pIdx, x.proposed, x.replaces]);
  assert.deepEqual(next(page('Yes.', 'Two.', 'Yes. Yes.')), [[2, 'Yes. Yes.', ['m-2']]]);
  assert.deepEqual(next(page('Yes, no.', 'Two.', 'Yes.')), [[0, 'Yes, no.', ['m-1']]]);
});

test('a card that would take a paragraph out goes when the device puts the paragraph back', () => {
  const server = with2('<p>Two, server.</p>');
  const mark = { id: 'm-1', ...run(base, server, with2(''))!.suggestions[0] };
  assert.deepEqual([run(with2(''), server, server, [mark])!.settled, run(with2(''), server, with2('').replace('Five', '5'), [mark])!.settled], [['m-1'], []]);
});

test('a change both sides made alike needs no card', () => {
  const both = with2('<p>Two, both.</p>');
  assert.deepEqual(merge(base, both, both.replace('Five', 'Five, offline')), [both.replace('Five', 'Five, offline')]);
  assert.deepEqual(merge(base, with2(''), with2('').replace('Five', 'Five, offline')), [with2('').replace('Five', 'Five, offline')]);
});

test('a clashing change no card can carry refuses the merge: a heading, a list, an image, or the same words around another image', () => {
  const page2 = `<h2>Title</h2>${base}<ul><li>x</li></ul>`;
  assert.equal(merge(page2, page2.replace('Title', 'Title, server'), page2.replace('Title', 'Title, offline')), null);
  assert.equal(merge(page2, page2.replace('x', 'x, server'), page2.replace('x', 'x, offline')), null);
  assert.equal(merge(base, with2('<p>Two.<img src="a.png"></p>'), with2('<p>Two.<img src="b.png"></p>')), null);
  assert.equal(merge(page2, page2.replace('Title', '<b>Title</b>'), page2.replace('Title', '<i>Title</i>')), null);
  assert.equal(merge(base, with2('<p>Two, server.</p>'), with2('<p><img src="a.png"></p>')), null);
  assert.equal(merge(page2, page2.replace('One', 'One, server'), page2.replace('Four', 'Four, offline').replace('x', 'y'))?.length, 1, 'clear of the server, all of these go in');
});

test('footnotes are part of a paragraph: where both sides changed them a card asks, and the rest goes in', () => {
  const n = (text: string) => `Two.${note(text)}`;
  const more = (html: string) => html.replace('Five.', 'Five, offline.');
  const cards = (b: string, s: string, o: string) => { const r = run(b, s, more(o))!; return [r.bytes.toString() === more(s), r.restyled, r.suggestions.map((x) => [x.kind, x.pIdx, x.swap.page, x.swap.card])]; };
  const at = (inner: string) => with2(`<p>${inner}</p>`);
  const cases: [string, string, string, string][] = [
    ['both add one', 'Two.', n('Server.'), n('Offline.')],
    ['both change it', n('Was.'), n('Server.'), n('Offline.')],
    ['one changes it, one takes it out', n('Was.'), n('Server.'), 'Two.'],
    ['one changes the words, one the note', n('Was.'), `Two, server.${note('Was.')}`, n('Offline.')],
  ];
  for (const [name, b, s, o] of cases) assert.deepEqual(cards(at(b), at(s), at(o)), [true, [], [['substitution', 1, [`<p>${s}</p>`], [`<p>${o}</p>`]]]], name);
  assert.deepEqual(cards(base, at(n('Both.')), at(n('Both.'))), [true, [], []]);
  // The device types on in the note on its card.
  const [sent, server] = [at(n('Offline.')), at(n('Server.'))];
  const card = { id: 'm-1', ...run(base, server, sent)!.suggestions[0] };
  assert.deepEqual(run(sent, server, at(n('Offline, more.')), [card])!.suggestions.map((x) => [x.swap.card, x.replaces]), [[[`<p>${n('Offline, more.')}</p>`], ['m-1']]]);
  assert.deepEqual(run(base, page('One.', 'Two.', 'Three.', 'Four.', 'Five.', n('S')), page('One.', 'Two.', 'Three.', 'Four.', 'Five.', n('O')))!.bytes.toString(), page('One.', 'Two.', 'Three.', 'Four.', 'Five.', n('S'), n('O')), 'new paragraphs that differ in a note both go in');
});

test('the same words in other formatting stand as the server has them, the rest goes in, and the device\'s are handed on', () => {
  const more = (html: string) => html.replace('Five.', 'Five, offline.');
  const result = (b: string, s: string, o: string) => { const r = run(b, s, more(o))!; return [r.bytes.toString(), r.suggestions, r.restyled]; };
  const [bold, italic] = ['<p><b>Two.</b></p>', '<p><i>Two.</i></p>'];
  assert.deepEqual(result(base, with2(bold), with2(italic)), [more(with2(bold)), [], [{ pIdx: 1, offline: italic }]]);
  assert.deepEqual(result(base, with2(bold), with2('<p class="poetry">Two.</p>')), [more(with2(bold)), [], [{ pIdx: 1, offline: '<p class="poetry">Two.</p>' }]]);
  assert.deepEqual(result(base, with2(`<p>Two.</p>${bold}`), with2(`<p>Two.</p>${italic}`)), [more(with2(`<p>Two.</p>${bold}`)), [], [{ pIdx: 2, offline: italic }]], 'put in by both');
  const down = (two: string) => page('One.', 'Three.', 'Four.', two, 'Five.');
  assert.deepEqual(result(base, with2('<p>Two, server.</p>'), down('<i>Two.</i>')), [more(with2('<p>Two, server.</p>')), [], [{ pIdx: 1, offline: italic }]], 'moved on the device, changed on the server');
  const last = (two: string) => page('One.', 'Three.', 'Four.', 'Five.', two);
  assert.deepEqual(result(base, last('<b>Two.</b>'), down('<i>Two.</i>')), [more(last('<b>Two.</b>')), [], [{ pIdx: 4, offline: italic }]], 'moved by both');
  assert.deepEqual(result(base, last('Two.'), down('<i>Two.</i>')), [more(last('<i>Two.</i>')), [], []], 'only the device changed how it looks');
  assert.deepEqual(result(base, last('<b>Two.</b>'), down('Two.')), [more(last('<b>Two.</b>')), [], []], 'only the server did');
  assert.deepEqual(result(base, with2(bold), base), [more(with2(bold)), [], []]);
});

test('a line break inside a paragraph is part of its words', () => {
  const verse = (text: string) => page('One.', text);
  assert.deepEqual(merge(verse('a rose is<br>a rose'), verse('a rose is a rose'), verse('a rose is<br>a red rose')), [verse('a rose is a rose'), [1, ['a rose is a rose'], ['a rose is\na red rose']]]);
});

test('a long run of paragraphs changed on both sides merges in seconds, not minutes', () => {
  const many = (extra: string) => Array.from({ length: 3000 }, (_, i) => `<p>${'the storm broke over the old harbour and she watched the light go out '.repeat(3)}${i}${extra}</p>`).join('');
  const started = performance.now();
  const r = run(many(''), many(' server'), many(' offline'))!;
  assert.equal(r.suggestions.length, 3000);
  assert.ok(r.suggestions.every((x, i) => x.pIdx === i && x.proposed!.endsWith(' offline')), 'each on its own paragraph');
  const cards = r.suggestions.map((x, i) => ({ id: `m-${i}`, ...x }));
  assert.equal(run(many(' offline'), many(' server'), many(' offline, on'), cards)!.suggestions.length, 3000);
  assert.ok(performance.now() - started < 10000);
});
