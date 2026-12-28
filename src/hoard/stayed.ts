// Whether the writer is still where they were as they asked for something. What is asked for can be
// long in coming, and by then the keyboard may be in other words: it is moved, or a list opened over
// it, only for a writer who has pressed nothing since. Each such place asks this, so that all go by
// one reading of "moved": any press of the pointer, and any key but Shift and its like.

interface Stand { mine: (e: Event) => boolean; here: boolean }

const stands = new Set<Stand>();
const HELD = /^(?:Shift|Control|Alt|Meta|AltGraph|CapsLock)$/;

function moved(e: Event) {
  if (HELD.test((e as KeyboardEvent).key ?? '')) return;
  for (const stand of stands) {
    if (stand.mine(e)) continue;
    stand.here = false;
    stands.delete(stand);
  }
}

/** Whether a press, by the pointer or by a key, is on a part of the page. */
export const pressOn = (part: Element | null, { target, type, key }: { target: EventTarget | null; type: string; key?: string }) =>
  !!part && target instanceof Node && part.contains(target) && (type === 'pointerdown' || key === 'Enter' || key === ' ');

/** From now on, whether the writer has stayed. `mine`: what is no going on, such as the same press again. */
export function stayed(mine: Stand['mine'] = () => false): () => boolean {
  const stand: Stand = { mine, here: true };
  stands.add(stand);
  // the same listener again is none
  for (const type of ['pointerdown', 'keydown']) window.addEventListener(type, moved, true);
  return () => stand.here;
}

/** A heading that only holds the keyboard, as one does once a note awaited is let go (rest, wiki/pane.ts): no letter goes anywhere there. */
const isIdle = ({ target, type }: Event) => type === 'keydown' && target instanceof Element && target.matches(':is(h1, h2, h3)[tabindex="-1"]');

/** From now on, whether the writer has gone on in nothing in a part of the page, wherever else they are by now. */
export const leftAlone = (part: Element) => stayed((e) => isIdle(e) || !(e.target instanceof Node && part.contains(e.target)));

/** Whether what has the keyboard takes the letters typed. */
export const isText = (el: Element | null) => el instanceof HTMLElement && (el.isContentEditable || el.matches('input, textarea, select'));

/**
 * From now on, whether the keyboard may go to a page asked for: from a writer who has pressed nothing
 * since, whose letters go nowhere, or who is in the page it comes in place of, shown in `own`. Asked
 * at the press, before anything is waited for.
 */
export function keysFree(own: Element): () => boolean {
  const here = stayed();
  return () => here() || !isText(document.activeElement) || own.contains(document.activeElement);
}
