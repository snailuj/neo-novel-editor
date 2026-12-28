// Rules for taking back a change to a note's property, and putting it back (src/hoard/wiki/property-undo.ts):
// - it is worked out again for that property as the note now stands. Where the property's tags are
//   as the change left them, they go back to the bytes they had; where they are not, the note is
//   left as it is, and that is said;
// - the head always reads as whole tags, a tag that is not the change's own keeps its bytes, and no
//   change made outside NEO is lost;
// - with nothing changed outside, the file goes back byte for byte, in order with typed words.
// In the note's own editor with its own history. Every name here is made up.
import { expect, it } from './note-editor/kit.ts';
import { isolateHistory } from '@codemirror/commands';
import { propertyTags } from '../../src/librarian/html-note.ts';
import { createHtmlEditor, type HtmlEditor, type Mode } from '../../src/note-editor/index.ts';
import { edited, type Change } from '../../src/hoard/wiki/property-rows.ts';
import { propertyChange, propertySteps, type Taken } from '../../src/hoard/wiki/property-undo.ts';

const HOST = { resourceUrl: () => null, linkExists: () => true, openLink() {}, noteNamed: () => null, noteAt: () => null, openName() {}, suggestNotes: () => [], readNotes() {}, tell() {} };
const meta = (name: string, content: string) => `<meta name="${name}" content="${content}">`;
const note = (head: readonly string[], words = ['The harbour floods.', 'The keepers write.', 'Nobody knows.']) =>
  `<!doctype html>\n<meta charset="utf-8">\n<title>Tide tables</title>\n${head.map((tag) => `${tag}\n`).join('')}<body>\n${words.map((line) => `<p>${line}</p>`).join('\n')}\n</body>\n`;

interface Opened { editor: HtmlEditor; said: Taken[]; set(key: string, change: Change, today?: string): void; type(after: string, text: string): void }

function opened(doc: string, mode: Mode = 'live'): Opened {
  const said: Taken[] = [];
  const editor = createHtmlEditor(document.body.appendChild(document.createElement('div')), {
    doc, mode, host: HOST, extensions: [propertySteps((_update, step) => { if (step) said.push(step); })],
  });
  const { view } = editor;
  return {
    editor, said,
    set(key, change, today = '2026-12-28') {
      const was = editor.getDoc();
      const { html, refused } = edited(was, key, change, { today, vocabulary: [], path: 'lore/Tide tables.html' });
      expect(refused).toBeNull();
      const spec = propertyChange(key, was, html);
      if (spec) view.dispatch(spec);
    },
    // a step of its own, whatever the time
    type(after, text) {
      const at = editor.getDoc().indexOf(after) + after.length;
      view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length }, userEvent: 'input.type', annotations: isolateHistory.of('full') });
    },
  };
}
const swap = (text: string, ...swaps: readonly (readonly [string, string])[]) => swaps.reduce((out, [from, to]) => {
  expect(out).toContain(from);
  return out.replace(from, to);
}, text);
const HEAD = [meta('type', 'lore'), meta('draft_status', 'updraft'), meta('tags', 'tide'), meta('modified', '2026-11-14')];

for (const mode of ['live', 'source'] as const) {
  it(`takes back its own property beside a day changed outside, and puts it back (${mode})`, () => {
    const { editor, said, set } = opened(note(HEAD), mode);
    set('draft_status', { set: 'published' });
    const outside = swap(editor.getDoc(), ['2026-12-28', '2026-12-29'], ['Nobody knows.', 'Nobody knows yet.']);
    editor.update(outside);
    editor.run('undo');
    expect(editor.getDoc()).toBe(swap(outside, ['published', 'updraft']));
    editor.run('redo');
    expect(editor.getDoc()).toBe(outside);
    expect(said).toEqual([{ key: 'draft_status', kept: false }, { key: 'draft_status', kept: false }]);
  });

  it(`leaves a property changed outside as it is, and says so (${mode})`, () => {
    const { editor, said, set } = opened(note(HEAD), mode);
    set('draft_status', { set: 'revised' });
    const outside = swap(editor.getDoc(), ['revised', 'published']);
    editor.update(outside);
    for (const command of ['undo', 'redo'] as const) {
      editor.run(command);
      expect(editor.getDoc()).toBe(outside);
      expect(said.splice(0)).toEqual([{ key: 'draft_status', kept: true }]);
    }
  });
}

it('takes back typed words and properties in their order, byte for byte, however the head is written', () => {
  const heads = [
    HEAD, ['  <meta  name=tags content=tide>', '<!-- a word -->', '  <meta name="tags" content="harbour"><meta name=type content=lore>'], [], [HEAD.join('')],
    [`${meta('created', '2026-11-03')}\r`, `${meta('tags', 'tide')}\r`, `${meta('mood', 'grey')}\r`, `${meta('tags', 'rope')}\r`],
  ];
  for (const head of heads) {
    for (const mode of ['live', 'source'] as const) {
      const { editor, set, type } = opened(note(head), mode);
      const steps = [editor.getDoc()];
      const step = (make: () => void) => { make(); expect(editor.getDoc()).not.toBe(steps.at(-1)); steps.push(editor.getDoc()); };
      step(() => { type('floods.', ' Kelp.'); });
      step(() => { set('tags', { add: 'bells' }); });
      step(() => { set('tags', { add: 'boats' }); });
      step(() => { type('write.', ' Rope.'); });
      step(() => { set('tags', { off: 'bells', at: editor.getDoc().split(/name="?tags/).length - 3 }); });
      step(() => { set('tags', { set: '' }); });
      step(() => { set('type', { set: 'writing' }); });
      for (let i = steps.length - 2; i >= 0; i--) { editor.run('undo'); expect(editor.getDoc()).toBe(steps[i]); }
      for (let i = 1; i < steps.length; i++) { editor.run('redo'); expect(editor.getDoc()).toBe(steps[i]); }
    }
  }
});

it('takes back letters typed in the raw HTML of a tag before and after the same tag was changed in the block', () => {
  const { editor, set, type } = opened(note(HEAD), 'source');
  type('content="updraft', 's');
  const typed = editor.getDoc();
  set('draft_status', { set: 'revised' });
  type('content="revised', '!');
  for (const want of [note(HEAD).replace('updraft', 'revised').replace('2026-11-14', '2026-12-28'), typed, note(HEAD)]) {
    editor.run('undo');
    expect(editor.getDoc()).toBe(want);
  }
});

for (const eol of ['\n', '\r\n']) {
  it(`leaves letters taken out of the raw HTML of one tag to that tag, when another was set and a third changed outside (${JSON.stringify(eol)})`, () => {
    const first = note(HEAD).replaceAll('\n', eol);
    const { editor, set, type } = opened(first, 'source');
    const at = first.indexOf('updraft') + 5;
    editor.view.dispatch({ changes: { from: at, to: at + 2 }, userEvent: 'delete.backward' });
    set('type', { set: 'writing' });
    editor.update(swap(editor.getDoc(), ['"tide"', '"rope"']));
    type('floods.', ' Kelp.');
    const outside = first.replace('"tide"', '"rope"');
    for (const want of [swap(outside, ['updraft', 'updra'], ['"lore"', '"writing"'], ['2026-11-14', '2026-12-28']), swap(outside, ['updraft', 'updra']), outside]) {
      editor.run('undo');
      expect(editor.getDoc()).toBe(want);
    }
  });

  it(`touches no line end that is not the property's own in putting a step right (${JSON.stringify(eol)})`, () => {
    const { editor, set } = opened(note(HEAD).replaceAll('\n', eol));
    set('tags', { set: '' });
    editor.update(swap(editor.getDoc(), ['2026-12-28', '2026-12-29'], [`${meta('type', 'lore')}${eol}`, `${meta('type', 'lore')}${eol}${meta('mood', 'grey')}${eol}`]));
    const taken = editor.getDoc();
    editor.run('undo');
    expect(editor.getDoc().replace(/\r\n|\n/g, '|')).toContain('content="tide"');
    expect([...editor.getDoc().matchAll(/\r?\n/g)].every(([end]) => end === eol)).toBe(true);
    editor.run('redo');
    expect(editor.getDoc()).toBe(taken);
  });
}

it('puts back tags taken off where they stood among those changed outside meanwhile', () => {
  const { editor, set } = opened(note([meta('type', 'lore'), meta('tags', 'tide'), meta('mood', 'grey'), meta('tags', 'rope'), meta('modified', '2026-11-14')]));
  set('tags', { set: '' });
  editor.update(swap(editor.getDoc(), [meta('type', 'lore'), meta('type', 'writing')], [meta('mood', 'grey'), `${meta('mood', 'low')}\n${meta('stage', 'baby')}`]));
  editor.run('undo');
  expect(editor.getDoc()).toBe(note([meta('type', 'writing'), meta('tags', 'tide'), meta('mood', 'low'), meta('tags', 'rope'), meta('stage', 'baby'), meta('modified', '2026-11-14')]));
});

it('puts back tags in their own order where those they stood among are gone', () => {
  const [mood, stage, last] = [meta('mood', 'grey'), meta('stage', 'baby'), meta('type', 'lore')];
  const { editor, set } = opened(note([mood, meta('tags', 'tide'), stage, meta('tags', 'rope'), last]));
  set('tags', { set: '' });
  editor.update(swap(editor.getDoc(), [`${mood}\n${stage}\n`, '']));
  editor.run('undo');
  expect(tagsIn(editor.getDoc())).toEqual({ type: [last], tags: [meta('tags', 'tide'), meta('tags', 'rope')] });
});

it('keeps the caret where the writer has it when there is nothing to take back', () => {
  const { editor, set } = opened(note(HEAD));
  set('type', { set: 'writing' });
  editor.update(swap(editor.getDoc(), ['"writing"', '"meta"']));
  const at = editor.getDoc().indexOf('Nobody') + 3;
  editor.view.dispatch({ selection: { anchor: at } });
  editor.run('undo');
  expect(editor.view.state.selection.main.head).toBe(at);
});

// ---- at random ----------------------------------------------------------------------------

/** Numbers in a fixed order for each seed. */
function dice(seed: number) {
  let at = seed;
  const next = () => { at = (at * 1103515245 + 12345) % 2147483648; return Math.floor(at / 65536); };
  return { below: (n: number) => next() % n, of: <T>(list: readonly T[]): T => list[next() % list.length]! };
}
const WHOLE = /^(?:<!doctype html>|<title>[^<>]*<\/title>|<meta charset="utf-8">|<meta name="[\w.]+" content="[^"<>]*">|<link rel="topic" href="[^"<>]*">)$/;
const headOf = (html: string) => html.slice(0, html.indexOf('<body>'));
const bodyOf = (html: string) => html.slice(html.indexOf('<body>'));
/** The tags of each property as they are written, by its name. */
const tagsIn = (html: string) => Object.fromEntries(Object.entries(Object.groupBy(propertyTags(html), (tag) => tag.name)).map(([key, tags]) => [key, tags!.map((tag) => html.slice(tag.at, tag.end))]));

/** What Undo is to do next: a word goes, or a property goes back if it is as it was left. */
type Step = { word: string } | { key: string; was: string[]; now: string[]; day: string[]; dayNow: string[] };
const same = (a: readonly string[] = [], b: readonly string[] = []) => a.join('\n') === b.join('\n');

it('at random, leaves whole tags, the bytes of every other tag, and all that was changed outside', () => {
  const seen: Record<string, number> = {};
  const count = (what: string) => { seen[what] = (seen[what] ?? 0) + 1; };
  for (let seed = 1; seed <= 150; seed++) {
    const { below, of } = dice(seed);
    const { editor, said, set, type } = opened(note(HEAD), of(['live', 'source']));
    let [done, undone]: [Step[], Step[]] = [[], []];
    let made = 0;
    const word = () => { made += 1; return `w${seed}x${made}z`; };
    const day = () => `2026-12-${10 + below(9)}`;

    const property = () => {
      const was = tagsIn(editor.getDoc());
      const key = of(['type', 'draft_status', 'tags', 'topics', 'mood']);
      const tags = [...propertyTags(editor.getDoc())].filter((tag) => tag.name === key && tag.value);
      const many = key === 'tags' || key === 'topics';
      const at = below(tags.length || 1);
      const change: Change = tags.length && below(3) === 0 ? (many ? { off: tags[at]!.value, at } : { set: '' }) : many ? { add: word() } : { set: word() };
      set(key, change, day());
      const now = tagsIn(editor.getDoc());
      done.push({ key, was: was[key] ?? [], now: now[key] ?? [], day: was['modified'] ?? [], dayNow: now['modified'] ?? [] });
      undone = [];
    };
    const typed = () => {
      const [text, line] = [` ${word()}`, of(['The harbour', 'The keepers'])];
      type(line, text);
      done.push({ word: text });
      undone = [];
    };
    const outside = () => {
      let html = editor.getDoc();
      for (let n = 1 + below(3); n > 0; n--) {
        // a note may have no property left
        const tag = of([...propertyTags(html)]) ?? { name: 'type', at: html.indexOf('<body>'), end: html.indexOf('<body>') };
        const [from, to] = [html.slice(0, tag.at), html.slice(tag.end)];
        const what = of(['same', 'day', 'add', 'gone', 'words']);
        if (what === 'same') html = `${from}${tag.name === 'modified' ? meta('modified', day()) : meta(tag.name, word())}${to}`;
        else if (what === 'day') html = html.replace(/(name="modified" content=")[^"]*/, `$1${day()}`);
        else if (what === 'add') html = `${from}${html.slice(tag.at, tag.end)}\n${of([meta(word(), 'x'), meta('tags', word()), `<link rel="topic" href="${word()}.html">`])}${to}`;
        else if (what === 'gone' && [...propertyTags(html)].length > 1) html = from + to.replace(/^\n/, '');
        else html = html.replace('Nobody knows', `Nobody ${word()} knows`);
        count(`outside ${what}`);
      }
      editor.update(html);
      expect(editor.getDoc()).toBe(html);
    };
    /** `step` taken back, or put back: what it left is given as `from`, and what it is to be again as `to`. */
    const back = (command: 'undo' | 'redo') => {
      const [take, put] = command === 'undo' ? [done, undone] : [undone, done];
      const step = take.pop();
      const was = editor.getDoc();
      const tags = tagsIn(was);
      said.length = 0;
      editor.run(command);
      if (!step) { expect(editor.getDoc()).toBe(was); return; }
      put.push(step);
      if ('word' in step) {
        expect(headOf(editor.getDoc())).toBe(headOf(was));
        expect(editor.getDoc().includes(step.word)).toBe(command === 'redo');
        count(command);
        return;
      }
      const { key, was: a, now: b, day: c, dayNow: d } = step;
      const [from, to, dayFrom, dayTo] = command === 'undo' ? [b, a, d, c] : [a, b, c, d];
      const kept = !same(tags[key], from);
      if (!kept) {
        tags[key] = to;
        if (same(tags['modified'], dayFrom)) tags['modified'] = dayTo;
      }
      for (const name of Object.keys(tags)) if (!tags[name]?.length) delete tags[name];
      expect(bodyOf(editor.getDoc())).toBe(bodyOf(was));
      expect(tagsIn(editor.getDoc())).toEqual(tags);
      expect(said).toEqual([{ key, kept }]);
      count(`${command} property ${kept ? 'left' : 'back'}`);
    };

    for (let i = 0; i < 40; i++) {
      const roll = below(12);
      if (roll < 3) property();
      else if (roll < 5) typed();
      else if (roll < 7) outside();
      else back(roll < 10 ? 'undo' : 'redo');
      for (const line of headOf(editor.getDoc()).split('\n')) if (line) expect(line, `seed ${seed}, step ${i}`).toMatch(WHOLE);
    }
    editor.destroy();
  }
  // each case was reached, and often
  for (const what of ['outside same', 'outside day', 'outside add', 'outside gone', 'outside words', 'undo', 'redo', 'undo property left', 'undo property back', 'redo property left', 'redo property back']) {
    expect(seen[what] ?? 0, what).toBeGreaterThan(15);
  }
});
