// A note's own commands, for NEO's command palette (src/palette): what the editor's keys do, a
// table's rows and columns, what the strip under a link offers, the note's raw HTML and the writer's comments. Each is offered where the
// caret was as the palette opened, and says why where it can't work.
import { alter } from '../../note-editor/cell-moves.ts';
import { editorAtCaret, placeField, type Place } from '../../note-editor/cell-state.ts';
import { currentLink } from '../../note-editor/draft-edits.ts';
import { readDraft } from '../../note-editor/draft.ts';
import { BARRED } from '../../note-editor/filled.ts';
import type { CommandName, HtmlEditor } from '../../note-editor/index.ts';
import { COMMANDS } from '../../note-editor/keymap.ts';
import { openHere, removeHere } from '../../note-editor/links.ts';
import { PHONE } from '../../note-editor/phone.ts';
import { offers } from '../../note-editor/shape.ts';
import { ACTS, inTheWay } from '../../note-editor/table-widget.ts';
import type { Command } from '../../palette/commands.ts';
import type { Source } from '../../palette/sources.ts';
import { t } from '../say.ts';
import { pickTemplate } from './templates.ts';

/** What one of the page's own buttons does, and why it can't now, in words; null when it can. */
interface Act { blocked(): string | null; run(): void }

export interface NoteParts {
  /** The editor of the note shown; null while none is, or while the page shown is one of NEO's own. */
  editor(): HtmlEditor | null;
  setRaw(on: boolean): void;
  /** The block of its properties (note-properties.ts). */
  properties: { toggle(): void; add(): void };
  comment: Act;
  suggest: Act;
}

const names = (): [CommandName, string][] => [
  ['bold', t('Bold')], ['italic', t('Italic')], ['strike', t('Strikethrough')], ['code', t('Code')],
  ['paragraph', t('Plain paragraph')], ['heading1', t('Heading 1')], ['heading2', t('Heading 2')], ['heading3', t('Heading 3')],
  ['bulletList', t('Bulleted list')], ['numberedList', t('Numbered list')], ['taskList', t('Task list')], ['quote', t('Quote')], ['rule', t('Line across the page')],
];
/** The commands a cell has: it holds one run of words, and the others make a block. */
const IN_A_CELL = new Set<CommandName>(['bold', 'italic', 'strike', 'code']);

/** The editor's name for a key ("Mod-Shift-x") as the palette has it. */
const keyOf = (command: CommandName): string | null => {
  const key = COMMANDS.find(([, name]) => name === command)?.[0];
  return key ? key.replace('Mod', 'CmdOrCtrl').replaceAll('-', '+').replace(/[a-z]$/, (letter) => letter.toUpperCase()) : null;
};

type Make = (id: string, words: string, key: string | null, blocked: string | null, run: () => unknown) => Command;
/** What is said of one the editor found nothing to do for. */
const did = (done: boolean) => (done ? null : t('There is nothing here for it to change. Put the caret somewhere else.'));

/** A template is no words to type in a name being typed, or in a note that cannot change. */
function templateCommand(editor: HtmlEditor | null, outside: string | null, make: Make): Command {
  const state = outside ? null : editorAtCaret(editor!.view).state;
  const blocked = outside
    ?? (state!.readOnly ? t('This note is only being read.') : null)
    ?? (readDraft(state!) ? t('Finish the link you are typing first.') : null);
  return make('insert-template', t('Insert a template'), null, blocked, pickTemplate);
}

/** A link's: begun or changed by its key, and what the strip under it offers. While its name is typed the list of notes has the keys, and nothing else can be done with it. */
function linkCommands(editor: HtmlEditor | null, outside: string | null, make: Make): Command[] {
  const at = outside ? null : editorAtCaret(editor!.view);
  const draft = at && readDraft(at.state);
  const link = at && currentLink(at.state);
  const busy = outside ?? (draft ? t('Finish the link you are typing first.') : null);
  const onLink = busy ?? (link ? null : t('Put the caret in a link first.'));
  const change = make('link', link || draft?.part === 'words' ? t('Edit this link') : t('Add a link'), keyOf('link'), draft?.part === 'words' ? null : busy, () => did(editor!.run('link')));
  return [
    // on a phone the key takes a link off, which has a command of its own
    ...(PHONE && link ? [] : [change]),
    make('open-link', t('Open this link'), 'CmdOrCtrl+Enter', onLink, () => did(openHere(at!))),
    make('remove-link', t('Remove this link'), null, onLink, () => did(removeHere(at!))),
  ];
}

export const noteCommands = (note: NoteParts): Source => ({ element }) => {
  const editor = note.editor();
  const raw = editor?.getMode() === 'source';
  const typing = !!editor && !!element && editor.view.dom.contains(element);
  const place: Place | null = (typing && !raw && editor.view.state.field(placeField, false)) || null;
  const outside = !typing ? t('Put the caret in a note first.') : raw ? t('Show the note\'s live preview first.') : null;
  const make: Make = (id, words, key, blocked, run) => ({ id: `note/${id}`, words, key, place: 'note', blocked, run });

  return [
    ...names().map(([name, words]) => make(name, words, keyOf(name),
      outside ?? (place && !IN_A_CELL.has(name) ? t('This works in the text, not in a table.') : null), () => did(editor!.run(name)))),
    ...linkCommands(editor, outside, make),
    // as the strip under a table does, only those with a use in this cell
    ...ACTS.filter(([act]) => !place || offers(place.grid, place.cell, act)).map(([act, short, words = short]) => {
      const bar = place && inTheWay(place, act);
      return make(act, words, null, outside ?? (!place ? t('Put the caret in a table first.') : bar && BARRED[bar]), () => did(alter(editor!.view, act)));
    }),
    templateCommand(editor, outside, make),
    make('raw-html', raw ? t('Show live preview') : t('Show raw HTML'), 'CmdOrCtrl+Shift+H', editor ? null : t('Open a note first.'), () => { note.setRaw(!raw); }),
    make('properties', t('Show or hide properties'), null, editor ? null : t('Open a note first.'), () => { note.properties.toggle(); }),
    make('add-property', t('Add a property'), null, editor ? null : t('Open a note first.'), () => { note.properties.add(); }),
    make('comment', t('Comment on selection'), null, note.comment.blocked(), () => { note.comment.run(); }),
    make('suggest', t('Suggest change'), null, note.suggest.blocked(), () => { note.suggest.run(); }),
  ];
};
