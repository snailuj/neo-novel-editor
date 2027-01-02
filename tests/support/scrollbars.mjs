// Whether the pointer reaches every scrollbar on the screen. Something laid over one shows nothing
// of it: the only sign is a drag that does something else.
//
// A scrollbar counts when it is a classic one, which takes room, its scroller has something to
// scroll, and it shows. One wholly behind a modal dialog does not count, and of one that an outer
// scroller cuts off, only the part in sight does.

/**
 * What is wrong, as sentences: a scrollbar that something lies over, and each `expected` selector
 * with no scrollbar to look at, so a screen that did not get there cannot pass.
 *
 * `ends` is what a case knows of and excuses at an end of a scrollbar: `{ scroller, by, first }`
 * or `{ scroller, by, last }`, where `by` lies over that many pixels at the start or the end of the
 * scrollbar of `scroller`, and no more.
 */
export const scrollbarFaults = (page, expected = [], ends = []) => page.evaluate(scan, { expected, ends });

// Runs in the page, so it may use nothing from outside itself.
function scan({ expected, ends }) {
  const name = (el) => (el.id ? `#${el.id}` : [el.localName, ...[...el.classList].filter((c) => c !== 'show-scrollbar')].join('.'));
  const modalOf = (el) => el?.closest('dialog:modal, [aria-modal="true"], .modal-backdrop');
  /** What of the window the scrollers and clippers around it leave it to be seen in. */
  const inSight = (el) => {
    let box = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    let position = getComputedStyle(el).position;
    for (let at = el.parentElement; at && position !== 'fixed'; at = at.parentElement) {
      const style = getComputedStyle(at);
      if (position === 'absolute' && style.position === 'static') continue;
      position = style.position;
      if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
      const r = at.getBoundingClientRect();
      box = { left: Math.max(box.left, r.left), top: Math.max(box.top, r.top), right: Math.min(box.right, r.right), bottom: Math.min(box.bottom, r.bottom) };
    }
    return box;
  };
  // Only pixels wholly between the two: the hit test of a pixel that is partly outside a scrollbar
  // can find what only touches it, which covers none of it.
  /** The whole pixels from one place to another, every `step`th and the last. */
  const pixels = (from, to, step = 1) => {
    const first = Math.ceil(from - 0.01);
    const last = Math.floor(to + 0.01) - 1;
    const all = [];
    for (let p = first; p < last; p += step) all.push(p);
    if (last >= first) all.push(last);
    return all;
  };

  /** The tracks of an element's scrollbars, in the window's pixels. */
  const tracks = (el) => {
    const style = getComputedStyle(el);
    const scrolls = (overflow, all, shown) => /auto|scroll/.test(overflow) && all > shown;
    const y = scrolls(style.overflowY, el.scrollHeight, el.clientHeight);
    const x = scrolls(style.overflowX, el.scrollWidth, el.clientWidth);
    if (!(x || y) || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return [];
    const zoom = el.currentCSSZoom;
    const border = (side) => parseFloat(style[`border${side}Width`]);
    const wide = el.offsetWidth - el.clientWidth - border('Left') - border('Right');
    const tall = el.offsetHeight - el.clientHeight - border('Top') - border('Bottom');
    const r = el.getBoundingClientRect();
    // on the left where the scroller reads right to left
    const onLeft = el.clientLeft - border('Left') >= 2;
    // under 2px is the rounding of the sizes, not a scrollbar
    const beside = wide >= 2 ? wide : 0;
    const under = tall >= 2 ? tall : 0;
    // the ends of each track come from the box, since clientWidth and clientHeight are rounded
    const inner = (side, bar = 0) => (border(side) + bar) * zoom;
    const found = [];
    if (y && beside) {
      const left = onLeft ? r.left + inner('Left') : r.right - inner('Right', beside);
      const end = r.bottom - inner('Bottom', under);
      const start = r.top + inner('Top');
      found.push({ side: onLeft ? 'left' : 'right', start, end, across: pixels(left, left + beside * zoom), along: pixels(start, end, 4), point: (a, l) => [a, l] });
    }
    if (x && under) {
      const top = r.bottom - inner('Bottom', under);
      const end = r.right - inner('Right', onLeft ? 0 : beside);
      const start = r.left + inner('Left', onLeft ? beside : 0);
      found.push({ side: 'bottom', start, end, across: pixels(top, top + under * zoom), along: pixels(start, end, 4), point: (a, l) => [l, a] });
    }
    return found;
  };

  /** Whether a case excuses what lies at a pixel `into` the track, `short` of its end. */
  const excused = (el, { hit, into, short }) => ends.some((end) => el.matches(end.scroller) && hit?.closest(end.by) && (into < end.first || short <= end.last + 1));

  const faults = [];
  const seen = [];
  for (const el of document.querySelectorAll('*')) {
    if (!(el instanceof HTMLElement)) continue;
    const bars = tracks(el);
    if (!bars.length) continue;
    const box = inSight(el);
    for (const { side, start, end, across, along, point } of bars) {
      const hits = across.flatMap((a) => along.map((l) => ({ at: point(a, l), into: l - start, short: end - l })))
        .filter(({ at: [x, y] }) => x >= box.left && x < box.right && y >= box.top && y < box.bottom)
        .map(({ at: [x, y], into, short }) => ({ hit: document.elementFromPoint(x, y), into, short }));
      const behind = ({ hit }) => modalOf(hit) && !modalOf(hit).contains(el);
      if (!hits.length || hits.every(behind)) continue;
      seen.push(el);
      const over = new Set(hits.filter((found) => found.hit !== el && !excused(el, found)).map(({ hit }) => (hit ? name(hit) : 'nothing')));
      for (const by of over) faults.push(`${name(el)}: the ${side} scrollbar is covered by ${by}`);
    }
  }
  for (const selector of expected) {
    if (!seen.some((el) => el.matches(selector))) faults.push(`${selector}: no scrollbar to look at`);
  }
  return faults;
}

// ---- the list's side of the Notes screen ----

/** Its screens that scroll: each one's scroller, and how it is gone to. */
export const NOTES_SCREENS = [
  { name: 'Notes', scroller: '#notes-list .hoard-tree-body', async show() {} },
  {
    name: 'Search', scroller: '#notes-section',
    async show(page) {
      await page.locator('#hoard-search-field').fill('shoal');
      await page.locator('#notes-section .hoard-search-hit').nth(20).waitFor();
    },
  },
  { name: 'Ripple', scroller: '#notes-section', async show(page) { await page.locator('#notes-section .hoard-typed-note').nth(20).waitFor(); } },
];

/** Goes to one by the bar at the foot, scrolled to its start. */
export async function showNotesScreen(page, screen) {
  await page.locator('#notes-tabs').getByRole('button', { name: screen.name, exact: true }).click();
  await screen.show(page);
  await toStart(page, screen.scroller);
}

// A drag of a thumb can still move its scroller after the mouse is up, so the start is waited for.
export const toStart = (page, scroller) => page.locator(scroller).evaluate(async (el) => {
  for (let still = 0; still < 5; still += 1) {
    if (el.scrollTop) [el.scrollTop, still] = [0, 0];
    await new Promise(requestAnimationFrame);
  }
});

const scrolledAndWide = (page, scroller) => page.evaluate((scroller) => ({
  scrolled: document.querySelector(scroller).scrollTop,
  list: document.getElementById('notes-left').getBoundingClientRect().width,
}), scroller);

async function drag(page, from, by) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + by.x, from.y + by.y, { steps: 6 });
  await page.mouse.up();
}

/**
 * With a real mouse: the thumb, taken by its first pixel across and then its last, is dragged down;
 * then the strip, by each of its own, is dragged towards the note. What each drag did is returned.
 */
export async function mouseOnEdge(page, scroller, { rtl = false } = {}) {
  const bar = await page.locator(scroller).evaluate((el, rtl) => {
    const r = el.getBoundingClientRect();
    const wide = el.offsetWidth - el.clientWidth;
    const left = rtl ? r.left : r.right - wide;
    return { first: Math.ceil(left), last: Math.floor(left + wide) - 1, top: r.top };
  }, rtl);
  const strip = await page.locator('#notes-edge').boundingBox();
  const done = [];
  for (const x of [bar.first, bar.last]) {
    await toStart(page, scroller);
    await drag(page, { x, y: bar.top + 20 }, { x: 0, y: 200 });
    const after = await scrolledAndWide(page, scroller);
    done.push({ on: 'scrollbar', x, scrolled: after.scrolled > 0, list: after.list });
    // a drag that took the strip instead leaves the list another width
    await page.locator('#notes-edge').focus();
    await page.keyboard.press('Enter');
  }
  for (const x of [Math.ceil(strip.x), Math.floor(strip.x + strip.width) - 1]) {
    await toStart(page, scroller);
    await drag(page, { x, y: strip.y + strip.height / 2 }, { x: rtl ? -60 : 60, y: 0 });
    const after = await scrolledAndWide(page, scroller);
    done.push({ on: 'strip', x, scrolled: after.scrolled > 0, list: after.list });
    await page.locator('#notes-edge').focus();
    await page.keyboard.press('Enter');
  }
  return done;
}

/** What `mouseOnEdge` returns where the thumb scrolls and the strip resizes, from the usual width. */
export const rightly = (done) => done.map(({ on, x }) => (on === 'scrollbar'
  ? { on, x, scrolled: true, list: 344 }
  : { on, x, scrolled: false, list: 404 }));
