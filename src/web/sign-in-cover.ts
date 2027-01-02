import { closeMenus, focused, hereNow, type Here } from '../palette/here.ts';
import type { Card } from './sign-in-card.ts';
import { TYPING_ENDS, type Now } from './sign-in-gate.ts';

// The cover over a whole page, and the page put back from under it as it was.
//
// - As-Another-Window (src/palette/over.ts): what had the focus hears it leave, and is still the active element, so a
//   field, a table's cell and a card being typed stay open, and no redraw drops them.
//   A menu goes, as it does for another window.
// - Nothing-Under-It: all but the card is inert and `visibility: hidden` (web/sign-in.css), which takes it from the
//   screen, a screen reader, a print, Tab and a browser's find, for what is drawn while the cover is up too. The title is
//   the app's name alone.
// - Deaf-Under-It: the page hears of no key, touch or Back while it is covered. What is pressed on the card is the card's.
// - Put-Back-Exactly: focus, caret, what was chosen, and how far each part was scrolled.

/** On `<html>`. The page's own markup has it from the start (tools/web-www.mjs), so nothing is seen before the answer. */
export const COVERED = 'signed-out';
/** A key that presses the card's button: Enter from a field too. */
const presses = ({ key, target }: KeyboardEvent) => key === 'Enter' || (key === ' ' && target instanceof HTMLButtonElement);

const HEARD = [
  'keydown', 'keyup', 'keypress', 'beforeinput', 'input', 'compositionstart', 'compositionupdate', 'compositionend', 'cut', 'copy', 'paste',
  'pointerdown', 'pointerup', 'pointermove', 'pointercancel', 'mousedown', 'mouseup', 'mousemove', 'click', 'dblclick', 'auxclick', 'contextmenu',
  'touchstart', 'touchmove', 'touchend', 'touchcancel', 'wheel', 'dragstart', 'dragover', 'drop', 'focus', 'blur', 'focusin', 'focusout', 'selectionchange',
];
/** Those a browser acts on by itself wherever they fall, and is not to, under the cover. */
const STOPPED = new Set(['beforeinput', 'cut', 'copy', 'paste', 'dragstart', 'drop', 'contextmenu']);

/** The dialog a page asks something in, as src/palette/over.ts knows one. */
const ASKS = '.modal-backdrop, [aria-modal="true"]';
const asking = () => [...document.querySelectorAll<HTMLElement>(ASKS)].filter((el) => el.checkVisibility());
const FIRST_STOP = 'input:not([type=hidden]), select, textarea, .m-ok, button, [tabindex="0"]';

interface Place { here: Here; dialogs: HTMLElement[]; scrolled: [el: Element, top: number, left: number][]; told: boolean }

/** As another window come in front: see above. */
function leaveIt(): Place {
  closeMenus();
  const scrolled: Place['scrolled'] = [];
  for (const el of document.querySelectorAll('*')) if (el.scrollTop || el.scrollLeft) scrolled.push([el, el.scrollTop, el.scrollLeft]);
  const here = hereNow();
  const { element } = here.spot;
  // a dialog of the palette's tells the page so already, and of the element under it
  const told = !Object.getOwnPropertyDescriptor(document, 'activeElement');
  if (told) Object.defineProperty(document, 'activeElement', { configurable: true, get: () => (element?.isConnected ? element : document.body) });
  const dialogs = asking();
  element?.blur();
  getSelection()?.removeAllRanges();
  for (const media of document.querySelectorAll<HTMLMediaElement>('audio, video')) media.pause();
  return { here, dialogs, scrolled, told };
}

function goBackTo({ here, dialogs, scrolled, told }: Place): void {
  if (told) Reflect.deleteProperty(document, 'activeElement');
  const asked = asking().find((el) => !dialogs.includes(el));
  if (asked) asked.querySelector<HTMLElement>(FIRST_STOP)?.focus({ preventScroll: true });
  else {
    here.back();
    // what was chosen in a text takes the keyboard to it, from a button too
    if (here.spot.element !== focused()) here.spot.element?.focus({ preventScroll: true });
  }
  for (const [el, top, left] of scrolled) el.scrollTo({ top, left, behavior: 'instant' });
}

/** Keeps the page's own title, and shows `name` in its place. */
function createTitle(name: string) {
  let own: string | null = null;
  const watch = new MutationObserver(() => {
    if (own === null || document.title === name) return;
    own = document.title;
    document.title = name;
  });
  return {
    hide() {
      if (own !== null) return;
      own = document.title;
      document.title = name;
      watch.observe(document.head, { subtree: true, childList: true, characterData: true });
    },
    show() {
      watch.disconnect();
      if (own !== null) document.title = own;
      own = null;
    },
  };
}

export interface Cover {
  /** What is typed in is left, so that it has said all it has to before the words are saved. */
  leave(): void;
  draw(now: Now): void;
}

export function createCover(card: Card, name: string): Cover {
  const root = document.documentElement;
  const title = createTitle(name);
  let up = false;
  /** The last key, or the cover coming up, while keys still come that are meant for the text. */
  let strayAt = -Infinity;
  let place: Place | null = null;
  let made: HTMLElement[] = [];
  let address = { state: null as unknown, href: '' };

  const inCard = (target: EventTarget | null) => target instanceof Node && card.box.contains(target);
  /** The writer types on, not having seen the cover: no key presses its button till none has come for a second. */
  function stray(event: KeyboardEvent): boolean {
    const at = performance.now();
    const typing = at - strayAt < TYPING_ENDS;
    strayAt = typing ? at : -Infinity;
    return presses(event) && (typing || event.repeat);
  }
  function heard(event: Event): void {
    if (!up || event.target === window) return; // the window's own focus and blur are as they ever are
    event.stopImmediatePropagation();
    if (event instanceof KeyboardEvent ? stray(event) : STOPPED.has(event.type) && !inCard(event.target)) event.preventDefault();
  }
  for (const type of HEARD) window.addEventListener(type, heard, { capture: true, passive: false });
  // Back, and an address typed by hand, would show another place once the cover is off
  for (const type of ['popstate', 'hashchange']) {
    window.addEventListener(type, (event) => {
      if (!up) return;
      event.stopImmediatePropagation();
      if (location.href !== address.href || history.state !== address.state) history.pushState(address.state, '', address.href);
    }, true);
  }

  function goUp(): void {
    if (up) return;
    up = true;
    strayAt = root.classList.contains(COVERED) ? -Infinity : performance.now(); // a page only now opened had nothing to type in
    address = { state: history.state, href: location.href };
    place ??= leaveIt();
    title.hide();
    made = [...document.body.children].filter((el): el is HTMLElement => el instanceof HTMLElement && !el.inert && el !== card.box);
    for (const el of made) el.inert = true;
    document.body.append(card.box);
    root.classList.add(COVERED);
  }
  function goDown(): void {
    if (!up) return;
    for (const el of made) el.inert = false;
    root.classList.remove(COVERED);
    up = false;
    card.box.remove();
    title.show();
    if (place) goBackTo(place);
    place = null;
  }

  return {
    leave() { place ??= leaveIt(); },
    draw(now) {
      if (now.at === 'open') return goDown();
      const first = !up;
      goUp();
      const was = card.at;
      card.draw(now);
      if (first || (was !== now.at && (was === 'looking' || now.at === 'not-added'))) card.focus();
    },
  };
}
