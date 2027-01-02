import { hereNow, type Here } from '../palette/here.ts';
import type { Card } from './sign-in-card.ts';
import type { Now } from './sign-in-gate.ts';

// The cover over a whole page, and the page put back from under it as it was.
//
// - As-Another-Window (src/palette/over.ts): what had the focus hears it leave, and is still the active element, so a
//   field, a table's cell and a card being typed stay open, and no redraw drops them.
// - Nothing-Under-It: all but the card is inert and `visibility: hidden` (web/sign-in.css), which takes it from the
//   screen, a screen reader, a print, Tab and a browser's find, for what is drawn while the cover is up too. The title is
//   the app's name alone.
// - Deaf-Under-It: the page hears of no key, touch or Back while it is covered. What is pressed on the card is the card's.
// - Put-Back-Exactly: focus, caret, what was chosen, and how far each part was scrolled.

/** On `<html>`. The page's own markup has it from the start (tools/web-www.mjs), so nothing is seen before the answer. */
export const COVERED = 'signed-out';
/** A quick answer needs no words about waiting for it. */
const SAY_AFTER = 700;
/** A key that was meant for the text as the cover came up presses no button. */
const STRAY_MS = 600;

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
  else here.back();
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
  let upAt = 0;
  let place: Place | null = null;
  let made: HTMLElement[] = [];
  let address = { state: null as unknown, href: '' };

  const inCard = (target: EventTarget | null) => target instanceof Node && card.box.contains(target);
  function heard(event: Event): void {
    if (!up || event.target === window) return; // the window's own focus and blur are as they ever are
    event.stopImmediatePropagation();
    const mine = inCard(event.target);
    if (!mine && STOPPED.has(event.type)) event.preventDefault();
    if (mine && event instanceof KeyboardEvent && event.type !== 'keyup' && (event.repeat || performance.now() - upAt < STRAY_MS)) event.preventDefault();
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
    upAt = performance.now();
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

  let say: ReturnType<typeof setTimeout> | undefined;
  return {
    leave() { place ??= leaveIt(); },
    draw(now) {
      clearTimeout(say);
      if (now.at === 'open') return goDown();
      const first = !up;
      goUp();
      card.box.classList.toggle('sign-in-hushed', now.at === 'looking');
      if (now.at === 'looking') say = setTimeout(() => { card.box.classList.remove('sign-in-hushed'); }, SAY_AFTER);
      const was = card.box.dataset.at;
      card.draw(now);
      card.box.dataset.at = now.at;
      if (first || (was !== now.at && (was === 'looking' || now.at === 'not-added'))) card.focus();
    },
  };
}
