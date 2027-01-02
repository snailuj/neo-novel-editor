/**
 * Scrolls what now is `from` down the window back to where it was, `to`. A place in the window is measured
 * in its pixels, and a scroll in the scroller's own, which the Interface size makes larger.
 */
export function bringBack(scroller: Element, from: number, to: number): void {
  scroller.scrollTop += (from - to) / (scroller.currentCSSZoom ?? 1);
}
