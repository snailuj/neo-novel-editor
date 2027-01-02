// "Insert a template" among a note's commands: offered at the caret, and saying why where it can't work.
import { describe, expect, it } from './note-editor/kit.ts';
import { noteCommands } from '../../src/hoard/wiki/note-commands.ts';
import { mount, type } from './note-editor/mount.ts';

const NOTE = '<!doctype html>\n<body>\n<p>See</p>\n</body>\n';
const idle = { blocked: () => null, run: () => {} };

/** Why the command can't run, with the caret where `at` says; null when it can. */
function blocked(setUp: (editor: ReturnType<typeof mount>) => void, typing = true) {
  const editor = mount(NOTE);
  editor.view.dispatch({ selection: { anchor: NOTE.indexOf('See') } });
  setUp(editor);
  const source = noteCommands({ editor: () => editor, setRaw: () => {}, comment: idle, suggest: idle, properties: { toggle: () => {}, add: () => {} } });
  const command = source({ element: typing ? editor.view.contentDOM : document.body } as Parameters<typeof source>[0]).find(({ id }) => id === 'note/insert-template')!;
  editor.destroy();
  return { words: command.words, why: command.blocked };
}

describe('Insert a template', () => {
  it('is offered with the caret in a note', () => {
    expect(blocked(() => {})).toEqual({ words: 'Insert a template', why: null });
  });

  it('says why not with no caret, in raw HTML, in a note only being read, or at a link half typed', () => {
    expect(blocked(() => {}, false).why).toBe('Put the caret in a note first.');
    expect(blocked((editor) => { editor.setMode('source'); }).why).toBe('Show the note\'s live preview first.');
    expect(blocked((editor) => { editor.setReadOnly(true); }).why).toBe('This note is only being read.');
    expect(blocked((editor) => {
      editor.view.dispatch({ selection: { anchor: NOTE.indexOf('</p>') } });
      type(editor, ' [[');
    }).why).toBe('Finish the link you are typing first.');
  });
});
