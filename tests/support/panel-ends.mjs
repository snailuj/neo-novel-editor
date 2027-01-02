// Where what stands in the Notes screen's left panel begins and ends, at each width that the panel's
// edge gives it. The app and the browser's page share the rules, so they share the measure.

/** Asks for words that many notes hold, or for none, and waits for what comes of it. */
export async function searchFor(page, words) {
  const search = page.locator('#notes-section .hoard-search');
  await search.locator('.hoard-search-field').fill(words);
  if (words) await search.locator('.hoard-search-hit').nth(20).waitFor();
  else await search.locator('.hoard-search-hit').first().waitFor({ state: 'detached' });
}

/** The list, the tags, and Search without and then with more results than it has room for, each measured at every width. */
export async function everyEnd(page, press) {
  const got = {};
  const show = async (section, there) => {
    await press(page.locator(`#notes-tabs [data-section="${section}"]`));
    await page.locator(there).first().waitFor();
  };
  await show('', FIELD.list);
  got.list = await panelEnds(page);
  await show('tags', '.hoard-tags-row');
  got.tags = await panelEnds(page);
  await show('search', FIELD.search);
  for (const [place, words] of [['search', ''], ['results', 'lamp']]) {
    await searchFor(page, words);
    got[place] = await panelEnds(page);
  }
  return got;
}
const FIELD = { list: '.hoard-tree-filter-input', tags: '.hoard-tags-field', search: '.hoard-search-field', results: '.hoard-search-field' };

/** What is wrong with them, as sentences: the switch and the fields end 16px from the panel's end, the switch keeps 8px clear of NEO's name, and results change the width of no field. */
export function endFaults(got) {
  const faults = [];
  for (const [place, all] of Object.entries(got)) {
    all.forEach(({ width, ends, apart, whole, fields, results, scrolls }, i) => {
      const say = (fault) => faults.push(`${place} at ${width}: ${fault}`);
      for (const what of ['#places', FIELD[place]]) if (!(what in ends)) say(`${what} is not there to look at`);
      for (const [what, end] of Object.entries(ends)) if (end !== 16) say(`${what} ends ${end}px from the end`);
      if (apart < 8) say(`the switch is ${apart}px from NEO's name`);
      if (!whole) say('the switch is cut off');
      if (place !== 'results') return;
      const was = got.search[i];
      if (!results || !scrolls || was.results || was.scrolls) say('results did not bring the scrollbar');
      if (String(fields) !== String(was.fields)) say(`fields ${was.fields}px wide became ${fields}`);
    });
  }
  return faults;
}

/**
 * From the narrowest to the widest, by the keys of the edge, or as it stands where a screen has no
 * edge: how far each thing ends from the panel's own end, in pixels at Interface size 1, and the rest
 * that may not change.
 */
async function panelEnds(page) {
  const edge = page.locator('#notes-edge');
  if (!await edge.isVisible()) return [await page.evaluate(ends)];
  await edge.focus();
  await page.keyboard.press('Home');
  const all = [await page.evaluate(ends)];
  // right to left the list is on the right, and its edge goes the other way
  const wider = await edge.evaluate((el) => (getComputedStyle(el).direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight'));
  while (await edge.getAttribute('aria-valuenow') !== await edge.getAttribute('aria-valuemax')) {
    await page.keyboard.press(wider);
    all.push(await page.evaluate(ends));
  }
  return all;
}

// Runs in the page, so it may use nothing from outside itself.
function ends() {
  const panel = document.getElementById('notes-left');
  const zoom = panel.currentCSSZoom;
  const rtl = getComputedStyle(panel).direction === 'rtl';
  const at = panel.getBoundingClientRect();
  const end = at.right - at.left - parseFloat(getComputedStyle(panel).borderInlineEndWidth) * zoom;
  const box = (el) => {
    const { left, right, top, bottom } = el.getBoundingClientRect();
    return { from: rtl ? at.right - right : left - at.left, to: rtl ? at.right - left : right - at.left, top, bottom };
  };
  const shown = (selector) => [...panel.querySelectorAll(selector)].filter((el) => el.checkVisibility());
  const [name, places] = ['h1', '#places'].map((selector) => box(shown(selector)[0]));
  const section = document.getElementById('notes-section');
  return {
    width: Math.round(at.width / zoom),
    ends: Object.fromEntries(['#places', '.hoard-tree-filter-input', '.hoard-search-field', '.hoard-search-scope', '.hoard-tags-field', '.hoard-tags-sort']
      .flatMap((selector) => shown(selector).map((el) => [selector, Math.round((end - box(el).to) / zoom)]))),
    fields: shown('input, select').map((el) => Math.round(el.getBoundingClientRect().width / zoom)),
    /** The room between NEO's name and the switch, across or, where they have a line each, down. */
    apart: Math.round(Math.max(places.from - name.to, places.top - name.bottom) / zoom),
    lines: places.top > name.bottom ? 2 : 1,
    /** Nothing of the switch is out of the panel or cut off in it. */
    whole: places.from >= 0 && shown('#places button').every((el) => el.scrollWidth <= el.clientWidth && box(el).from >= places.from && box(el).to <= places.to),
    results: shown('.hoard-search-hit').length,
    scrolls: section.scrollHeight > section.clientHeight,
    /** What its scrollbar takes of the section's width. */
    bar: section.offsetWidth - section.clientWidth,
  };
}
