// Where a template goes in a note, byte for byte, and that one undo takes all of it out again.
// Every expected note is written out by hand; "|" is the caret.
import { it, describe, expect } from './kit.ts';
import { undo } from '@codemirror/commands';
import { EditorSelection } from '@codemirror/state';
import { reveal } from '../../../src/note-editor/state.ts';
import { noteSigns, titled } from '../../../src/hoard/marks/note-signs.ts';
import { editorAtCaret } from '../../../src/note-editor/cell-state.ts';
import type { HtmlEditor } from '../../../src/note-editor/index.ts';
import { statusCells, type StatusCells } from '../../../src/note-editor/status-cell.ts';
import type { Template } from '../../../src/note-editor/insert-template.ts';
import { marked, withCursor } from './marked.ts';
import { mount, paste, type } from './mount.ts';

const note = (body: string, head = '<meta charset="utf-8">\n<title>Trip</title>') => `<!doctype html>\n${head}\n<body>\n${body}\n</body>\n`;
const template = (body: string, ...props: string[]): Template => ({
  body,
  props: props.map((tag) => ({ name: /name="([^".]+)/.exec(tag)?.[1] ?? 'topics', sub: /name="[^".]+\.([^"]+)"/.exec(tag)?.[1] ?? '', tag })),
});

const PACK = template('<h2>Bags</h2>\n<ul>\n<li><input type="checkbox"> Socks</li>\n<li><input type="checkbox"> Map</li>\n</ul>');
const FLOW = template('<p>one</p>\n<!-- between -->\n<p>two</p>\n<p>three</p>');
const WORDS = template('<p>RED <em>kite</em></p>');
const TABLE = template('<blockquote data-callout="tip">\n<p>Tip</p>\n</blockquote>\n<table>\n<tr><td>a</td></tr>\n</table>\n<pre>  kept  </pre>');
const PROPS = template('', '<meta name="tags" content="travel">');

/** The note with the template put in at the "|" or over what lies between two, and the editor. */
function into(body: string, given: Template, head?: string) {
  const { source, from, to } = marked(note(body, head));
  const editor = mount(source);
  editor.view.dispatch({ selection: EditorSelection.single(from, to) });
  const refused = editor.insertTemplate(given);
  return { editor, refused, source, now: () => withCursor(editor.getDoc(), editor.view.state.selection.main.head) };
}

const gives = (body: string, given: Template, want: string) => {
  const { refused, now } = into(body, given);
  expect(refused).toBe(null);
  expect(now()).toBe(note(want));
};

const BAGS = '<h2>Bags</h2>\n<ul>\n<li><input type="checkbox"> Socks</li>\n<li><input type="checkbox"> Map</li>\n</ul>';
const BAGS_END = '<h2>Bags</h2>\n<ul>\n<li><input type="checkbox"> Socks</li>\n<li><input type="checkbox"> Map|</li>\n</ul>';

describe('a template in a paragraph or a heading at the top of the body', () => {
  it('takes the place of an empty one', () => {
    gives('<h1>Trip</h1>\n<p>|</p>', PACK, `<h1>Trip</h1>\n${BAGS_END}`);
    gives('<h2>|</h2>\n<p>z</p>', PACK, `${BAGS_END}\n<p>z</p>`);
  });

  it('splits it where the caret is in its middle', () => {
    gives('<p>Before |after</p>', PACK, `<p>Before </p>\n${BAGS}\n<p>|after</p>`);
    gives('<h2 id="d">Day |one</h2>', PACK, `<h2 id="d">Day one</h2>\n${BAGS_END}`);
    gives('<p><strong>bo|ld</strong></p>', PACK, `<p><strong>bo</strong></p>\n${BAGS}\n<p><strong>|ld</strong></p>`);
  });

  it('goes before or after it at its ends', () => {
    gives('<p>|after</p>', PACK, `${BAGS_END}\n<p>after</p>`);
    gives('<p>before|</p>', PACK, `<p>before</p>\n${BAGS_END}`);
  });

  it('flows its plain first and last paragraphs into the words either side, as paste does', () => {
    gives('<p>AA |BB</p>', FLOW, '<p>AA one</p>\n<!-- between -->\n<p>two</p>\n<p>three|BB</p>');
    gives('<p>AA|</p>', FLOW, '<p>AAone</p>\n<!-- between -->\n<p>two</p>\n<p>three|</p>');
    gives('<p>|BB</p>', FLOW, '<p>one</p>\n<!-- between -->\n<p>two</p>\n<p>three|BB</p>');
  });

  it('keeps a paragraph that has an attribute, or a comment before it, as a paragraph', () => {
    gives('<p>AA |BB</p>', template('<p class="c">one</p>\n<p>two</p>'), '<p>AA </p>\n<p class="c">one</p>\n<p>two|BB</p>');
    gives('<p>AA |BB</p>', template('<!-- c -->\n<p>one</p>\n<p id="x">two</p>'), '<p>AA </p>\n<!-- c -->\n<p>one</p>\n<p id="x">two</p>\n<p>|BB</p>');
  });

  it('flows one end only, where only that end is a plain paragraph', () => {
    const tail = template('<h2>x</h2>\n<p>tail</p>');
    gives('<p>|BB</p>', tail, '<h2>x</h2>\n<p>tail|BB</p>');
    gives('<p>AA |BB</p>', tail, '<p>AA </p>\n<h2>x</h2>\n<p>tail|BB</p>');
    gives('<p>AA |BB</p>', template('<h2>x</h2>\n<p>tail</p>\n<!-- c -->'), '<p>AA </p>\n<h2>x</h2>\n<p>tail</p>\n<!-- c -->\n<p>|BB</p>');
  });

  it('replaces a selection as paste does', () => {
    gives('<p>keep |gone| on</p>', PACK, `<p>keep </p>\n${BAGS}\n<p>| on</p>`);
    gives('<p>one |two</p>\n<p>three| four</p>', PACK, `<p>one </p>\n${BAGS}\n<p>| four</p>`);
    gives('<p>|all of it|</p>', PACK, BAGS_END);
  });
});

describe('a template further in', () => {
  it('goes after the whole list, quote or preformatted text', () => {
    gives('<ul>\n<li>ap|ple</li>\n<li>fig</li>\n</ul>\n<p>z</p>', PACK, `<ul>\n<li>apple</li>\n<li>fig</li>\n</ul>\n${BAGS_END}\n<p>z</p>`);
    gives('<blockquote>\n<p>qu|ote</p>\n</blockquote>', PACK, `<blockquote>\n<p>quote</p>\n</blockquote>\n${BAGS_END}`);
    gives('<pre>co|de</pre>\n<p>z</p>', PACK, `<pre>code</pre>\n${BAGS_END}\n<p>z</p>`);
  });

  it('goes after the whole table from a cell', () => {
    gives('<p>y</p>\n<table>\n<tr><td>a|b</td><td>c</td></tr>\n</table>\n<p>z</p>', PACK, `<p>y</p>\n<table>\n<tr><td>ab</td><td>c</td></tr>\n</table>\n${BAGS_END}\n<p>z</p>`);
  });

  it('goes after a block whose source is showing', () => {
    const { source, from } = marked(note('<p>se|en</p>'));
    const editor = mount(source);
    const at = source.indexOf('<p>');
    editor.view.dispatch({ effects: reveal.of({ from: at, to: at + '<p>seen</p>'.length }), selection: { anchor: from } });
    expect(editor.insertTemplate(PACK)).toBe(null);
    expect(withCursor(editor.getDoc(), editor.view.state.selection.main.head)).toBe(note(`<p>seen</p>\n${BAGS_END}`));
  });

  it('goes where the caret is in loose words in the body', () => {
    gives('lo|ose', PACK, `lo${BAGS_END}ose`);
    gives('<em>lo|ose</em>', PACK, `<em>lo</em>${BAGS_END}<em>ose</em>`);
  });

  it('goes in an empty body', () => {
    gives('|', PACK, `${BAGS_END}\n`);
    const editor = mount('<!doctype html>\n<body></body>\n');
    expect(editor.insertTemplate(PACK)).toBe(null);
    expect(editor.getDoc()).toBe(`<!doctype html>\n<body>\n${BAGS}</body>\n`);
  });
});

describe('a template that is one plain paragraph', () => {
  it('goes in at the caret as words', () => {
    gives('<p>a |b</p>', WORDS, '<p>a RED <em>kite</em>|b</p>');
    gives('<ul>\n<li>ap|ple</li>\n</ul>', WORDS, '<ul>\n<li>apRED <em>kite</em>|ple</li>\n</ul>');
    gives('<pre>co|de</pre>', WORDS, '<pre>coRED kite|de</pre>');
    gives('<p>a |gone| b</p>', WORDS, '<p>a RED <em>kite</em>| b</p>');
  });

  it('goes in a table cell, on one line', () => {
    gives('<table>\n<tr><td>a|b</td></tr>\n</table>', template('<p>one\ntwo</p>'), '<table>\n<tr><td>aone two|b</td></tr>\n</table>');
  });

  it('goes in no cell that holds paragraphs', () => {
    const { refused, editor, source } = into('<table>\n<tr><td><p>a|</p><p>b</p></td></tr>\n</table>', WORDS);
    expect(refused).toBe('blocks');
    expect(editor.getDoc()).toBe(source);
  });
});

describe('the properties', () => {
  const tags = '<meta name="tags" content="travel">';
  const state = '<meta name="pipeline.state" content="draft">';
  const topic = '<link rel="topic" href="../lore/Harbour.html">';

  it('adds those the note lacks after its last one, each on a line, and leaves the rest', () => {
    const head = '<title>Trip</title>\n<meta name="tags" content="">\n<meta name="pipeline.venue" content="x">';
    const { editor } = into('<p>|</p>', template('<h2>x</h2>', tags, '<meta name="tags" content="more">', state, topic), head);
    expect(editor.getDoc()).toBe(note('<h2>x</h2>', `${head}\n${state}\n${topic}`));
  });

  it('holds a whole property against any part of it', () => {
    const head = '<title>Trip</title>\n<meta name="pipeline" content="old">';
    expect(into('<p>|</p>', template('<h2>x</h2>', state), head).editor.getDoc()).toBe(note('<h2>x</h2>', head));
    const part = '<title>Trip</title>\n<meta name="pipeline.state" content="old">';
    expect(into('<p>|</p>', template('<h2>x</h2>', state), part).editor.getDoc()).toBe(note('<h2>x</h2>', part));
  });

  it('adds them after the title of a note with none, with the caret still after what went in', () => {
    const { editor } = into('<p>|</p>', template('<h2>x</h2>', tags, topic));
    expect(withCursor(editor.getDoc(), editor.view.state.selection.main.head))
      .toBe(note('<h2>x|</h2>', `<meta charset="utf-8">\n<title>Trip</title>\n${tags}\n${topic}`));
  });

  it('keeps the note\'s own line ends', () => {
    const source = note('<p></p>').replaceAll('\n', '\r\n');
    const editor = mount(source);
    editor.view.dispatch({ selection: { anchor: source.indexOf('</p>') } });
    expect(editor.insertTemplate(template('<h2>x</h2>', tags, topic))).toBe(null);
    expect(editor.getDoc()).toBe(note('<h2>x</h2>', `<meta charset="utf-8">\n<title>Trip</title>\n${tags}\n${topic}`).replaceAll('\n', '\r\n'));
  });

  it('goes in by itself from a template with no words, leaving the caret', () => {
    const { now, refused } = into('<p>ke|pt</p>', PROPS);
    expect(refused).toBe(null);
    expect(now()).toBe(note('<p>ke|pt</p>', '<meta charset="utf-8">\n<title>Trip</title>\n<meta name="tags" content="travel">'));
  });

  it('is nothing to do where the note has all a template holds', () => {
    const { refused, editor, source } = into('<p>ke|pt</p>', PROPS, '<title>Trip</title>\n<meta name="tags" content="a">');
    expect(refused).toBe('nothing');
    expect(editor.getDoc()).toBe(source);
  });
});

describe('one undo', () => {
  const places = [
    '<p>|</p>', '<p>ab |cd</p>', '<p>|cd</p>', '<p>ab|</p>', '<h2>a|b</h2>', '<ul>\n<li>a|b</li>\n</ul>', '<blockquote>\n<p>a|b</p>\n</blockquote>',
    '<pre>a|b</pre>', '<table>\n<tr><td>a|b</td></tr>\n</table>', 'lo|ose', '|', '<p>a |bc| d</p>', '<p>a |b</p>\n<ul>\n<li>c| d</li>\n</ul>',
  ];
  const templates = [PACK, FLOW, WORDS, TABLE, PROPS, template('<h2>x</h2>', '<meta name="tags" content="t">')];

  it('leaves the note byte for byte as it was, over every place and template', () => {
    for (const body of places) {
      for (const given of templates) {
        const head = '<title>Trip</title>\n<meta name="created" content="2026-11-01">';
        const { editor, refused, source } = into(body, given, head);
        const about = `${body} ${given.body.slice(0, 20)}`;
        expect(refused, about).toBe(null);
        expect(editor.getDoc() === source, about).toBe(false);
        undo(editor.view);
        expect(editor.getDoc(), about).toBe(source);
        editor.destroy();
      }
    }
  });

  it('keeps what is typed just after apart from the template', () => {
    const { editor } = into('<p>ab|</p>', PACK);
    type(editor, 'c');
    undo(editor.view);
    expect(editor.getDoc()).toBe(note(`<p>ab</p>\n${BAGS}`));
  });

  it('keeps what was typed just before', () => {
    const { source, from } = marked(note('<p>ab|</p>'));
    const editor = mount(source);
    editor.view.dispatch({ selection: { anchor: from } });
    type(editor, 'c');
    editor.insertTemplate(PACK);
    undo(editor.view);
    expect(editor.getDoc()).toBe(note('<p>abc</p>'));
  });
});

describe('a note whose title stands above it, as the app shows one', () => {
  it('takes the properties in its head all the same, for a template put in is no typing', () => {
    const source = note('<h1>Trip</h1>\n<p></p>');
    const refused: string[] = [];
    const editor = mount(source, { extensions: [noteSigns('Trip', (why) => { refused.push(why); })] });
    editor.view.dispatch({ effects: titled.of('Trip') });
    editor.view.dispatch({ selection: { anchor: source.indexOf('<p></p>') + 3 } });
    expect(editor.insertTemplate(template('<h2>x</h2>', '<meta name="tags" content="travel">'))).toBe(null);
    expect(editor.getDoc()).toBe(note('<h1>Trip</h1>\n<h2>x</h2>', '<meta charset="utf-8">\n<title>Trip</title>\n<meta name="tags" content="travel">'));
    expect(refused).toEqual([]);
  });
});

describe('a note that takes none', () => {
  it('says why, and stays as it was', () => {
    const shut = {
      html: (editor: HtmlEditor) => { editor.setMode('source'); },
      reading: (editor: HtmlEditor) => { editor.setReadOnly(true); },
      composing: (editor: HtmlEditor) => { Object.defineProperty(editor.view, 'compositionStarted', { value: true }); },
    };
    for (const [why, shuts] of Object.entries(shut)) {
      const source = note('<p></p>');
      const editor = mount(source);
      shuts(editor);
      expect(editor.insertTemplate(PACK)).toBe(why);
      expect(editor.getDoc()).toBe(source);
    }
  });

  it('is one with a word being composed in a cell of a table, whose editor is another', () => {
    const { source, from } = marked(note('<table>\n<tr><td>a|b</td></tr>\n</table>'));
    const editor = mount(source);
    editor.view.dispatch({ selection: { anchor: from } });
    const cell = editorAtCaret(editor.view);
    expect(cell === editor.view).toBe(false);
    Object.defineProperty(cell, 'compositionStarted', { value: true });
    expect(editor.insertTemplate(WORDS)).toBe('composing');
    expect(editor.getDoc()).toBe(source);
  });

  it('is a cell the librarian fills in, by what it holds, and the cell beside it takes one', () => {
    const table = '<!-- hoard-table\nwhere:\n  project: self\ncolumns: [page, state]\n-->\n<table>\n<tr><th>Page</th><th>State</th></tr>\n<tr><td><a href="Fen.html">Fen</a></td><td>draft</td></tr>\n</table>\n<!-- /hoard-table 0123abcd -->';
    const why = (words: string) => into(table.replace(words, `${words}|`), WORDS).refused;
    expect([why('State'), why('Fen</a>'), why('draft')]).toEqual(['heading', 'name', null]);
  });
});

describe('a table the librarian fills', () => {
  const [open, close] = ['<!-- hoard-table\ncolumns: [page, state]\n-->', '<!-- /hoard-table 0123abcd -->'];
  const rows = '<table>\n<tr><th>Page</th><th>State</th></tr>\n<tr><td><a href="Fen.html">Fen</a></td><td>draft</td></tr>\n</table>';
  const region = `${open}\n${rows}\n${close}`;
  /** The region with the caret after some words of it. */
  const at = (words: string, whole = region) => whole.replace(words, `${words}|`);

  it('stays whole: blocks go after its closing marker, from any place between the two', () => {
    const want = `<p>y</p>\n${region}\n${BAGS_END}\n<p>z</p>`;
    for (const words of ['Fen</a>', 'draft', 'State', '-->', '</table>', '</table>\n']) gives(`<p>y</p>\n${at(words)}\n<p>z</p>`, PACK, want);
  });

  it('so do words, but in a cell that takes them', () => {
    gives(at('</table>\n'), WORDS, `${region}\n<p>RED <em>kite|</em></p>`);
    gives(at('draft'), WORDS, region.replace('draft', 'draftRED <em>kite</em>|'));
  });

  it('so do blocks picked at a draft status that is chosen and not typed, and words picked there go nowhere', () => {
    const table = region.replace('state]', 'draft_status]');
    const page: StatusCells = { look: () => ({ id: 'Fen', label: 'Fen', odd: '', fixed: '' }), press: () => {}, foot: () => '' };
    const put = (given: Template) => {
      const { source, from } = marked(note(`${table.replace('draft</td>', 'draft|</td>')}\n<p>z</p>`));
      const editor = mount(source, { extensions: [statusCells.of(page)] });
      editor.view.dispatch({ selection: { anchor: from } });
      return [editor.insertTemplate(given), editor.getDoc()];
    };
    expect(put(WORDS)).toEqual(['choice', note(`${table}\n<p>z</p>`)]);
    expect(put(PACK)).toEqual([null, note(`${table}\n${BAGS}\n<p>z</p>`)]);
  });

  it('one with no table yet has nothing put in it, for the librarian to fill it in', () => {
    const [head, tail] = ['<!-- hoard-table\nwhere: {project: self}\ncolumns: [page, draft_status]\n-->', '<!-- /hoard-table -->'];
    for (const given of [PACK, WORDS]) {
      const end = given === PACK ? BAGS_END : '<p>RED <em>kite|</em></p>';
      gives(`<p>y</p>\n${head}\n|\n${tail}\n<p>z</p>`, given, `<p>y</p>\n${head}\n\n${tail}\n${end}\n<p>z</p>`);
    }
  });

  it('is left behind by a place before or after it', () => {
    gives(`<p>y|</p>\n${region}`, PACK, `<p>y</p>\n${BAGS_END}\n${region}`);
    gives(`${region}\n<p>z|</p>`, PACK, `${region}\n<p>z</p>\n${BAGS_END}`);
  });

  it('and a paragraph put between its markers by hand parts no template from what is after them', () => {
    const typed = region.replace('</table>', '</table>\n<p>aside</p>');
    gives(at('aside', typed), PACK, `${typed}\n${BAGS_END}`);
    gives(at('aside', typed), WORDS, `${typed}\n<p>RED <em>kite|</em></p>`);
  });

  it('is as it was where words are chosen in a cell, there or in a table of the note\'s own', () => {
    gives(region.replace('draft', '|draft|'), PACK, `${region}\n${BAGS_END}`);
    gives('<table>\n<tr><td>a|b|c</td></tr>\n</table>', PACK, `<table>\n<tr><td>abc</td></tr>\n</table>\n${BAGS_END}`);
  });
});

describe('a template at a heading', () => {
  it('goes after one with words, whole, wherever in it the caret is', () => {
    for (const heading of ['<h1>|Trip</h1>', '<h1>Tr|ip</h1>', '<h1>Trip|</h1>']) {
      const [title, rest] = ['<h1>Trip</h1>', '<p>z</p>'];
      gives(`${heading}\n${rest}`, FLOW, `${title}\n<p>one</p>\n<!-- between -->\n<p>two</p>\n<p>three|</p>\n${rest}`);
      gives(`${heading}\n${rest}`, WORDS, `${title}\n<p>RED <em>kite|</em></p>\n${rest}`);
    }
    gives('<h3 id="d">Day |one</h3>', PACK, `<h3 id="d">Day one</h3>\n${BAGS_END}`);
  });

  it('takes the place of the words chosen in it, and then goes after it', () => {
    gives('<h2>Day |one| on</h2>', FLOW, '<h2>Day  on</h2>\n<p>one</p>\n<!-- between -->\n<p>two</p>\n<p>three|</p>');
  });

  it('makes no paragraph a heading in an empty one, and leaves the empty title for the writer', () => {
    gives('<h1>|</h1>\n<p></p>', WORDS, '<h1></h1>\n<p>RED <em>kite|</em></p>\n<p></p>');
    gives('<h1>|</h1>\n<p></p>', FLOW, '<p>one</p>\n<!-- between -->\n<p>two</p>\n<p>three|</p>\n<p></p>');
    gives('<h2>|</h2>', WORDS, '<p>RED <em>kite|</em></p>');
  });

  it('goes after the whole quote a heading is in', () => {
    gives('<blockquote>\n<h2>a|b</h2>\n</blockquote>', WORDS, '<blockquote>\n<h2>ab</h2>\n</blockquote>\n<p>RED <em>kite|</em></p>');
  });

  it('is pasted there as ever', () => {
    const { source, from } = marked(note('<h2>Day |one</h2>'));
    const editor = mount(source);
    editor.view.dispatch({ selection: { anchor: from } });
    paste(editor, { html: '<p>a</p><p>b</p>', text: 'a\nb' });
    expect(editor.getDoc()).toBe(note('<h2>Day a</h2>\n<h2>bone</h2>'));
  });
});

describe('a template that leaves something open', () => {
  const kept = '<p>mine</p>\n<ul>\n<li>mine too</li>\n</ul>';
  /** The words of the note after the template, as a browser reads them. */
  const after = (doc: string) => new DOMParser().parseFromString(doc, 'text/html').body;

  it('is closed as it goes in, and takes in none of the note\'s words', () => {
    const ends: [string, string][] = [
      ['<h2>x</h2>\n<ul>\n<li>oar', '</li></ul>'], ['<h2>x</h2>\n<pre>oar', '</pre>'], ['<p><b>oar</p>', '</b>'],
      ['<table>\n<tr><td>oar</td></tr>', '</table>'], ['<table>\n<tr><td>oar', '</td></tr></table>'], ['<blockquote>\n<p>oar</p>', '</blockquote>'], ['<div><section><p>oar', '</p></section></div>'],
    ];
    for (const [body, end] of ends) {
      for (const place of ['<p>|</p>', '<p>a|</p>', '<ul>\n<li>a|</li>\n</ul>']) {
        const { refused, editor } = into(`${place}\n${kept}`, template(body));
        expect(refused, body).toBe(null);
        expect(editor.getDoc().replace(/\s+<\//g, '</'), body).toContain(`oar${body.split('oar')[1]}${end}`.replace(/\s+<\//g, '</'));
        const at = after(editor.getDoc());
        expect([...at.children].slice(-2).map((e) => e.outerHTML).join('\n'), body).toBe(kept);
        undo(editor.view);
        expect(editor.getDoc()).toBe(note(`${place.replace('|', '')}\n${kept}`));
      }
    }
  });

  it('goes in nowhere where no end tag closes it', () => {
    for (const body of ['<p>x</p>\n<!-- oar', '<p>x</p>\n<a href="oar', '<p>x</p>\noar <', '<p>x</p>\n<textarea>oar', '<p>x</p>\n<script>oar', '<template><p>oar</p>']) {
      const { refused, editor, source } = into(`<p>a|</p>\n${kept}`, template(body, '<meta name="tags" content="t">'));
      expect(refused, body).toBe('open');
      expect(editor.getDoc()).toBe(source);
    }
  });

  it('makes no tag of a sign at the end of its words and the word after it', () => {
    for (const words of ['<p>oar <</p>', '<p>one</p>\n<p>oar <</p>']) {
      const { editor } = into('<p>a |b c</p>', template(words));
      expect(after(editor.getDoc()).textContent!.replace(/\s+/g, ' ')).toContain('b c');
      expect(editor.getDoc()).not.toContain('<b ');
    }
  });

  it('is not one whose end tags are only left out where HTML lets them be', () => {
    gives('<p>|</p>', template('<ul>\n<li>one\n<li>two\n</ul>'), '<ul>\n<li>one\n<li>two|\n</ul>');
  });
});

describe('a note that leaves its last block open', () => {
  const shut = (body: string) => `<!doctype html>\n<title>Trip</title>\n<body>\n${body}\n</body>\n`;
  const put = (body: string, given: Template) => {
    const { source, from, to } = marked(shut(body));
    const editor = mount(source);
    editor.view.dispatch({ selection: EditorSelection.single(from, to) });
    expect(editor.insertTemplate(given), body).toBe(null);
    const now = withCursor(editor.getDoc(), editor.view.state.selection.main.head);
    undo(editor.view);
    expect(editor.getDoc(), body).toBe(source);
    return now;
  };

  it('has it closed first, so the template is after it and the caret after the template', () => {
    const cases: [string, string][] = [
      ['<ul>\n<li>a</li>\n<li>b|', '<ul>\n<li>a</li>\n<li>b</li></ul>'], ['<ul>\n<li>a|</li>\n<li>b', '<ul>\n<li>a</li>\n<li>b</li></ul>'],
      ['<blockquote>\n<p>a|', '<blockquote>\n<p>a</p></blockquote>'], ['<h2>a|', '<h2>a</h2>'], ['<p>a <b>b|', '<p>a <b>b</b></p>'],
      ['<table>\n<tr><td>a|', '<table>\n<tr><td>a</td></tr></table>'], ['<table>\n<tr><td>a</td></tr>\n|', '<table>\n<tr><td>a</td></tr></table>'],
    ];
    for (const [body, closed] of cases) expect(put(body, PACK), body).toBe(shut(`${closed}\n${BAGS_END}${body.endsWith('\n|') ? '\n' : ''}`));
  });

  it('is split in an open paragraph as in a closed one', () => {
    expect(put('<p>AA |BB', FLOW)).toBe(shut('<p>AA one</p>\n<!-- between -->\n<p>two</p>\n<p>three|BB</p>'));
    expect(put('<p>AA|', FLOW)).toBe(shut('<p>AAone</p>\n<!-- between -->\n<p>two</p>\n<p>three|</p>'));
    expect(put('<p>|', PACK)).toBe(shut(BAGS_END));
  });

  it('is left alone where no end tag closes it', () => {
    const { source, from } = marked(shut('<div>a|\n<!-- b'));
    const editor = mount(source);
    editor.view.dispatch({ selection: { anchor: from } });
    expect(editor.insertTemplate(PACK)).toBe('open-note');
    expect(editor.getDoc()).toBe(source);
  });
});

describe('a paragraph or heading that only looks empty', () => {
  it('keeps what it holds: the template goes after it', () => {
    for (const held of ['<p><!-- look here -->|</p>', '<p><a id="spot"></a>|</p>', '<p id="spot">|</p>', '<p class="aside">|</p>', '<h2 id="spot">|</h2>', '<h2>|<!-- look here --></h2>']) {
      gives(`${held}\n<p>z</p>`, PACK, `${held.replace('|', '')}\n${BAGS_END}\n<p>z</p>`);
    }
  });

  it('is empty with white space or a line break, and then goes', () => {
    for (const empty of ['<p>|</p>', '<p> |</p>', '<p>\n|\n</p>', '<p>|<br></p>', '<p><br/>|</p>', '<h2>|<br></h2>']) gives(`${empty}\n<p>z</p>`, PACK, `${BAGS_END}\n<p>z</p>`);
  });
});

describe('the line ends of a template', () => {
  it('are the note\'s, in its words and its properties, and undo gives back every byte', () => {
    const lf = note('<p>a|</p>\n<p>z</p>');
    const given = template('<h2>x</h2>\n<p>one\ntwo</p>\n<pre>a\nb</pre>', '<meta name="tags"\ncontent="t">');
    const want = note('<p>a</p>\n<h2>x</h2>\n<p>one\ntwo</p>\n<pre>a\nb|</pre>\n<p>z</p>', '<meta charset="utf-8">\n<title>Trip</title>\n<meta name="tags"\ncontent="t">');
    const crlf = (text: string) => text.replaceAll('\n', '\r\n');
    for (const [to, from] of [[lf, given], [crlf(lf), given], [lf, { body: crlf(given.body), props: given.props.map((p) => ({ ...p, tag: crlf(p.tag) })) }]] as const) {
      const { source, from: at } = marked(to);
      const editor = mount(source);
      editor.view.dispatch({ selection: { anchor: at } });
      expect(editor.insertTemplate(from)).toBe(null);
      expect(withCursor(editor.getDoc(), editor.view.state.selection.main.head)).toBe(to === lf ? want : crlf(want));
      undo(editor.view);
      expect(editor.getDoc()).toBe(source);
    }
  });
});
