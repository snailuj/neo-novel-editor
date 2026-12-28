// What the writer types between asking for a new note and its showing. The keyboard leaves the text
// they were in at once, so no letter reaches that, or types over words chosen in it; the letters are
// kept here, out of sight, for the note to take. A word being composed is left to its end, for the
// browser breaks it where the keyboard moves on.
import { hereNow } from '../../palette/here.ts';
import { make } from '../../palette/make.ts';
import { typeIn } from '../../palette/type-in.ts';

/** The letters, for whoever shows the note. */
export interface Ahead {
  /** Once no word is being composed. */
  settled(): Promise<void>;
  text(): string;
  /** Whether the writer has gone to no other text. */
  waiting(): boolean;
  /** The keyboard back here. */
  hold(): void;
  /** The writer put back where they were, with what they had chosen. */
  back(): void;
  end(): void;
}

const isText = (el: Element | null) => el instanceof HTMLElement && (el.isContentEditable || el.matches('input, textarea, select'));
/** What the page gives the keyboard to when nothing has a use for it (app/startup.js). */
const isNowhere = (el: Element | null) => !el || el === document.body || el.matches('[tabindex="-1"]');

/** Takes the keyboard, till `end`. */
export function typeAhead(name: string): Ahead {
  const here = hereNow();
  const field = make('textarea', 'typed-ahead', '', { 'aria-label': name, autocomplete: 'off', spellcheck: 'false' });
  let done: Promise<void> = Promise.resolve();
  field.addEventListener('compositionstart', () => {
    done = new Promise((resolve) => { field.addEventListener('compositionend', () => { resolve(); }, { once: true }); });
  });
  field.addEventListener('beforeinput', (e) => {
    if (e.inputType.startsWith('history')) e.preventDefault(); // the page has one history, and it is the other text's
    else typeIn(field, e);
  });
  field.addEventListener('keydown', (e) => { if (e.key === 'Tab') e.preventDefault(); });
  const hold = () => { field.focus({ preventScroll: true }); };
  const waiting = () => document.activeElement === field || !isText(document.activeElement);
  // a press on nothing, or on a button that lets go of it, is no going elsewhere
  const letGo = () => { setTimeout(() => { if (field.isConnected && isNowhere(document.activeElement) && document.activeElement !== field) hold(); }, 0); };
  document.addEventListener('focusout', letGo);
  document.body.append(field);
  hold();
  return {
    settled: () => done, text: () => field.value, waiting, hold, back: () => { here.back(); },
    end() {
      document.removeEventListener('focusout', letGo);
      field.remove();
    },
  };
}
