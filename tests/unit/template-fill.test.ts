// What a template's file becomes for one note: the words filled in, what is taken from it, and its
// links led from the note's folder. Every expected value here is written out by hand.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fill, templateFor } from '../../src/hoard/wiki/template-fill.ts';

/** Monday 28 December 2026, 14:05:09, in local time. */
const NOW = new Date(2026, 11, 28, 14, 5, 9);
/** Wednesday 3 March 2027, 00:07:04, so every short form differs from its long one. */
const EARLY = new Date(2027, 2, 3, 0, 7, 4);
const said = (text: string, now = NOW) => fill(text, now, 'Ferry days');

describe('fill', () => {
  it('fills the date, the time and the title', () => {
    assert.equal(said('<p>{{date}} at {{time}}: {{title}}</p>'), '<p>2026-12-28 at 14:05: Ferry days</p>');
    assert.equal(said('<p>{{date}} {{time}}</p>', EARLY), '<p>2027-03-03 00:07</p>');
  });

  it('reads every letter of a format, and keeps what stands in square brackets', () => {
    assert.equal(said('{{date:YYYY YY MMMM MMM MM M DD D Do dddd ddd}}', EARLY), '2027 27 March Mar 03 3 03 3 3rd Wednesday Wed');
    assert.equal(said('{{time:HH H hh h mm m ss A a}}', EARLY), '00 0 12 12 07 7 04 AM am');
    assert.equal(said('{{time:HH H hh h A a}}'), '14 14 02 2 PM pm');
    assert.equal(said('{{date:D [Do not MM] MMMM}}'), '28 Do not MM December');
    assert.equal(said('{{time:YYYY-MM-DD}} {{date:h.mm a}}'), '2026-12-28 2.05 pm');
  });

  it('names each day of a month in order', () => {
    const days = [1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 31].map((d) => said('{{date:Do}}', new Date(2027, 0, d, 9)));
    assert.deepEqual(days, ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '31st']);
  });

  it('leaves any other braces as written', () => {
    const others = '<p>{{ date }} {{Date}} {{weekday}} {{title:x}} {{date:}} {date} {{time</p>';
    assert.equal(said(others), others);
  });

  it('escapes what it fills in, in the text and in an attribute', () => {
    const filled = fill('<p data-about="{{title}}" data-b=\'{{title}}\'>{{title}}</p>', NOW, 'A<b> & "c" \'d\'');
    assert.equal(filled, '<p data-about="A&lt;b&gt; &amp; &quot;c&quot; &#39;d&#39;" data-b=\'A&lt;b&gt; &amp; &quot;c&quot; &#39;d&#39;\'>A&lt;b&gt; &amp; "c" \'d\'</p>');
  });

  it('reads an entity in a format as the sign it stands for', () => {
    assert.equal(said('<p>{{date:D&nbsp;MMM [&amp;] YYYY}}</p>'), '<p>28&nbsp;Dec &amp; 2026</p>');
  });

  it('leaves a comment, a style and a script alone, and fills preformatted text', () => {
    const kept = '<!-- {{date}} a="{{date}}" --><style>[data-on="{{date}}"]::after { content: "{{date}}" }</style><script>let at = "{{time}}";</script>';
    assert.equal(said(`${kept}<pre>{{date}}</pre>`), `${kept}<pre>2026-12-28</pre>`);
  });
});

const TEMPLATE = `<!doctype html>
<meta charset="utf-8">
<title>Packing list</title>
<meta name="created" content="2026-11-01">
<meta name="modified" content="2026-11-02">
<meta name="aliases" content="Bags">
<meta name="provenance.origin" content="old vault">
<meta name="provenance" content="x">
<meta name="tags" content="travel">
<meta name="tags" content="{{title}}">
<link rel="topic" href="../lore/Harbour.html">
<meta name="pipeline.state" content="{{date}}">
<body>
<h1>Packing list</h1>
<!-- socks first -->
<p>For <a href="../lore/Coast/Tide%20tables.html#spring">the tides</a>, {{date}}.</p>
<ul>
<li><input type="checkbox"> <img src="../lore/sock.png" alt=""> {{title}}</li>
</ul>
</body>
`;

describe('templateFor', () => {
  const taken = () => templateFor(TEMPLATE, { from: 'templates/Packing list.html', to: 'projects/Trips/Ferry days.html', title: 'Ferry days', now: NOW });

  it('takes the body less the heading that says the template\'s own name, byte for byte but for the words and links', () => {
    assert.equal(taken().body, `<!-- socks first -->
<p>For <a href="../../lore/Coast/Tide%20tables.html#spring">the tides</a>, 2026-12-28.</p>
<ul>
<li><input type="checkbox"> <img src="../../lore/sock.png" alt=""> Ferry days</li>
</ul>`);
  });

  it('takes the properties but for those that are the file\'s own', () => {
    assert.deepEqual(taken().props, [
      { name: 'tags', sub: '', tag: '<meta name="tags" content="travel">' },
      { name: 'tags', sub: '', tag: '<meta name="tags" content="Ferry days">' },
      { name: 'topics', sub: '', tag: '<link rel="topic" href="../../lore/Harbour.html">' },
      { name: 'pipeline', sub: 'state', tag: '<meta name="pipeline.state" content="2026-12-28">' },
    ]);
  });

  const bodyOf = (body: string) => templateFor(`<!doctype html>\n<body>\n${body}\n</body>\n`, { from: 'templates/Packing list.html', to: 'inbox/a.html', title: 'a', now: NOW }).body;

  it('keeps a heading that says something else, or that does not come first', () => {
    assert.equal(bodyOf('<h1>Packing lists</h1>\n<p>x</p>'), '<h1>Packing lists</h1>\n<p>x</p>');
    assert.equal(bodyOf('<p>x</p>\n<h1>Packing list</h1>'), '<p>x</p>\n<h1>Packing list</h1>');
    assert.equal(bodyOf('<h2>Packing list</h2>'), '<h2>Packing list</h2>');
    assert.equal(bodyOf('<h1>{{title}}</h1>'), '<h1>a</h1>');
  });

  it('reads the heading as its words', () => {
    assert.equal(bodyOf('<h1 id="n">Packing\n <em>list</em></h1>\n\n<p>x</p>'), '<p>x</p>');
    assert.equal(bodyOf('<!-- c -->\n<h1>Packing list</h1>\n<p>x</p>'), '<!-- c -->\n<p>x</p>');
    assert.equal(bodyOf('<h1>Packing list</h1>'), '');
  });

  it('keeps the line ends of a template from Windows', () => {
    const crlf = '<!doctype html>\r\n<body>\r\n<h1>Packing list</h1>\r\n<p>x</p>\r\n<p>y</p>\r\n</body>\r\n';
    assert.equal(templateFor(crlf, { from: 'templates/Packing list.html', to: 'inbox/a.html', title: 'a', now: NOW }).body, '<p>x</p>\r\n<p>y</p>');
  });
});
