// Rule: a task box ticks wherever the note may change, typed in or only read, and in a note that may
// not change it is dead and says so. Ticking a box in a note that is read changes the box and nothing else.
import { afterEach, describe, expect, it } from './kit.ts';
import { noteHistory } from '../../../src/hoard/wiki/page-undo.ts';
import { mount } from './mount.ts';

afterEach(() => {
  document.body.textContent = '';
});

const NOTE = '<h2>Jobs</h2>\n<ul>\n<li><input type="checkbox"> Oil the lamps</li>\n<li><input type="checkbox" checked> Sweep the stair</li>\n</ul>';
const FIRST_TICKED = NOTE.replace('"checkbox"> Oil', '"checkbox" checked> Oil');
type Editor = ReturnType<typeof mount>;
const boxes = (editor: Editor) => [...editor.view.dom.querySelectorAll<HTMLInputElement>('input.hne-task')];
const states = (editor: Editor) => boxes(editor).map(({ checked, disabled }) => [checked, disabled]);
const changes = () => {
  const seen: string[] = [];
  return { seen, onChange: (doc: string) => { seen.push(doc); } };
};

describe('a note that is read', () => {
  it('ticks and unticks a box, and stays read', () => {
    const { seen, onChange } = changes();
    const editor = mount(NOTE, { reading: true, onChange });
    const { anchor, head } = editor.view.state.selection.main;
    expect(states(editor)).toEqual([[false, false], [true, false]]);
    boxes(editor)[0]!.click();
    expect(editor.getDoc()).toBe(FIRST_TICKED);
    expect(states(editor)).toEqual([[true, false], [true, false]]);
    boxes(editor)[1]!.click();
    expect(editor.getDoc()).toBe(FIRST_TICKED.replace(' checked> Sweep', '> Sweep'));
    expect(states(editor)).toEqual([[true, false], [false, false]]);
    expect(seen.length).toBe(2);
    expect(editor.view.state.readOnly).toBe(true);
    expect(editor.view.contentDOM.getAttribute('contenteditable')).toBe('false');
    const now = editor.view.state.selection.main;
    expect([now.anchor, now.head]).toEqual([anchor, head]);
    expect(editor.view.dom.contains(document.activeElement)).toBe(false);
  });

  it('takes each of several quick taps once', () => {
    const editor = mount(NOTE, { reading: true });
    boxes(editor)[0]!.click();
    boxes(editor)[0]!.click();
    expect([editor.getDoc(), states(editor)[0]]).toEqual([NOTE, [false, false]]);
    boxes(editor)[0]!.click();
    expect([editor.getDoc(), states(editor)[0]]).toEqual([FIRST_TICKED, [true, false]]);
  });

  // that the keyboard stays on it is the browser's to keep: tests/web/ticks.spec.mjs
  it('keeps the box it was', () => {
    const editor = mount(NOTE, { reading: true });
    const box = boxes(editor)[0]!;
    box.click();
    expect(editor.getDoc()).toBe(FIRST_TICKED);
    expect(boxes(editor)[0] === box).toBe(true);
  });

  it('is typed in and read again with its boxes live each time', () => {
    const editor = mount(NOTE);
    editor.setReading(true);
    expect([editor.isReading(), editor.view.state.readOnly]).toEqual([true, true]);
    boxes(editor)[0]!.click();
    expect(editor.getDoc()).toBe(FIRST_TICKED);
    editor.setReading(false);
    expect([editor.isReading(), editor.view.state.readOnly]).toEqual([false, false]);
    boxes(editor)[0]!.click();
    expect(editor.getDoc()).toBe(NOTE);
  });
});

describe('a note that may not change', () => {
  for (const [how, options] of [['locked', { readOnly: true }], ['locked and read', { readOnly: true, reading: true }]] as const) {
    it(`has dead boxes while it is ${how}, which say so`, () => {
      const { seen, onChange } = changes();
      const editor = mount(NOTE, { ...options, onChange });
      expect(states(editor)).toEqual([[false, true], [true, true]]);
      for (const box of boxes(editor)) box.click();
      expect([editor.getDoc(), seen]).toEqual([NOTE, []]);
    });
  }

  it('deadens its boxes when locked while read, and frees them when unlocked', () => {
    const editor = mount(NOTE, { reading: true });
    editor.setReadOnly(true);
    expect(states(editor)).toEqual([[false, true], [true, true]]);
    boxes(editor)[0]!.click();
    expect(editor.getDoc()).toBe(NOTE);
    editor.setReadOnly(false);
    expect(states(editor)).toEqual([[false, false], [true, false]]);
    expect(editor.view.state.readOnly).toBe(true);
    boxes(editor)[0]!.click();
    expect(editor.getDoc()).toBe(FIRST_TICKED);
  });
});

describe('undo', () => {
  it('takes back a tick made while read, once the note is typed in', () => {
    const editor = mount(NOTE, { reading: true });
    boxes(editor)[0]!.click();
    editor.setReading(false);
    expect(editor.run('undo')).toBe(true);
    expect([editor.getDoc(), states(editor)[0]]).toEqual([NOTE, [false, false]]);
  });

  it('asked for beside a note that is read takes the tick back, and the note stays read', () => {
    const editor = mount(NOTE, { reading: true });
    boxes(editor)[0]!.click();
    noteHistory(editor, 'undo');
    expect(editor.getDoc()).toBe(NOTE);
    expect([editor.isReading(), editor.view.state.readOnly]).toEqual([true, true]);
    noteHistory(editor, 'redo');
    expect(editor.getDoc()).toBe(FIRST_TICKED);
  });

  it('changes nothing of a locked note', () => {
    const editor = mount(NOTE);
    boxes(editor)[0]!.click();
    editor.setReadOnly(true);
    noteHistory(editor, 'undo');
    expect([editor.getDoc(), editor.view.state.readOnly]).toEqual([FIRST_TICKED, true]);
  });
});

describe('a box\'s name', () => {
  const named = async (words: string) => {
    const editor = mount(`<ul>\n<li><input type="checkbox"> ${words}</li>\n</ul>`, { reading: true });
    await Promise.resolve();
    const first = boxes(editor)[0]!.getAttribute('aria-label');
    boxes(editor)[0]!.click();
    await Promise.resolve();
    expect(boxes(editor)[0]!.getAttribute('aria-label')).toBe(first);
    return first;
  };

  it('is the task\'s words without the tail it is filed by', async () => {
    expect(await named('Alert bracelet <code>family due:2026-08-07 4kgk8</code>')).toBe('Alert bracelet');
    expect(await named('Alert bracelet <code>4kgk8</code>')).toBe('Alert bracelet');
    expect(await named('Alert bracelet')).toBe('Alert bracelet');
    // an older id has a letter more
    expect(await named('Alert bracelet <code>family 4kgk8q</code>')).toBe('Alert bracelet');
  });

  it('keeps code that is words of the task', async () => {
    expect(await named('Run <code>npm ci</code>')).toBe('Run npm ci');
    expect(await named('Read <code>note 4kgk8</code> again')).toBe('Read note 4kgk8 again');
    expect(await named('Call <code>Brook</code>')).toBe('Call Brook');
    expect(await named('Call <code>4kgk</code>')).toBe('Call 4kgk');
    expect(await named('Call <code>4kgk8qz</code>')).toBe('Call 4kgk8qz');
  });
});

describe('boxes side by side', () => {
  const THREE = '<ul>\n<li><input type="checkbox"> Rope</li>\n<li><input type="checkbox" checked> Tar</li>\n<li><input type="checkbox"> Nails</li>\n</ul>';
  const named = (editor: Editor) => boxes(editor).map((box) => [box.getAttribute('aria-label'), box.checked]);

  it('each keep their own element and name as one of them is ticked', async () => {
    const editor = mount(THREE, { reading: true });
    for (const n of [0, 1, 2, 1, 0]) {
      const box = boxes(editor)[n]!;
      const was = box.checked;
      box.click();
      await Promise.resolve();
      expect(boxes(editor)[n] === box).toBe(true);
      expect(box.checked).toBe(!was);
      expect(boxes(editor).map((b) => b.getAttribute('aria-label'))).toEqual(['Rope', 'Tar', 'Nails']);
    }
  });

  it('keep their own names when a change from elsewhere puts a task above them', async () => {
    const editor = mount(THREE, { reading: true });
    editor.update(THREE.replace('<li><input type="checkbox"> Rope', '<li><input type="checkbox" checked> Oil</li>\n<li><input type="checkbox"> Rope'));
    await Promise.resolve();
    expect(named(editor)).toEqual([['Oil', true], ['Rope', false], ['Tar', true], ['Nails', false]]);
  });
});

describe('a task whose words are changed elsewhere', () => {
  it('has its box named by the new words, in the same element', async () => {
    const editor = mount(NOTE, { reading: true });
    const box = boxes(editor)[0]!;
    await Promise.resolve();
    expect(box.getAttribute('aria-label')).toBe('Oil the lamps');
    editor.update(NOTE.replace('Oil the lamps', 'Oil the hinges'));
    await Promise.resolve();
    expect(boxes(editor)[0] === box).toBe(true);
    expect(box.getAttribute('aria-label')).toBe('Oil the hinges');
  });
});

// a page that hears a tap on the words (the card of a comment, the caret where it fell) does not hear one on a box
describe('a tap on a box of a note that is read', () => {
  const heard = (options: Parameters<typeof mount>[1]) => {
    const editor = mount(NOTE, options);
    let taps = 0;
    editor.view.contentDOM.addEventListener('click', () => { taps++; });
    boxes(editor)[0]!.click();
    return [taps, editor.getDoc() === FIRST_TICKED];
  };

  it('ticks and is nothing else to the page, while one in a note that is typed in is heard as before', () => {
    expect(heard({ reading: true })).toEqual([0, true]);
    expect(heard({})).toEqual([1, true]);
  });
});
