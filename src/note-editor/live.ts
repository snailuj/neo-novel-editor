// What makes source read and edit as a page: shared by the note and by the small editor in
// the table cell that has the caret.

import { standardKeymap } from '@codemirror/commands';
import { Prec, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { outsideCells } from './cell-state.ts';
import { clipboard } from './clipboard.ts';
import { decorations } from './decorate.ts';
import { editFilter } from './filter.ts';
import { liveKeys } from './keymap.ts';
import { links } from './links.ts';
import { shortcuts } from './shortcuts.ts';
import { modelField, pending, revealed } from './state.ts';

export const live: Extension = [
  modelField,
  revealed,
  pending,
  decorations,
  editFilter,
  shortcuts,
  links,
  clipboard,
  Prec.high(liveKeys),
  outsideCells(standardKeymap),
  EditorView.contentAttributes.of({ spellcheck: "true", autocorrect: "on", autocapitalize: "sentences" }),
];
