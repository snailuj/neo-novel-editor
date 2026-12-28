// Rule: with no book open, one side of the Notes screen shows the list or a section of the plugin's,
// never both; the section is the pane's own element, lent and given back where it was; the keyboard is
// never left on what went out of sight; and what opened the note shown says so while that note shows.
// The page is index.html's, and the screen the desktop's own (notes-screen.js), in jsdom, which lays
// nothing out: what is seen and pressed is tests/e2e/notes-sections.spec.mjs and tests/web.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { startSections, whereShown, type NotesScreen } from '../../src/hoard/notes-sections.ts';

const file = (name: string) => readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8');

/** The Notes screen with a list of two notes, and the pane's three sections, each with a button that opens a note. */
function screen() {
  const dom = new JSDOM(file('index.html').replace(/<script[^>]*><\/script>/g, ''), { runScripts: 'outside-only', url: 'https://neo.test/', pretendToBeVisual: true });
  const { window } = dom;
  const { document } = window;
  Object.assign(globalThis, { document, MutationObserver: window.MutationObserver });
  Object.assign(window, { matchMedia: () => ({ matches: false }) });
  window.eval(file('notes-screen.js'));
  const notes = (window as unknown as { NeoNotes: NotesScreen & { list: HTMLElement; page: HTMLElement; setFilled(on: boolean): void; start(books: number): void; showPage(): void; showList(): void; step(back: boolean): void; leave(): void } }).NeoNotes;
  notes.list.innerHTML = '<button tabindex="0">A</button><button tabindex="-1" aria-current="page">B</button>';
  notes.page.innerHTML = '<button id="in-note">word</button>';
  notes.setFilled(true);
  notes.start(0);
  const pane = document.getElementById('side-pane')!;
  for (const id of ['comments', 'search', 'ripple']) {
    pane.insertAdjacentHTML('beforeend', `<section class="plugin-side" data-pane="${id}"><h2 class="plugin-side-title">${id}</h2><button data-opens="${id}.html">open</button><button data-opens="">run</button></section>`);
  }
  let trail: string | null = null;
  let drawn = (_page: { id: string } | null) => {};
  const show = (id: string | null) => { trail = id; drawn(id === null ? null : { id }); };
  for (const button of pane.querySelectorAll<HTMLElement>('[data-opens]')) {
    button.addEventListener('click', () => { if (button.dataset['opens']) { trail = button.dataset['opens']; notes.showPage(); drawn({ id: trail }); } });
  }
  const read: string[] = [];
  const sections = startSections({
    notes,
    note: { asked: () => trail, onShown: (fn) => { drawn = fn; } },
    sections: ['search', 'ripple'].map((id) => ({ id, keeps: id === 'ripple', read: async () => { read.push(id); } })),
  });
  const press = (selector: string) => {
    const button = document.querySelector<HTMLElement>(selector)!;
    button.focus();
    button.click();
    return button;
  };
  return {
    document, notes, sections, read, show, press,
    tab: (id: string) => press(`#notes-tabs [data-section="${id}"]`),
    escape: () => { document.activeElement!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); },
    at: () => document.activeElement,
    order: () => [...pane.querySelectorAll<HTMLElement>('.plugin-side')].map((el) => el.dataset['pane']),
    showing: () => {
      const place = document.getElementById('notes-section')!;
      assert.equal(notes.list.hidden, !place.hidden, 'one of the two shows');
      const current = document.querySelectorAll<HTMLElement>('#notes-tabs [aria-current="page"]');
      assert.equal(current.length, 1);
      const id = place.querySelector<HTMLElement>('.plugin-side')?.dataset['pane'] ?? '';
      assert.equal(current[0]!.dataset['section'], id, 'the bar says which');
      assert.equal(place.hidden, id === '');
      return id;
    },
  };
}

test('the bar is out of sight until something fills it', () => {
  const page = new JSDOM(file('index.html')).window.document;
  assert.deepEqual(['notes-tabs', 'notes-section'].map((id) => page.getElementById(id)!.hidden), [true, true]);
  assert.equal(screen().document.getElementById('notes-tabs')!.hidden, false);
});

test('a section stands in the list\'s place, is read each time it is chosen, and goes back where it was', () => {
  const s = screen();
  s.tab('');
  assert.deepEqual([s.showing(), s.read], ['', []]);
  for (const id of ['search', 'search', 'ripple', 'search']) {
    s.tab(id);
    assert.equal(s.showing(), id);
    assert.deepEqual(s.order(), ['comments', 'search', 'ripple'].filter((other) => other !== id));
  }
  assert.deepEqual(s.read, ['search', 'search', 'ripple', 'search']);
  s.tab('');
  assert.deepEqual([s.showing(), s.order()], ['', ['comments', 'search', 'ripple']]);
});

test('a book, "Show in the list" and the phone\'s Back each bring the notes back, and Back has then nothing to close', () => {
  for (const leave of [(s: ReturnType<typeof screen>) => s.notes.leave(), (s: ReturnType<typeof screen>) => s.notes.showList(), (s: ReturnType<typeof screen>) => { assert.equal(s.sections.close(), true); }]) {
    const s = screen();
    assert.equal(s.sections.close(), false);
    s.tab('ripple');
    leave(s);
    assert.deepEqual([s.showing(), s.order()], ['', ['comments', 'search', 'ripple']]);
    assert.equal(s.sections.close(), false);
  }
});

test('a section is shown by its command only while the notes show, and a pane\'s show() leads to it', () => {
  const s = screen();
  const asked: string[] = [];
  const neo = whereShown({ addPane: ({ id }: { id: string }) => ({ element: id, show: () => { asked.push(id); return false; } }) } as unknown as NeoApiV4, (id) => s.sections.show(id));
  const [search, comments] = ['search', 'comments'].map((id) => neo.addPane({ id, title: id, side: true }));
  assert.deepEqual([search!.show(), s.showing(), asked], [true, 'search', []]);
  assert.deepEqual(s.read, [], 'whoever asked for it reads it');
  assert.deepEqual([comments!.show(), s.showing(), asked], [false, 'search', ['comments']], 'one with no button is the pane\'s alone');
  s.notes.leave();
  assert.deepEqual([search!.show(), s.showing(), asked], [false, '', ['comments', 'search']]);
});

test('what had the keyboard on the side that goes hands it to what comes, and one elsewhere keeps it', () => {
  const s = screen();
  const place = s.document.getElementById('notes-section')!;
  s.press('#notes-list [tabindex="0"]');
  s.sections.show('ripple');
  assert.equal(s.at(), place);
  s.press('#notes-section [data-opens=""]');
  s.sections.show('search');
  assert.equal(s.at(), place);
  s.sections.close();
  assert.equal(s.at(), s.document.querySelector('#notes-list [aria-current="page"]'));
  s.press('#in-note');
  s.sections.show('ripple');
  assert.equal(s.at()!.id, 'in-note');
});

test('what opened the note shown is marked while that note shows, and nothing else pressed there is', () => {
  const s = screen();
  const marked = () => [...s.document.querySelectorAll<HTMLElement>('.plugin-side [aria-current]')].map((el) => el.dataset['opens']);
  s.tab('search');
  s.press('#notes-section [data-opens=""]');
  s.show('other.html');
  assert.deepEqual(marked(), []);
  s.press('#notes-section [data-opens="search.html"]');
  assert.deepEqual(marked(), ['search.html']);
  s.show('other.html'); // a link in the note
  assert.deepEqual(marked(), []);
  s.show('search.html'); // Back
  assert.deepEqual(marked(), ['search.html']);
  s.tab('');
  assert.deepEqual(marked(), [], 'beside a book it opened nothing');
});

test('Esc in the note leads to what opened it, or to where the side was left; F6 goes between the two', () => {
  const s = screen();
  s.press('#in-note');
  s.escape();
  assert.equal(s.at(), s.document.querySelector('#notes-list [aria-current="page"]'));
  s.tab('search');
  const opened = s.press('#notes-section [data-opens="search.html"]');
  const run = s.press('#notes-section [data-opens=""]');
  s.press('#in-note');
  s.escape();
  assert.equal(s.at(), opened);
  run.focus();
  s.notes.step(false);
  assert.equal(s.at()!.id, 'in-note');
  s.notes.step(false);
  assert.equal(s.at(), run, 'F6 leads back where the writer was');
  s.show('other.html');
  s.press('#in-note');
  s.escape();
  assert.equal(s.at(), run, 'nothing there opened this note');
  s.press('#in-note');
  s.document.querySelector('#notes-section .plugin-side')!.replaceChildren(); // drawn again
  s.escape();
  assert.equal(s.at()!.id, 'notes-section');
});

test('a section drawn again marks the row of the note shown, for the eye and for Esc', async () => {
  const s = screen();
  s.tab('ripple');
  s.press('#notes-section [data-opens="ripple.html"]');
  const body = s.document.querySelector('#notes-section .plugin-side')!;
  const rows = (...names: string[]) => { body.innerHTML = names.map((name) => `<button data-page="${name}">${name}</button>`).join(''); };
  rows('other.html', 'ripple.html');
  await new Promise((resolve) => { setTimeout(resolve); });
  s.press('#in-note');
  s.escape();
  assert.equal(s.at()!.textContent, 'ripple.html');
  assert.equal(s.document.querySelectorAll('#notes-section [aria-current]').length, 1);
  rows('other.html'); // its last suggestion was answered
  await new Promise((resolve) => { setTimeout(resolve); });
  assert.equal(s.document.querySelectorAll('#notes-section [aria-current]').length, 0);
});

test('a section that keeps its place is come back to where it was scrolled, from another, from the notes and from a book; one that does not starts at its top', () => {
  const s = screen();
  const place = s.document.getElementById('notes-section')!;
  const scroll = (to: number) => {
    place.scrollTop = to;
    place.dispatchEvent(new (s.document.defaultView!).Event('scroll'));
  };
  const at = (id: string) => {
    s.tab(id);
    return [s.showing(), place.scrollTop];
  };
  assert.deepEqual(at('ripple'), ['ripple', 0]);
  scroll(40);
  assert.deepEqual(at('search'), ['search', 0]);
  scroll(70);
  assert.deepEqual(at('ripple'), ['ripple', 40]);
  s.tab('');
  assert.deepEqual(at('ripple'), ['ripple', 40]);
  assert.deepEqual(at('search'), ['search', 0]);
  s.tab('ripple');
  s.notes.leave();
  place.scrollTop = 0; // out of sight, a browser says so
  s.notes.start(0);
  (s.document.querySelector('#places [data-place="notes"]') as HTMLElement).click();
  assert.deepEqual(at('ripple'), ['ripple', 40]);
});
