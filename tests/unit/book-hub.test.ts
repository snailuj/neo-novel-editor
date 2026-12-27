// Rule: a page's book is given a project page only when the page's `project` property names one
// page that is there, and only one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hubOf } from '../../src/hoard/book/hub.ts';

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
