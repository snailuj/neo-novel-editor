// What the palette's lists of names have in common, "Go to a note or book" (go-to.ts) and the
// chooser (choose.ts): a list read while the dialog is up, the line that says how the read goes
// with "Try again", the drawing of a row, and a new note that takes what is typed till it shows.
import { t, why } from '../hoard/say.ts';
import { sayingWhenSlow } from '../hoard/slow.ts';
import { make } from './make.ts';
import { failed, hush, toast } from './over.ts';
import { typeAhead, type Ahead } from './typed-ahead.ts';

const app = window as unknown as { neo?: { logError?(text: string): void } };

export interface Asked<T> {
  /** What was read last, whatever has come of a later read. */
  had: T | null;
  state: 'reading' | 'slow' | 'failed' | 'known';
  why: string;
  read(): Promise<void>;
}

/** A read that may be slow or fail; `changed` tells an open dialog there is something new. */
export function asked<T>(who: string, what: string, changed: () => void, ask: (had: T | null) => Promise<T>): Asked<T> {
  let turn = 0;
  const now: Asked<T> = {
    had: null, state: 'reading', why: '',
    async read() {
      const mine = ++turn; // one that is out may never answer
      now.state = 'reading';
      try {
        const got = await sayingWhenSlow(ask(now.had), () => { if (mine === turn) { now.state = 'slow'; changed(); } });
        if (mine !== turn) return;
        [now.had, now.state] = [got, 'known'];
      } catch (err) {
        if (mine !== turn) return;
        [now.state, now.why] = ['failed', why(err)];
        app.neo?.logError?.(`${who}: the ${what} did not load: ${err instanceof Error ? err.stack : String(err)}`);
      }
      changed();
    },
  };
  return now;
}

/** The line above the list, with "Try again" where something is wrong; nothing shows with no words. */
export function telling(list: HTMLElement, field: HTMLElement) {
  const tell = make('div', 'go-tell');
  const told = make('p', '', '', { role: 'status' });
  const again = make('button', '', t('Try again'), { type: 'button' });
  tell.append(told, again);
  list.before(tell);
  function say(text: string, { wrong, failed: alarm }: { wrong: boolean; failed: boolean }) {
    if (again.matches(':focus') && !wrong) field.focus({ preventScroll: true }); // the button goes
    again.hidden = !wrong;
    tell.hidden = !text;
    if (told.textContent === text) return;
    told.setAttribute('role', alarm ? 'alert' : 'status');
    told.textContent = text;
  }
  return { say, again };
}

const svg = (path: string) => `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const ICONS = {
  note: svg('<path d="M9.5 1.8H4.2v12.4h7.6V4.1z"/><path d="M9.3 2v2.4h2.4"/>'),
  book: svg('<path d="M12.8 11.2V1.8H4.6a1.4 1.4 0 0 0-1.4 1.4v9.6"/><path d="M12.8 11.2H4.6a1.5 1.5 0 0 0 0 3h8.2z"/>'),
  make: svg('<path d="M8 3v10M3 8h10"/>'),
};

export interface Drawn {
  kind: keyof typeof ICONS;
  name: string;
  /** [from, to) pairs of the name to underline. */
  ranges: readonly (readonly [number, number])[];
  under?: string;
  place: string;
}

/** One row of a list; `id` is that of its dialog's rows, which `index` completes. */
export function drawRow(id: string, { kind, name, ranges, under, place }: Drawn, index: number): HTMLElement {
  const el = make('div', `palette-row go-row go-${kind}`, '', { id: `${id}-row-${index}`, role: 'option', 'aria-selected': 'false' });
  const icon = make('span', 'go-icon');
  icon.innerHTML = ICONS[kind];
  const words = make('span', 'palette-words');
  let at = 0;
  for (const [from, to] of ranges) {
    words.append(name.slice(at, from), make('b', '', name.slice(from, to)));
    at = to;
  }
  words.append(name.slice(at));
  if (under) words.append(' ', make('small', '', under));
  el.append(icon, words, ' ', make('span', 'palette-place', place));
  return el;
}

/**
 * Gives a new note the keyboard: what is typed till it shows is kept and goes in it. One that
 * does not show puts the writer back where they were, and says why. `command` is what was asked
 * for, in its words, and `who` what the log calls it.
 */
export async function startTyped(
  { command, who, title, start, back }: { command: string; who: string; title: string; start(ahead: Ahead): Promise<void>; back(): void },
): Promise<void> {
  hush(['Enter']);
  const ahead = typeAhead(title || t('New note'));
  try {
    await sayingWhenSlow(start(ahead), () => { toast(t('The note is taking a while to show. What you type goes in it.')); });
  } catch (err) {
    if (ahead.waiting()) back();
    failed('a new note', command, err, who);
    const words = ahead.text().trim();
    if (words) toast(t('The note did not open: {why}. What you typed since is in no note: {words}', { why: why(err), words }));
  } finally {
    ahead.end();
  }
}
