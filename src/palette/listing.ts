// What the palette's lists of names have in common, "Go to a note or book" (go-to.ts) and the
// chooser (choose.ts): a list read while the dialog is up, and the line that says how the read goes,
// with "Try again".
import { t, why } from '../hoard/say.ts';
import { sayingWhenSlow } from '../hoard/slow.ts';
import { make } from './make.ts';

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
