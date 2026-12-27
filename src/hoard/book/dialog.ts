// A window of hoard's over all of NEO, in NEO's own dialog classes, so it takes the page's look
// and the interface size. NEO dresses a dialog it finds without a role (app/startup.js); this one
// brings its own, because it holds the keyboard in and hands it back itself. While it is up NEO
// takes no menu command (data-alone, deafTo in app/print.js).

export const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

export const button = (className: string, text: string) => {
  const b = el('button', className, text);
  b.type = 'button';
  return b;
};

let ids = 0;
export const newId = () => `hoard-book-${++ids}`;

const FOCUSABLE = 'button, input:not(:disabled)';

export interface Dialog {
  box: HTMLElement;
  heading: HTMLElement;
  /** `back`: the keyboard goes back to where it was; false where something else has taken it. */
  close(back?: boolean): void;
  /** Held, it does not close: work that must not be left half way is under way. */
  hold(on: boolean): void;
  /** Whether a press outside closes it, as it does NEO's own: not once there is work in it to lose. */
  guard(on: boolean): void;
}

/**
 * It holds the keyboard from now on, and Esc closes it, but `box` is hidden until the caller has
 * something to show in it. `opener` had the keyboard; `otherwise` takes it when that has gone. `closed` is told once.
 */
export function openDialog(o: { title: string; opener: HTMLElement | null; otherwise: () => HTMLElement; closed: () => void }): Dialog {
  const backdrop = el('div', 'modal-backdrop hoard-book');
  backdrop.dataset['alone'] = '';
  // a press on the words of the dialog leaves the keyboard here, where Esc and Tab are heard
  backdrop.tabIndex = -1;
  const box = el('div', 'modal');
  box.hidden = true;
  const heading = el('h2', '', o.title);
  heading.id = newId();
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-labelledby', heading.id);
  box.append(heading);
  backdrop.append(box);
  let held = false;
  let guarded = false;
  // what NEO's own handler of a press outside reads (app/core.js)
  const stay = () => { backdrop.dataset['stay'] = held || guarded ? '1' : ''; };

  const close = (back = true) => {
    if (!backdrop.isConnected) return;
    backdrop.remove();
    o.closed();
    if (!back) return;
    const to = o.opener?.isConnected && o.opener !== document.body && o.opener.checkVisibility() ? o.opener : o.otherwise();
    to.focus({ preventScroll: true });
  };

  backdrop.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      if (!held) close();
      return;
    }
    if (e.key !== 'Tab') return;
    const stops = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((node) => !node.closest('[inert]') && node.checkVisibility());
    const [first, last] = [stops[0], stops.at(-1)];
    const here = document.activeElement;
    // with nothing to stop at, unseen or held, the keyboard stays where it is
    if (!first || (e.shiftKey ? here === first || here === backdrop : here === last)) {
      e.preventDefault();
      (e.shiftKey ? last : first)?.focus();
    }
  });
  document.body.append(backdrop);
  backdrop.focus({ preventScroll: true });
  return {
    box, heading, close,
    hold(on) {
      held = on;
      stay();
      // the keyboard is not left on what cannot be used meanwhile
      if (on && document.activeElement?.closest('[inert]')) backdrop.focus();
    },
    guard(on) { guarded = on; stay(); },
  };
}
