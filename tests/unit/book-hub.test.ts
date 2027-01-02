// Rule: the row above the pages says what is true of the open book's hub, never more than is known.
// Rule: a page's book is given a project page only when the page's `project` property names one
// page that is there, and only one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guessOf, hubName, hubOf, hubRow } from '../../src/hoard/book/hub.ts';

const page = (...projects: string[]) => `<!doctype html>\n<title>Tin Harbour</title>\n${projects.map((p) => `<meta name="project" content="${p}">`).join('\n')}\n<body><p>a</p></body>\n`;
const PAGES = ['projects/tin-harbour.html', 'projects/salt-road-(project).html', 'projects/moths.html', 'projects/moths-(project).html', 'lore/rope.html', 'projects/old/wax.html'].map((id) => ({ id }));

test('one project page by the name, with or without its suffix, is the hub', () => {
  assert.equal(hubOf(page('tin-harbour'), PAGES), 'projects/tin-harbour.html');
  assert.equal(hubOf(page('salt-road'), PAGES), 'projects/salt-road-(project).html');
  assert.equal(hubOf(page('Tin-Harbour '), PAGES), 'projects/tin-harbour.html', 'as a link finds it');
});

test('a list of projects gives a hub when only one of them has a page', () => {
  assert.equal(hubOf(page('no-such-project', 'tin-harbour'), PAGES), 'projects/tin-harbour.html');
  assert.equal(hubOf(page('tin-harbour', 'tin-harbour'), PAGES), 'projects/tin-harbour.html', 'named twice is still one page');
});

test('no project, none that is there, or more than one page gives none', () => {
  for (const projects of [[], ['no-such-project'], ['moths'], ['tin-harbour', 'salt-road'], [''], ['rope'], ['wax'], ['../lore/rope']]) {
    assert.equal(hubOf(page(...projects), PAGES), undefined, projects.join(', '));
  }
  assert.equal(hubOf(page('tin-harbour'), []), undefined);
});

test('a project property that is not a name gives none', () => {
  assert.equal(hubOf('<!doctype html>\n<meta name="project.tin" content="tin-harbour">\n<p>a</p>\n', PAGES), undefined);
});

const HERE = new Set(PAGES.map(({ id }) => id));

test('the row says whether the hub is there, gone, only begun or not chosen', () => {
  const row = (hub: string | undefined, pages: ReadonlySet<string> | null, begun: string | null = null) => {
    const { state, id, name } = hubRow({ hub, pages, begun });
    return [state, id, name];
  };
  assert.deepEqual(row('projects/moths.html', HERE), ['here', 'projects/moths.html', 'moths']);
  assert.deepEqual(row('projects/old/wax.html', HERE), ['here', 'projects/old/wax.html', 'wax'], 'in a folder of its own');
  assert.deepEqual(row('projects/no-such.html', HERE), ['gone', 'projects/no-such.html', 'no-such']);
  assert.deepEqual(row('projects/no-such.html', null), ['here', 'projects/no-such.html', 'no-such'], 'nothing is called gone before the list has been read');
  assert.deepEqual(row(undefined, HERE), ['none', null, 'Choose this book’s hub']);
  assert.deepEqual(row(undefined, HERE, 'projects/new.html'), ['begun', 'projects/new.html', 'new']);
  assert.deepEqual(row('projects/moths.html', HERE, 'projects/new.html'), ['begun', 'projects/new.html', 'new'], 'in place of the one it has until it is made');
});

test('a new hub has the book\'s name, or that and what it is where another note has the name', () => {
  assert.equal(hubName('Tin Harbour', PAGES), 'Tin Harbour');
  assert.equal(hubName(' Salt  Road ', PAGES), 'Salt  Road');
  assert.equal(hubName('Rope', PAGES), 'Rope-(project)', 'a note elsewhere has the name, so a link would reach that one');
  assert.equal(hubName('moths', PAGES), 'moths-(project) 2');
  assert.equal(hubName(' ', PAGES), '', 'and a book with no title leaves the name to the note\'s heading');
  assert.equal(hubName('Moths: a play', [...PAGES, { id: 'lore/Moths a play.html' }]), 'Moths: a play-(project)', 'by the name its file can have');
  assert.equal(hubOf(page('rope'), [...PAGES, { id: `projects/${hubName('rope', PAGES)}.html` }]), 'projects/rope-(project).html', 'and is found by the project\'s name');
});

test('the hub guessed for a book is the one its page names, or else the one with the book\'s name', () => {
  assert.deepEqual(guessOf({ html: page('salt-road'), title: 'Tin-Harbour' }, PAGES), { id: 'projects/salt-road-(project).html', by: 'page' });
  assert.deepEqual(guessOf({ html: page('no-such-project'), title: 'Tin-Harbour' }, PAGES), { id: 'projects/tin-harbour.html', by: 'title' });
  assert.deepEqual(guessOf({ html: null, title: ' salt-road ' }, PAGES), { id: 'projects/salt-road-(project).html', by: 'title' });
  for (const title of ['', 'moths', 'rope', 'No such book']) assert.equal(guessOf({ html: null, title }, PAGES), null, title);
});
