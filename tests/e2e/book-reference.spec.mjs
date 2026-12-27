// A page made into a book, held against a real browser's reading of it, in NEO's own window.
import { test, expect } from '@playwright/test';
import { build } from 'esbuild';
import path from 'node:path';
import { launchProfile } from '../support/electron-profile.mjs';

let fixture;
test.beforeAll(async () => {
  const entry = path.resolve(import.meta.dirname, '../support/book-pages.ts');
  const { outputFiles } = await build({ entryPoints: [entry], bundle: true, write: false, format: 'iife', globalName: 'bookPages', platform: 'browser' });
  fixture = await launchProfile();
  // a function declaration, since evaluate's own scope would hide a `var`
  await fixture.page.evaluate(`${outputFiles[0].text}\nglobalThis.bookPages = bookPages;`);
});
test.afterAll(() => fixture?.close());

const misreadOf = (body) => fixture.page.evaluate((html) => globalThis.bookPages.misreadOf(html), body);
const REF = '<sup><a href="#n1">1</a></sup>';

test('a page a browser reads otherwise than we do is refused, and its well-formed twin is not', async () => {
  const cases = [
    ['<p>one</p><!--><p>two words</p><!-- x --><p>three</p>', '<p>one</p><!-- --><p>two words</p><!-- x --><p>three</p>'],
    ['<p>one</p><!-- x --!><p>two words</p>', '<p>one</p><!-- x --><p>two words</p>'],
    ['<p class="x"">Lost words</p><p>6" tall</p><p>end</p>', '<p class="x">Lost words</p><p>6" tall</p><p>end</p>'],
    ['<p>It&#146;s</p>', '<p>It&#8217;s &rsquo;</p>'],
    ['<p>caf&eacute x</p>', '<p>caf&#233; x</p>'],
    ['<h2>Caf&eacute;</h2><p>x</p>', '<h2>Café</h2><p>x</p>'],
    [`<p title="see id=n1">keep</p><p>a${REF}</p>`, `<p id="n1">1. keep</p><p>a${REF}</p>`],
    ['<p>one</p><title>lost words</title><p>two</p>', '<p>one</p><p>two</p>'],
    ['<p>one</br>two</p>', '<p>one<br>two</p>'],
    ['<p>a</p><!--><noscript><p>b</p></noscript><!-- x -->', '<p>a</p><noscript><p>b</p></noscript><!-- x -->'],
  ];
  for (const [bad, good] of cases) {
    expect(await misreadOf(bad), bad).not.toBeNull();
    expect(await misreadOf(good), good).toBeNull();
  }
  // where the two part
  expect(await misreadOf('<p>one</br>two three</p>')).toEqual({ at: 0, shown: 'one two three', read: 'onetwo three' });
});

test('a page of ordinary markup is never refused, whatever it holds that a book cannot', async () => {
  for (const body of [
    '<h1>Own</h1><p>before</p>\n<h2>One<br>two</h2><p>Dr.&nbsp;Vane &amp; co.</p><p>&nbsp;</p><hr><p>***</p>',
    '<p>see [[Name#part|the words]], [[Name]], ![[pic]] and <code>[[x|y]]</code></p><pre>\na\n  [[b|c]]\n</pre>',
    '<ul><li><input type="checkbox" checked> done<ul><li>deeper</li></ul></li></ul><p>a <input type="checkbox"> box</p>',
    `<p>a${REF} b</p><ol><li id="n1"><p>The note. <a href="#r">\u21a9\ufe0e</a></p><p>More.</p></li></ol>`,
    '<table><caption>c</caption><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>',
    '<p>a</p><script>var x = "<p>no</p>";</script><style>p { color: red }</style><template><p>t</p></template><noscript>n</noscript><p>z</p>',
    '<p>x <svg viewBox="0 0 1 1"><title>a drawing</title><text>t</text></svg> y</p><figure><img src="x"><figcaption>c</figcaption></figure>',
    '<p>{++new++} {--old--} {~~was~&gt;is~~}{&gt;&gt;why&lt;&lt;}</p><details><summary>s</summary>d</details><dl><dt>t</dt><dd>d</dd></dl>',
    '<blockquote data-callout="n"><p class="callout-title">T</p><p>one</p><hr><ul><li>two</li></ul></blockquote><p>say "hello" and it\'s 6" tall</p>',
  ]) expect(await misreadOf(body), body).toBeNull();
});

test('an item is numbered as the browser numbers it, whatever its list and its own tag say', async () => {
  const cdp = await fixture.page.context().newCDPSession(fixture.page);
  const seen = new Set();
  for (let seed = 1; seed <= 60; seed++) {
    const { html, ours } = await fixture.page.evaluate((n) => {
      const html = globalThis.bookPages.randomLists(n);
      return { html, ours: globalThis.bookPages.showLists(html) };
    }, seed);
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    // the tree comes a level at a time, and is wanted in reading order
    const byId = new Map(nodes.map((node) => [node.nodeId, node]));
    const inOrder = (node) => [node, ...(node.childIds ?? []).flatMap((id) => (byId.has(id) ? inOrder(byId.get(id)) : []))];
    const shown = inOrder(nodes[0]).filter((node) => node.role?.value === 'ListMarker').map((node) => node.name.value.trim()).filter((name) => name.endsWith('.'));
    expect(ours, html).toEqual(shown);
    for (const number of ours) seen.add(number);
  }
  // letters, numerals and figures below nought are among them
  for (const number of ['zz.', 'MCMXCIV.', 'mmmcmxcix.', '-2.', '4000.']) expect([...seen]).toContain(number);
  await cdp.detach();
});

test('every page is refused, or the book of all its rows holds each word a browser shows, once, in order and parted as there', async () => {
  const run = (from, count, hostile) => fixture.page.evaluate((args) => globalThis.bookPages.tryPages(...args), [from, count, hostile]);
  const plain = await run(1, 3000, false);
  const hostile = await run(1, 3000, true);
  expect([...plain.harms, ...hostile.harms].sort((a, b) => a.length - b.length)[0]).toBeUndefined();
  // the pages reach what they are meant to try, and ordinary markup is all but never refused
  expect(plain.whole).toBeGreaterThan(5000);
  expect(plain.footnotes).toBeGreaterThan(1000);
  expect(plain.refused).toBeLessThan(300);
  expect(hostile.refused).toBeGreaterThan(1000);
  expect(hostile.whole).toBeGreaterThan(500);
});
