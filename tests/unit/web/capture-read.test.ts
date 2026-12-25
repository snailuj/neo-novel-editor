// Reading a page back, and changing one line of it. The author may have edited the page on
// another device, so every byte this file is not asked to change has to stay.
import assert from 'node:assert/strict';
import test from 'node:test';
import { applyEdits, countOf, plainText, readCapture, tick, addItem, type Edit } from '../../../src/web/capture-read.ts';

const HEAD = '<!doctype html>\n<meta charset="utf-8">\n<title>Fish &amp; chips</title>\n<meta name="created" content="2026-12-24">\n<body>\n';
const LIST = `${HEAD}<ul>\n<li><input type="checkbox"> Milk</li>\n<li><input type="checkbox" checked> Bread</li>\n<li><input type="checkbox"> Tea &lt;loose&gt;</li>\n</ul>\n`;

/** The lines that differ between two texts of as many lines, or the lines added when one is longer. */
function changed(before: string, after: string): string[] {
  const [a, b] = [before.split('\n'), after.split('\n')];
  if (a.length === b.length) return b.filter((line, i) => line !== a[i]);
  const at = b.findIndex((line, i) => line !== a[i]);
  assert.deepEqual([...b.slice(0, at), ...b.slice(at + b.length - a.length)], a, 'only whole lines were added, in one place');
  return b.slice(at, at + b.length - a.length);
}

test('a saved list reads back as its title, its items and which are ticked', () => {
  const page = readCapture(LIST)!;
  assert.equal(page.kind, 'list');
  assert.equal(page.title, 'Fish & chips');
  assert.deepEqual(page.items.map((i) => [i.text, i.on]), [['Milk', false], ['Bread', true], ['Tea <loose>', false]]);
});

test('a saved note reads back as its paragraphs', () => {
  const page = readCapture(`${HEAD}<p>One &amp; two</p>\n<p>Three</p>\n`)!;
  assert.equal(page.kind, 'note');
  assert.deepEqual(page.lines.map((l) => l.text), ['One & two', 'Three']);
});

test('a tick changes the line of its item and no other byte', () => {
  const on = tick(LIST, 0, true)!;
  assert.deepEqual(changed(LIST, on), ['<li><input type="checkbox" checked> Milk</li>']);
  assert.equal(tick(on, 0, false), LIST, 'and taking it off puts every byte back');
  assert.deepEqual(changed(LIST, tick(LIST, 1, false)!), ['<li><input type="checkbox"> Bread</li>']);
  assert.equal(tick(LIST, 1, true), LIST, 'a tick that is there already changes nothing');
  assert.equal(tick(LIST, 3, true), null, 'there is no fourth item');
  assert.equal(tick(LIST, -1, true), null);
});

test('a tick reads the box however a browser or another editor wrote it, and leaves its other attributes', () => {
  const cases: [string, boolean, string][] = [
    ['<input checked type=checkbox>', true, '<input type=checkbox>'],
    ['<input type="checkbox" checked="">', true, '<input type="checkbox">'],
    ["<INPUT CHECKED='checked' TYPE='CheckBox' disabled>", true, "<INPUT TYPE='CheckBox' disabled>"],
    ['<input type="checkbox" checked="checked" />', true, '<input type="checkbox" />'],
    ['<input type="checkbox" checked/>', true, '<input type="checkbox"/>'],
    ['<input\n  type="checkbox"\n  checked\n>', true, '<input\n  type="checkbox"\n>'],
    ['<input disabled type="checkbox">', false, '<input disabled type="checkbox" checked>'],
    ['<input type="checkbox" />', false, '<input type="checkbox" checked />'],
    ['<input type="checkbox"/>', false, '<input type="checkbox" checked/>'],
    ['<input data-was="checked" title="a > b" type="checkbox">', false, '<input data-was="checked" title="a > b" type="checkbox" checked>'],
    ['<input data-was="checked" type="checkbox" checked aria-checked="true">', true, '<input data-was="checked" type="checkbox" aria-checked="true">'],
    ['<input type=checkbox/>', false, ''], // an unquoted value may hold the slash: not a checkbox
  ];
  for (const [box, on, flipped] of cases) {
    const html = `${HEAD}<ul>\n<li>${box} Milk</li>\n</ul>\n`;
    if (flipped === '') { assert.equal(readCapture(html), null, box); continue; }
    assert.deepEqual(readCapture(html)?.items.map((i) => [i.text, i.on]), [['Milk', on]], box);
    assert.equal(tick(html, 0, !on), html.replace(box, flipped), box);
    assert.equal(readCapture(tick(html, 0, !on)!)!.items[0].on, !on, box);
  }
});

test('an added item is one new line before the end of the list', () => {
  assert.deepEqual(changed(LIST, addItem(LIST, 'Jam & <cream>')!), ['<li><input type="checkbox"> Jam &amp; &lt;cream&gt;</li>']);
  assert.equal(readCapture(addItem(LIST, 'Jam')!)!.items.at(-1)!.text, 'Jam');
  const crlf = LIST.replaceAll('\n', '\r\n');
  assert.equal(addItem(crlf, 'Jam'), crlf.replace('</ul>', '<li><input type="checkbox"> Jam</li>\r\n</ul>'), 'the line ends as the others do');
  const indented = `${HEAD}  <ul>\n    <li><input type="checkbox"> Milk</li>\n  </ul>\n`;
  assert.deepEqual(changed(indented, addItem(indented, 'Jam')!), ['    <li><input type="checkbox"> Jam</li>']);
  const oneLine = `${HEAD}<ul><li><input type="checkbox"> Milk</li></ul>`;
  assert.deepEqual(readCapture(addItem(oneLine, 'Jam')!)!.items.map((i) => i.text), ['Milk', 'Jam']);
  assert.equal(addItem(oneLine, 'Jam')!.replace('\n<li><input type="checkbox"> Jam</li>\n', ''), oneLine);
  const empty = `${HEAD}<ul>\n</ul>\n`;
  assert.deepEqual(changed(empty, addItem(empty, 'Jam')!), ['<li><input type="checkbox"> Jam</li>'], 'a list that starts empty can be filled');
});

test('words around a list are kept and shown, and the list can still be ticked', () => {
  const html = `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Shop</title>\n<style>li { color: red }</style>\n</head>\n<body class="x">\n<h2>Before <em>noon</em></h2>\n<!-- mine -->\n<p>Take the\n  blue bag.</p>\n<ul>\n<li id="a"><label><input type="checkbox"> <em>Lamp</em>&nbsp;oil<br>two</label></li>\n<li>receipts</li>\n</ul>\n<p>Then home.</p>\n</body>\n</html>\n`;
  const page = readCapture(html)!;
  assert.deepEqual(page.lines.map((l) => [l.kind, l.text]), [['heading', 'Before noon'], ['text', 'Take the blue bag.'], ['item', 'Lamp oil two'], ['bullet', 'receipts'], ['text', 'Then home.']]);
  assert.deepEqual(changed(html, tick(html, 0, true)!), ['<li id="a"><label><input type="checkbox" checked> <em>Lamp</em>&nbsp;oil<br>two</label></li>']);
  assert.deepEqual(changed(html, addItem(html, 'Jam')!), ['<li><input type="checkbox"> Jam</li>']);
});

test('with two lists on a page every item can be ticked, and a new one goes on the last tick list', () => {
  const html = `${HEAD}<ul>\n<li><input type="checkbox"> Milk</li>\n</ul>\n<p>Later</p>\n<ol>\n<li><input type="checkbox"> Rope</li>\n</ol>\n<ul>\n<li>just a note</li>\n</ul>\n`;
  assert.deepEqual(changed(html, tick(html, 1, true)!), ['<li><input type="checkbox" checked> Rope</li>']);
  assert.deepEqual(readCapture(addItem(html, 'Jam')!)!.lines.map((l) => l.text), ['Milk', 'Later', 'Rope', 'Jam', 'just a note']);
});

test('a page it does not understand is refused by every call', () => {
  const body = (html: string) => HEAD + html;
  const milk = '<li><input type="checkbox"> Milk</li>';
  const strange: Record<string, string> = {
    'a list in a list': body(`<ul>\n<li><input type="checkbox"> Food<ul>${milk}</ul></li>\n</ul>`),
    'an item with no end': body('<ul>\n<li><input type="checkbox"> Milk\n<li><input type="checkbox"> Bread\n</ul>'),
    'a list with no end': body(`<ul>\n${milk}\n`),
    'a list closed twice': body(`<ul>\n${milk}\n</ul>\n</ul>`),
    'a table': body(`<table><tr><td>${milk}</td></tr></table>`),
    'a quote': body(`<blockquote>\n<p>Words</p>\n</blockquote>\n<ul>\n${milk}\n</ul>`),
    'words outside any paragraph': body(`Loose words\n<ul>\n${milk}\n</ul>`),
    'a paragraph in an item': body('<ul>\n<li><input type="checkbox"> <p>Milk</p></li>\n</ul>'),
    'two boxes in an item': body('<ul>\n<li><input type="checkbox"> Milk <input type="checkbox"></li>\n</ul>'),
    'a box after the words': body('<ul>\n<li>Milk <input type="checkbox"></li>\n</ul>'),
    'another kind of input': body('<ul>\n<li><input type="text"> Milk</li>\n</ul>'),
    'a stray angle bracket': body(`<ul>\n<li><input type="checkbox"> 3 < 4</li>\n</ul>`),
    'a comment with no end': body(`<ul>\n${milk}\n</ul>\n<!-- `),
    'tags that cross': body('<p>one <em>two</p>\n<p>three</em></p>'),
    'no page at all': '',
    'plain text': 'Milk\nBread',
  };
  for (const [what, html] of Object.entries(strange)) {
    assert.equal(readCapture(html), null, what);
    assert.equal(tick(html, 0, true), null, what);
    assert.equal(addItem(html, 'Jam'), null, what);
  }
  assert.equal(addItem(`${HEAD}<p>A note</p>\n`, 'Jam'), null, 'a note has no list to add to');
});

test('an edit finds its item by its words wherever the item has moved to', () => {
  const moved = LIST.replace('<ul>\n', '<ul>\n<li><input type="checkbox"> Eggs</li>\n');
  const done = applyEdits(moved, [{ op: 'tick', text: 'Milk', nth: 0, on: true }])!;
  assert.deepEqual(changed(moved, done.html), ['<li><input type="checkbox" checked> Milk</li>']);
  assert.deepEqual(done.missed, []);
  const twice = LIST.replace('Bread', 'Milk');
  assert.deepEqual(readCapture(applyEdits(twice, [{ op: 'tick', text: 'Milk', nth: 1, on: false }])!.html)!.items.map((i) => i.on), [false, false, false], 'the second Milk is its own item');
  const fewer = applyEdits(LIST, [{ op: 'tick', text: 'Milk', nth: 1, on: true }])!;
  assert.equal(readCapture(fewer.html)!.items[0].on, true, 'with one Milk left, that is the one');
});

test('an edit whose item is gone is reported, and the other edits still land', () => {
  const gone: Edit = { op: 'tick', text: 'Cheese', nth: 0, on: true };
  const done = applyEdits(LIST, [gone, { op: 'add', text: 'Jam', nth: 0 }])!;
  assert.deepEqual(done.missed, [gone]);
  assert.equal(readCapture(done.html)!.items.at(-1)!.text, 'Jam');
  assert.equal(applyEdits('<table></table>', [gone]), null);
});

test('any run of edits applied twice is the same as applied once', () => {
  const words = ['Milk', 'Bread', 'Jam', 'Tea <loose>', 'Lamp  oil', ' Salt &nbsp; '];
  let seed = 11;
  const next = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  for (let round = 0; round < 500; round++) {
    // built as the page builds them: an added item counts the ones that read the same before it
    let html = LIST;
    const edits: Edit[] = [];
    for (let i = 0; i < 1 + next(6); i++) {
      const text = words[next(words.length)];
      const same = countOf(readCapture(html)!, text);
      const edit: Edit = next(2) || same === 0 ? { op: 'add', text, nth: same } : { op: 'tick', text, nth: next(same), on: next(2) === 1 };
      edits.push(edit);
      html = applyEdits(html, [edit])!.html;
    }
    assert.equal(applyEdits(html, edits)!.html, html, JSON.stringify(edits));
  }
});

test('the words of any page can be shown, whatever its shape', () => {
  const html = '<html><head><title>T</title><style>p{}</style></head><body><script>bad()</script><blockquote><p>One &amp;\n two</p><p>Three&#33;</p></blockquote><table><tr><td>a</td><td>b</td></tr></table>4 < 5 &hellip; &eacute;';
  assert.deepEqual(plainText(html), ['One & two', 'Three!', 'a', 'b', '4 < 5 \u2026 &eacute;']);
  assert.deepEqual(plainText('Milk\nBread'), ['Milk Bread']);
  assert.deepEqual(plainText(''), []);
});
