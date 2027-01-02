// CodeMirror's drawSelection(), without the style rules it hides the browser's own selection by. They
// pair :focus with ::selection, and one such rule anywhere makes Chromium work out the looks of the whole
// page afresh, many times over, each time the focus moves: 0.2 s a press in a full vault. The rules
// here show the same, and name what has a selection of its own instead of waiting for it to have the focus.
import { Prec, type Extension } from '@codemirror/state';
import { drawSelection, EditorView } from '@codemirror/view';

/** Firefox 153 takes no notice of `transparent` here. Elsewhere it is clear, as any tint takes from the contrast of the words. */
const CLEAR = `${typeof navigator !== 'undefined' && /Firefox\/153\b/.test(navigator.userAgent) ? '#ffffff01' : 'transparent'} !important`;

/** CodeMirror's own test. There it leaves the marking of chosen words to the browser, by rules without :focus. */
const IOS = typeof navigator !== 'undefined' && /Apple Computer/.test(navigator.vendor) && (/Mobile\/\w+/.test(navigator.userAgent) || navigator.maxTouchPoints > 2);

const hidden = Prec.highest(EditorView.theme({
  '.cm-line': {
    '& ::selection, &::selection': { backgroundColor: CLEAR },
    caretColor: 'transparent !important',
  },
  '.cm-content': {
    caretColor: 'transparent !important',
    '& :focus': { caretColor: 'initial !important' },
    '& :is(input, textarea)::selection': { backgroundColor: 'Highlight !important' },
  },
}));

/** The selection and the caret as CodeMirror draws them. */
export function drawnSelection(): Extension {
  if (IOS) return drawSelection();
  const parts = drawSelection() as readonly Extension[];
  // its rules are the one part that is raised above the rest (Prec)
  const own = parts.filter((part) => !('inner' in part));
  if (own.length !== parts.length - 1) throw new Error('note editor: drawSelection() is no longer made as selection.ts has it');
  return [own, hidden];
}
