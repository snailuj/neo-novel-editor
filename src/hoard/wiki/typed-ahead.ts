// What the writer types between asking for a new note and its showing. The keyboard leaves the text
// they were in at once, so no letter reaches that, or types over words chosen in it; the letters are
// kept here, out of sight, for the note to take. A word being composed is left to its end, for the
// browser breaks it where the keyboard moves on.
import { hereNow } from '../../palette/here.ts';
import { keepWords, type Step } from '../../palette/kept-words.ts';
import { asksUndo } from './page-undo.ts';

/** The letters, for whoever shows the note. */
export interface Ahead {
  /** Once no word is being composed. */
  settled(): Promise<void>;
  text(): string;
  /** The same as it was typed and pasted, and where the caret is in it. */
  steps(): Step[];
  /** Whether the writer has gone to no other text. */
  waiting(): boolean;
  /** The keyboard back here. */
  hold(): void;
  /** The writer put back where they were, with what they had chosen. */
  back(): void;
  /** Takes no more letters. What has the keyboard gives it up to the page. */
  end(): void;
}
/** The page the note is awaited on. */
export interface Around {
  /** Has the keyboard, with no letter typed going anywhere. */
  rest(): void;
  /** Its keys for going back and forward. */
  walk(e: KeyboardEvent): void;
}

const isText = (el: Element | null) => el instanceof HTMLElement && (el.isContentEditable || el.matches('input, textarea, select'));
/** What the page gives the keyboard to when nothing has a use for it (app/startup.js). */
export const isNowhere = (el: Element | null) => !el || el === document.body || el.matches('[tabindex="-1"]');

/** The field that has letters coming, if one does. */
let up: HTMLElement | null = null;
const hasKeys = () => !!up && document.activeElement === up;
// The page has one history, and it is the other text's: undo, by key or menu, is heard there, or in none
// where NEO takes back what it did itself (app/undo.js). So it is stopped at the window, before any other
// of the page's own listeners there, for this is set as the plugin loads.
const stop = (e: Event) => { e.preventDefault(); e.stopImmediatePropagation(); };
window.addEventListener('beforeinput', (e) => { if (hasKeys() && e.inputType.startsWith('history')) stop(e); }, true);
window.addEventListener('keydown', (e) => { if (hasKeys() && asksUndo(e)) stop(e); }, true);

/** Takes the keyboard, till `end`. `kept`: what was typed for the note before this. */
export function typeAhead(name: string, { rest, walk }: Around, kept = keepWords()): Ahead {
  const here = hereNow();
  const { field } = kept;
  field.className = 'typed-ahead';
  field.ariaLabel = name;
  up = field;
  let done: Promise<void> = Promise.resolve();
  field.addEventListener('compositionstart', () => {
    done = new Promise((resolve) => { field.addEventListener('compositionend', () => { resolve(); }, { once: true }); });
  });
  field.addEventListener('beforeinput', kept.type);
  field.addEventListener('paste', kept.paste);
  field.addEventListener('keydown', (e) => { if (e.key === 'Tab') e.preventDefault(); else walk(e); });
  const hold = () => { field.focus({ preventScroll: true }); };
  let over = false;
  const waiting = () => !over && (document.activeElement === field || !isText(document.activeElement));
  // a press on nothing, or on a button that lets go of it, is no going elsewhere
  const letGo = () => { setTimeout(() => { if (field.isConnected && isNowhere(document.activeElement) && document.activeElement !== field) hold(); }, 0); };
  document.addEventListener('focusout', letGo);
  document.body.append(field);
  hold();
  return {
    settled: () => done, text: () => field.value, steps: kept.steps, waiting, hold, back: () => { here.back(); },
    end() {
      if (over) return;
      over = true;
      document.removeEventListener('focusout', letGo);
      // before it goes, so that a word being composed is ended and not lost
      if (document.activeElement === field) rest();
      field.remove();
      if (up === field) up = null;
    },
  };
}
