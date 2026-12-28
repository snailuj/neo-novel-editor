// What the writer types between asking for a new note and its showing. The keyboard leaves the text
// they were in at once, so no letter reaches that, or types over words chosen in it; the letters are
// kept here, out of sight, for the note to take. A word being composed is left to its end, for the
// browser breaks it where the keyboard moves on.
import { make } from './make.ts';
import { typeIn } from './over.ts';

/** The letters, for whoever shows the note. */
export interface Ahead {
  /** Once no word is being composed. */
  settled(): Promise<void>;
  text(): string;
  /** Whether the keyboard is still here: the writer has gone nowhere else. */
  waiting(): boolean;
}

/** Takes the keyboard. `focus`: takes it again, from what took it since; `end`: it is done with. */
export function typeAhead(name: string): Ahead & { focus(): void; end(): void } {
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
  const focus = () => { field.focus({ preventScroll: true }); };
  document.body.append(field);
  focus();
  return {
    settled: () => done, text: () => field.value, waiting: () => document.activeElement === field, focus,
    end() { field.remove(); },
  };
}
