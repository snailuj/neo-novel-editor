// Rule: a sweep finds every bare #todo a writer typed as prose, and no other; each one
// gives the words it stands among, or the unticked items of the list it heads, and the
// bytes that go when the tag is taken out: the tag and one space beside it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Group, type Node, found } from '../../../src/librarian/sweep/find.ts';

const page = (...body: string[]) => ['<!doctype html>', '<meta charset="utf-8">', '<title>Shed</title>', '<body>', ...body, '</body>', ''].join('\n');

const words = (nodes: readonly Node[]): unknown[] => nodes.map((n) => (n.subs.length ? [n.words, words(n.subs)] : n.words));
const tasks = (html: string) => found(html).groups.flatMap((g: Group) => words(g.tasks));
const cuts = (html: string) => found(html).groups.flatMap((g: Group) => g.tags.map((t) => html.slice(t.from, t.to)));

test('a tag among other words gives those words, and one space beside it goes with it', () => {
  for (const [line, said, cut] of [
    ['<p>Oil the gate #todo</p>', 'Oil the gate', ' #todo'],
    ['<p>#todo oil the gate</p>', 'oil the gate', '#todo '],
    ['<p>Oil #todo the gate</p>', 'Oil the gate', ' #todo'],
    ['<p>#todo: oil the gate</p>', 'oil the gate', '#todo'],
    ['<p>Oil the gate&nbsp;#todo</p>', 'Oil the gate', '&nbsp;#todo'],
    ['<p>Oil the gate (#todo)</p>', 'Oil the gate ()', '#todo'],
  ] as const) {
    assert.deepEqual([tasks(page(line)), cuts(page(line))], [[said], [cut]], line);
  }
});

test('only the bare word counts', () => {
  for (const line of [
    'oil #todo/shed', 'oil #todos', 'oil #todo-later', 'oil #when/spring', 'oil x#todo', 'oil ##todo',
    'oil page.html#todo', 'oil https://shed.example/#todo', 'oil [[#todo]]', 'oil #todo.md',
  ]) assert.deepEqual(tasks(page(`<p>${line}</p>`)), [], line);
});

test('a tag in code, a comment, an attribute or the head is not one the writer asks with', () => {
  for (const html of [
    page('<p>Type <code>oil #todo</code> here</p>'),
    page('<pre>oil #todo</pre>'),
    page('<p>Oil <!-- a > b #todo --> the gate</p>'),
    page('<p><a href="x.html" title="do #todo">the gate</a></p>'),
    page('<p><span class="fn" data-note="see #todo"></span>the gate</p>'),
    '<!doctype html>\n<title>Shed #todo</title>\n<meta name="tags" content="#todo">\n<body>\n<p>the gate</p>\n</body>\n',
    '<!doctype html>\n<head><h1>#todo head</h1></head>\n<body>\n<p>the gate</p>\n</body>\n',
  ]) assert.deepEqual(tasks(html), [], html);
});

test('a tag inside a pending suggestion or comment does not count, and its words are left out of a line', () => {
  for (const mark of [
    '{author="X" date="2027-01-01"++oil #todo now++}', '{-- #todo--}', '{~~ #todo~&gt;done~~}', '{&gt;&gt;#todo&lt;&lt;}', '{>> #todo <<}',
  ]) assert.deepEqual(tasks(page(`<p>Gate ${mark} here</p>`)), [], mark);
  assert.deepEqual(tasks(page('<p>{== #todo ==} oil it</p>')), ['oil it']);
  assert.deepEqual(tasks(page('<p>Oil {++the new++} gate{-- and latch--} #todo</p>')), ['Oil gate and latch']);
});

test('a line keeps a link as it is shown and a typed [[Name]] as typed', () => {
  const html = page('<p>Ask <a href="Rosa%20Lind.html">Rosa</a> about [[Gate Posts]] &amp; paint #todo</p>');
  assert.deepEqual(tasks(html), ['Ask Rosa about [[Gate Posts]] & paint']);
});

test('a line ends at a break and at each block', () => {
  assert.deepEqual(tasks(page('<p>Gate<br>Oil the latch #todo<br>Rake</p>')), ['Oil the latch']);
  assert.deepEqual(tasks(page('<table><tr><td>Gate</td><td>oil it #todo</td></tr></table>')), ['oil it']);
});

const LONG = 'The old gate has leaned since the storm and the posts are soft at the base. We should set two new posts before spring comes round again. '
  + 'The neighbour has a borer we might borrow for the afternoon.';

test('a long paragraph gives the sentence that holds the tag', () => {
  assert.deepEqual(tasks(page(`<p>${LONG.replace('We should', '#todo We should')}</p>`)), ['We should set two new posts before spring comes round again.']);
  // a tag alone behind a full stop belongs to the sentence before it
  assert.deepEqual(tasks(page(`<p>${LONG} #todo</p>`)), ['The neighbour has a borer we might borrow for the afternoon.']);
  assert.deepEqual(tasks(page('<p>Posts are soft. Set new ones #todo</p>')), ['Posts are soft. Set new ones']);
});

const LIST = [
  '<ul>',
  '<li><input type="checkbox"> Paint shop',
  '<ul>',
  '<li><input type="checkbox" checked> primer</li>',
  '<li><input type="checkbox"> enamel</li>',
  '</ul></li>',
  '<li><input type="checkbox" checked> Timber yard',
  '<ul>',
  '<li><input type="checkbox"> stakes</li>',
  '</ul></li>',
  '<li>twine <code>jute5</code></li>',
  '</ul>',
];
const ITEMS = [['Paint shop', ['enamel']], 'twine jute5'];

test('a heading or paragraph that ends with the tag, or holds it alone, gives the unticked items of its list', () => {
  for (const head of ['<h2>Errands #todo</h2>', '<p>Errands #todo:</p>', '<p>#todo</p>', '<h3><em>Errands</em> #todo</h3>\n<!-- soon -->']) {
    assert.deepEqual(tasks(page(head, ...LIST)), ITEMS, head);
    assert.equal(found(page(head, ...LIST)).groups.length, 1, head);
  }
});

test('a tag that does not head a list stands for its own line, and one alone with no list for nothing', () => {
  assert.deepEqual(tasks(page('<p>Errands #todo</p>', '<p>and more</p>', ...LIST)), ['Errands']);
  assert.deepEqual(tasks(page('<ul>', '<li>Errands #todo</li>', '</ul>', ...LIST)), ['Errands']);
  // an item with words of its own is a task, whatever hangs under it
  assert.deepEqual(tasks(page('<ul>', '<li>Rake #todo', '<ul>', '<li>sweep</li>', '</ul></li>', '</ul>')), ['Rake']);
  assert.deepEqual(found(page('<p>#todo</p>', '<p>Gate</p>')), { groups: [], bare: 1 });
});

test('a tag alone in a list item heads the list under it', () => {
  assert.deepEqual(tasks(page('<ul>', '<li>#todo', '<ul>', '<li>sweep</li>', '</ul></li>', '</ul>')), ['sweep']);
});

test('a tag in an item of a headed list is taken out with the head, and its words lose it', () => {
  const html = page('<h2>Errands #todo</h2>', '<ul>', '<li>sweep #todo</li>', '<li><input type="checkbox" checked> rake #todo</li>', '</ul>');
  const got = found(html).groups;
  assert.deepEqual(got.map((g) => [words(g.tasks), g.tags.length]), [[['sweep'], 2]]);
});

test('a tag in a ticked item, or under one, is not swept', () => {
  const html = page('<ul>', '<li><input type="checkbox" checked> rake #todo', '<ul>', '<li>bag the leaves #todo</li>', '</ul></li>', '<li>hoe #todo</li>', '</ul>');
  assert.deepEqual(tasks(html), ['hoe']);
});

test('a chapter or a book note, which is no whole page, is read the same way', () => {
  assert.deepEqual(tasks('<p>Rain.</p>\n<p>#todo name the ferry</p>\n'), ['name the ferry']);
});

test('a heading or paragraph that starts with the tag heads its list too', () => {
  for (const head of ['<p>#todo errands</p>', '<h2>#todo errands</h2>', '<p>#todo brain dump:</p>']) assert.deepEqual(tasks(page(head, ...LIST)), ITEMS, head);
  assert.deepEqual(tasks(page('<ul>', '<li>#todo rake', '<ul>', '<li>sweep</li>', '</ul></li>', '</ul>')), ['rake']);
});
