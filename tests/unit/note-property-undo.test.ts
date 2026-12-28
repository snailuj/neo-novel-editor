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
import { ChangeSet, type ChangeDesc } from '@codemirror/state';
import { propertyTags } from '../../src/librarian/html-note.ts';
import { createHtmlEditor, type HtmlEditor, type Mode } from '../../src/note-editor/index.ts';
import { edited, type Change } from '../../src/hoard/wiki/property-rows.ts';
import { propertyChange, propertySteps, type Taken } from '../../src/hoard/wiki/property-undo.ts';

const HOST = { resourceUrl: () => null, linkExists: () => true, openLink() {}, noteNamed: () => null, noteAt: () => null, openName() {}, suggestNotes: () => [], readNotes() {}, tell() {} };
const meta = (name: string, content: string) => `<meta name="${name}" content="${content}">`;
const note = (head: readonly string[], words = ['The harbour floods.', 'The keepers write.', 'Nobody knows.']) =>
  `<!doctype html>\n<meta charset="utf-8">\n<title>Tide tables</title>\n${head.map((tag) => `${tag}\n`).join('')}<body>\n${words.map((line) => `<p>${line}</p>`).join('\n')}\n</body>\n`;

interface Opened { editor: HtmlEditor; said: Taken[]; changed(): ChangeDesc; set(key: string, change: Change, today?: string): void; type(after: string, text: string): void }

function opened(doc: string, mode: Mode = 'live'): Opened {
  const said: Taken[] = [];
  let last: ChangeDesc = ChangeSet.empty(0);
  const editor = createHtmlEditor(document.body.appendChild(document.createElement('div')), {
    doc, mode, host: HOST, extensions: [propertySteps(({ changes }, step) => { last = changes; if (step) said.push(step); })],
  });
  const { view } = editor;
  return {
    editor, said, changed: () => last,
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

/** Letters taken out of the raw HTML after `before`, as a step of their own. */
const takenOut = ({ editor }: Opened, before: string, letters: string) => {
  const at = editor.getDoc().indexOf(before + letters) + before.length;
  expect(at).toBeGreaterThan(before.length);
  editor.view.dispatch({ changes: { from: at, to: at + letters.length }, userEvent: 'delete.backward', annotations: isolateHistory.of('full') });
};

it('keeps letters typed in the raw HTML of a tag their place, where a property is put round that tag and left so', () => {
  const start = note([meta('tags', 'tide'), meta('mood', 'grey'), meta('tags', 'rope'), meta('modified', '2026-11-14')]);
  const at = opened(start, 'source');
  const { editor, said, set } = at;
  takenOut(at, 'content="gr', 'ey');
  set('tags', { add: 'bells' });
  editor.update(swap(editor.getDoc(), ['"rope"', '"kelp"']));
  editor.run('undo');
  expect(said).toEqual([{ key: 'tags', kept: true }]);
  const left = editor.getDoc();
  editor.run('undo');
  expect(editor.getDoc()).toBe(swap(left, ['"gr"', '"grey"']));
});

it('keeps letters typed in a tag their place, where that tag is taken out and put back beside a day changed outside', () => {
  const at = opened(note(HEAD), 'source');
  const { editor, set } = at;
  takenOut(at, 'content="lo', 're');
  set('type', { set: '' });
  const outside = swap(editor.getDoc(), ['2026-12-28', '2026-12-29']);
  editor.update(outside);
  for (const type of ['lo', 'lore']) {
    editor.run('undo');
    expect(tagsIn(editor.getDoc())).toEqual({ ...tagsIn(outside), type: [meta('type', type)] });
  }
});

it('takes back a property and leaves words from outside whole, in one history, though each has its own rule', () => {
  for (const mode of ['live', 'source'] as const) {
    const { editor, said, set, type } = opened(note(HEAD), mode);
    type('Nobody knows.', ' Kelp.');
    set('draft_status', { set: 'published' });
    type('The keepers', ' now');
    const outside = swap(editor.getDoc(), ['Nobody knows. Kelp.', 'Never at all.'], ['2026-12-28', '2026-12-29'], [' now', ' once']);
    editor.update(outside);
    const back = swap(outside, ['published', 'updraft']);
    // the words of the last step are gone, so the first press takes the property back
    for (const [command, want, steps] of [['undo', back, 1], ['undo', back, 0], ['redo', outside, 1], ['redo', outside, 0]] as const) {
      editor.run(command);
      expect(editor.getDoc()).toBe(want);
      expect(said.splice(0)).toEqual(steps ? [{ key: 'draft_status', kept: false }] : []);
    }
  }
});

it('leaves the day whole, though letters were taken out of it before, where a property left as it is has changed it', () => {
  const at = opened(note(HEAD), 'source');
  const { editor, set } = at;
  takenOut(at, 'content="2026-', '11');
  set('type', { set: 'writing' });
  editor.update(swap(editor.getDoc(), ['"writing"', '"meta"']));
  const left = editor.getDoc();
  editor.run('undo');
  expect(editor.getDoc()).toBe(left);
  editor.run('undo');
  expect(stray(editor.getDoc())).toBe('');
  expect(tagsIn(editor.getDoc())['modified']).toEqual([meta('modified', '2026-12-28')]);
  expect(swap(editor.getDoc(), [/name="modified".*/.exec(editor.getDoc())![0], ''])).toBe(swap(left, [/name="modified".*/.exec(left)![0], '']));
});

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
const WHOLE = /<!doctype html>|<title>[^<>]*<\/title>|<meta charset="utf-8">|<meta name="[\w.]+" content="[^"<>]*">|<link rel="topic" href="[^"<>]*">/g;
/** What of a head is in no whole tag, but for the spaces and lines between them. */
const stray = (html: string) => headOf(html).replace(WHOLE, '').trim();
const headOf = (html: string) => html.slice(0, html.indexOf('<body>'));
const bodyOf = (html: string) => html.slice(html.indexOf('<body>'));
/** The tags of each property as they are written, by its name. */
const tagsIn = (html: string) => Object.fromEntries(Object.entries(Object.groupBy(propertyTags(html), (tag) => tag.name)).map(([key, tags]) => [key, tags!.map((tag) => html.slice(tag.at, tag.end))]));

/**
 * What Undo is to do next: a word goes, or a property goes back if it is as it was left, or what
 * was typed in the raw HTML of a property's tags does. `moved`: 'gone' where one of
 * those tags was written anew outside since, so that the history has no place for the letters, and
 * where they go is the editor's own rule; 'near' where those tags are others by now, but the letters
 * still stay in a tag.
 */
interface Word { word: string }
interface Raw { raw: string; was: string[]; now: string[]; moved: 'gone' | 'near' | null }
interface Property { key: string; was: string[]; now: string[]; day: string[]; dayNow: string[] }
type Step = Word | Raw | Property;
type Way = 'undo' | 'redo';
/** Whether a note is changed, and in the tags of one property only. */
const onlyOf = (key: string, before: string, after: string) => {
  const [a, b] = [before, after].map((html) => JSON.stringify([bodyOf(html), Object.entries({ ...tagsIn(html), [key]: [] }).sort()]));
  return before !== after && a === b;
};
const same = (a: readonly string[] = [], b: readonly string[] = []) => a.join('\n') === b.join('\n');

it('at random, leaves whole tags, the bytes of every other tag, and all that was changed outside', () => {
  const seen: Record<string, number> = {};
  const count = (what: string) => { seen[what] = (seen[what] ?? 0) + 1; };
  for (let seed = 1; seed <= 220; seed++) {
    const { below, of } = dice(seed);
    const [eol, mode] = [of(['\n', '\r\n']), of(['live', 'source'] as const)];
    const { editor, said, changed, set, type } = opened(note(HEAD).replaceAll('\n', eol), mode);
    let [done, undone]: [Step[], Step[]] = [[], []];
    let made = 0;
    let loose = false;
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
    const raw = () => {
      const html = editor.getDoc();
      const was = tagsIn(html);
      const tag = of([...propertyTags(html)]);
      if (!tag) return;
      const text = html.slice(tag.at, tag.end);
      const value = tag.at + text.lastIndexOf('="') + 2;
      const [from, to] = [value + below(tag.end - 1 - value), tag.end - 2];
      const what = of(['in', 'out', 'over', 'beside']);
      const added = word();
      const change = what === 'beside' ? { from: of([tag.at, tag.end]), insert: meta(added, 'x') }
        : { from, to: what === 'in' ? from : Math.min(to, from + 2), insert: what === 'out' ? '' : added };
      editor.view.dispatch({ changes: change, userEvent: 'input.type', annotations: isolateHistory.of('full') });
      if (editor.getDoc() === html) return;
      const name = what === 'beside' ? added : tag.name;
      done.push({ raw: name, was: was[name] ?? [], now: tagsIn(editor.getDoc())[name] ?? [], moved: null });
      undone = [];
      count(`raw ${what}`);
    };
    const outside = () => {
      let html = editor.getDoc();
      const old = html;
      for (let n = 1 + below(3); n > 0; n--) {
        // a note may have no property left
        const tag = of([...propertyTags(html)]) ?? { name: 'type', at: html.indexOf('<body>'), end: html.indexOf('<body>') };
        const [from, to] = [html.slice(0, tag.at), html.slice(tag.end)];
        const what = of(['same', 'day', 'add', 'gone', 'words']);
        if (what === 'same') html = `${from}${tag.name === 'modified' ? meta('modified', day()) : meta(tag.name, word())}${to}`;
        else if (what === 'day') html = html.replace(/(name="modified" content=")[^"]*/, `$1${day()}`);
        else if (what === 'add') html = `${from}${html.slice(tag.at, tag.end)}${eol}${of([meta(word(), 'x'), meta('tags', word()), `<link rel="topic" href="${word()}.html">`])}${to}`;
        else if (what === 'gone' && [...propertyTags(html)].length > 1) html = from + to.replace(/^\r?\n/, '');
        else html = html.replace('Nobody knows', `Nobody ${word()} knows`);
        count(`outside ${what}`);
      }
      editor.update(html);
      expect(editor.getDoc()).toBe(html);
      if (html === old) return;
      const anew = new Set<string>();
      changed().iterChangedRanges((from, to) => { for (const tag of propertyTags(old)) if (from < tag.end && to > tag.at) anew.add(tag.name); });
      const [was, now] = [tagsIn(old), tagsIn(html)];
      for (const step of [...done, ...undone]) {
        if (!('raw' in step)) continue;
        if (anew.has(step.raw)) step.moved = 'gone';
        else if (!same(was[step.raw], now[step.raw])) step.moved ??= 'near';
      }
    };
    const wordBack = (command: Way, step: Word, was: string) => {
      expect(headOf(editor.getDoc())).toBe(headOf(was));
      expect(editor.getDoc().includes(step.word)).toBe(command === 'redo');
      count(command);
    };
    const rawBack = (command: Way, step: Raw, was: string) => {
      expect(onlyOf(step.raw, was, editor.getDoc())).toBe(true);
      if (!step.moved) expect(tagsIn(editor.getDoc())[step.raw] ?? []).toEqual(command === 'undo' ? step.was : step.now);
      loose = step.moved === 'gone';
      count(`${command} raw${step.moved ? ' moved' : ''}`);
    };
    /** What it left is given as `from`, and what it is to be again as `to`. */
    const propertyBack = (command: Way, { key, was: a, now: b, day: c, dayNow: d }: Property, was: string) => {
      const tags = tagsIn(was);
      const [from, to, dayFrom, dayTo] = command === 'undo' ? [b, a, d, c] : [a, b, c, d];
      const kept = !same(tags[key], from);
      if (kept) for (const one of [...done, ...undone]) if ('raw' in one && one.raw === 'modified') one.moved ??= 'near';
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
    const back = (command: Way) => {
      const [take, put] = command === 'undo' ? [done, undone] : [undone, done];
      let step = take.pop();
      const was = editor.getDoc();
      said.length = 0;
      editor.run(command);
      // letters that went with a change from outside are no step any more, and the one before comes back in their place
      while (step && 'raw' in step && step.moved && !onlyOf(step.raw, was, editor.getDoc())) { count('raw gone'); step = take.pop(); }
      if (!step) { expect(editor.getDoc()).toBe(was); return; }
      put.push(step);
      if ('word' in step) wordBack(command, step, was);
      else if ('raw' in step) rawBack(command, step, was);
      else propertyBack(command, step, was);
    };

    for (let i = 0; i < 40; i++) {
      const roll = below(mode === 'source' ? 14 : 12);
      if (roll >= 12) raw();
      else if (roll < 3) property();
      else if (roll < 5) typed();
      else if (roll < 7) outside();
      else back(roll < 10 ? 'undo' : 'redo');
      const at = `seed ${seed}, step ${i}`;
      expect(new Set(editor.getDoc().match(/\r?\n/g)), at).toEqual(new Set([eol]));
      if (stray(editor.getDoc())) {
        // only letters the history has no place for are ever outside a tag
        expect(loose, `${at}: ${stray(editor.getDoc())}`).toBe(true);
        count('loose');
        break;
      }
    }
    editor.destroy();
  }
  // each case was reached, and often
  for (const what of ['outside same', 'outside day', 'outside add', 'outside gone', 'outside words', 'undo', 'redo', 'undo property left', 'undo property back', 'redo property left', 'redo property back',
    'raw in', 'raw out', 'raw over', 'raw beside', 'undo raw', 'redo raw']) {
    expect(seen[what] ?? 0, what).toBeGreaterThan(15);
  }
});
