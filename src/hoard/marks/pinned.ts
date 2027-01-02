// What the writer at a long note must see, though its place is out of sight below the text: the
// card of the words they are at, whole and with its controls, and what NEO has just said. Each
// stands over the foot of the column while its own place is below, and goes back there as that
// comes into view, so choosing words shows what is said of them without leaving the text. What a
// choice made there leaves behind it, such as a line with Undo, stands there after it.

/** `scroller`: what the text and the cards scroll in. `moved`: it now stands over the text, or no longer does. */
export function startPinned(scroller: () => HTMLElement | null, moved: () => void) {
  let shown: HTMLElement | null = null;
  // keeps its place while it stands over the text
  const place = document.createElement('div');
  let watch: IntersectionObserver | null = null;

  const isOver = () => !!shown?.classList.contains('hoard-pinned');
  function pin(on: boolean) {
    if (!shown || isOver() === on) return;
    place.style.blockSize = on ? `${shown.offsetHeight}px` : '0';
    shown.classList.toggle('hoard-pinned', on);
    moved();
  }

  function release() {
    watch?.disconnect();
    pin(false);
    shown = null;
    place.remove();
  }

  const isBelow = (at: DOMRect, root: { bottom: number } | null) => !!root && at.top >= root.bottom;

  return {
    /** Now this, or nothing. A card drawn again is a new one. */
    set(next: HTMLElement | null) {
      if (next && next === shown && place.nextSibling === next) return;
      release();
      const root = scroller();
      if (!next || !root) return;
      shown = next;
      next.before(place);
      place.style.blockSize = '0';
      // at once, so that nothing scrolls to where it would have been
      pin(isBelow(place.getBoundingClientRect(), root.getBoundingClientRect()));
      watch = new IntersectionObserver((entries) => {
        const { boundingClientRect: at, rootBounds, isIntersecting } = entries.at(-1)!;
        pin(!isIntersecting && isBelow(at, rootBounds));
      }, { root });
      watch.observe(place);
    },
    /** What stands over the text now. */
    over: () => (isOver() ? shown : null),
  };
}
