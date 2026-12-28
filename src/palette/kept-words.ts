// Words typed for a text that is not in sight yet, in a field of ours, till that text takes them as they
// were put here: what was typed as if typed there, and what was pasted as the same paste.
import { make } from './make.ts';
import { typeIn } from './type-in.ts';

interface Paste { from: number; to: number; text: string; html: string }
/** What the text is to do, in turn. At `anchor` and `head` its caret is where that end of what is chosen in the field was. */
export type Step = { typed: string } | { pasted: Pick<Paste, 'text' | 'html'> } | 'anchor' | 'head';

export interface Kept {
  readonly field: HTMLTextAreaElement;
  /** Takes a letter, or a delete where there is something to take; false for what is not its to do. */
  type(e: InputEvent): boolean;
  /** Puts words in where the caret is. */
  put(text: string): void;
  paste(e: ClipboardEvent): void;
  steps(): Step[];
}

/** Where a paste is after `gone` letters at `at` became `put` letters; its words are plain from then on where that was in it. */
function after(paste: Paste, at: number, gone: number, put: number, value: string): Paste | null {
  if (at >= paste.to) return paste;
  const end = at + gone;
  const by = put - gone;
  if (end <= paste.from) return { ...paste, from: paste.from + by, to: paste.to + by };
  const from = at < paste.from ? at + put : paste.from;
  const to = end > paste.to ? at : paste.to + by;
  return from < to ? { from, to, text: value.slice(from, to), html: '' } : null;
}

/** The one stretch in which two texts differ: where it is, and its length in each. */
function between(was: string, now: string): [at: number, gone: number, put: number] {
  const shorter = Math.min(was.length, now.length);
  let at = 0;
  while (at < shorter && was[at] === now[at]) at++;
  let same = 0;
  while (same < shorter - at && was.at(-1 - same) === now.at(-1 - same)) same++;
  return [at, was.length - at - same, now.length - at - same];
}

export function keepWords(): Kept {
  const field = make('textarea', '', '', { autocomplete: 'off', spellcheck: 'false' });
  let pastes: Paste[] = [];
  let was = '';
  function changed([at, gone, put] = between(was, field.value)) {
    was = field.value;
    pastes = pastes.flatMap((paste) => after(paste, at, gone, put, was) ?? []);
  }
  /** Where it was put, and how much. */
  function put(text: string): [number, number] {
    const [from, to] = [field.selectionStart, field.selectionEnd];
    field.setRangeText(text, from, to, 'end');
    changed([from, to - from, text.length]);
    return [from, from + text.length];
  }
  field.addEventListener('input', () => { changed(); }); // what the browser did, as it composes a word
  return {
    field,
    type(e) {
      if ((e.inputType.startsWith('delete') && !field.value) || !typeIn(field, e)) return false;
      changed();
      return true;
    },
    put,
    paste(e) {
      e.preventDefault();
      const text = e.clipboardData?.getData('text/plain') ?? '';
      if (!text) return;
      const [from, to] = put(text.replace(/\r\n?/g, '\n'));
      pastes.push({ from, to, text, html: e.clipboardData!.getData('text/html') });
    },
    steps() {
      const { value, selectionStart, selectionEnd, selectionDirection } = field;
      const back = selectionDirection === 'backward';
      const ends: [number, Step][] = [[selectionStart, back ? 'head' : 'anchor'], [selectionEnd, back ? 'anchor' : 'head']];
      const steps: Step[] = [];
      let at = 0;
      const typedTo = (to: number) => {
        while (ends.length && ends[0]![0] <= to) {
          const [end, name] = ends.shift()!;
          // one in the middle of a paste is at its end
          if (at < end) steps.push({ typed: value.slice(at, end) });
          at = Math.max(at, end);
          steps.push(name);
        }
        if (at < to) steps.push({ typed: value.slice(at, to) });
      };
      for (const { from, to, text, html } of pastes.toSorted((a, b) => a.from - b.from)) {
        typedTo(from);
        steps.push({ pasted: { text, html } });
        at = to;
      }
      typedTo(value.length);
      return steps;
    },
  };
}
