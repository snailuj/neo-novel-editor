import { test, expect } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { contrast } from '../support/looks.mjs';
import { note } from '../support/notes-vault.mjs';
import { clickOn, dragOver, marked, pageBeside, pageFile } from '../support/pane-page.mjs';

// The four looks of a link in a note, as the app draws them: which words get which look is held by
// tests/unit/note-editor/link-looks.test.ts. This holds what the browser decides: that each look is
// a line of its own that can be seen, what a screen reader is told, where the arrow falls, and
// when a save changes a look. LOOK_SHOTS=<folder> takes the pictures, at twice the size.

const BY = 'author="Quill" date="2026-11-02T08:15:00Z"';
const NOTE = '.hoard-note-editor';
const QUAY = 'lore/Quay.html';
const LONG = 'The harbour was dug by hand in the winter that the salt road froze, and those who dug it were paid in lamp oil. '.repeat(3);
const LOOKS = {
  written: { link: '<a href="Harbour.html">the harbour</a>', words: 'the harbour', line: 'solid 1px', said: '' },
  started: { link: '<a href="Ferry%20Tolls.html">ferry tolls</a>', words: 'ferry tolls', line: 'dotted 2px', said: 'only started' },
  missing: { link: '[[Night Ferry]]', words: 'Night Ferry', line: 'dashed 1px', said: 'no note yet' },
  web: { link: '<a href="https://example.com/tides">the tide tables</a>', words: 'the tide tables', line: 'solid 1px', said: 'web page' },
};
const { written, started, missing, web } = Object.fromEntries(Object.entries(LOOKS).map(([name, { link }]) => [name, link]));
const ALL = `${written}, ${started}, ${missing} and ${web}`;
const BODY = `<p>From the wall you see ${ALL}.</p>
<p><b>In bold: ${ALL}.</b></p>
<table>
<thead><tr><th>${written}</th><th>${started}</th><th>${missing}</th><th>${web}</th></tr></thead>
<tbody><tr><td>${written}</td><td>${started}</td><td>${missing}</td><td>${web}</td></tr></tbody>
</table>
<p>To add {${BY}++${ALL}++}, and to take out {${BY}--${ALL}--}.</p>
<p>Marked {${BY}==${ALL}==}.</p>
<p>Talked of: ${ALL}, all four.</p>`;

/** NEO's page looks; the default is white paper in a dark room. */
const THEMES = {
  dark: () => {},
  light: () => { document.body.classList.remove('night'); document.body.classList.add('light'); },
  default: () => { document.body.classList.remove('night', 'light'); },
};

/** The quay note open, with a note that has something in it and one only started beside it. */
async function withQuay(body, run) {
  const extra = { 'lore/Harbour.html': note('Harbour', `<p>${LONG}</p>`), 'lore/Ferry Tolls.html': note('Ferry Tolls', '<p>Two coins, or a story.</p>'), [QUAY]: note('Quay', body) };
  const { fixture, page, library } = await pageBeside('<p data-block="b1">A page of NEO\'s own.</p>', { extra, tracked: false });
  try {
    await page.evaluate((id) => window.hoard.wiki.pane.open(id), QUAY);
    await expect(page.locator(`${NOTE} .cm-content`).first()).toBeVisible();
    await run({ page, library });
  } finally {
    await fixture.close();
  }
}

const drawn = (page, within = '') => page.locator(`${NOTE} ${within} .hne-link`);
const linesOf = (links) => links.evaluateAll((els) => els.map((el) => {
  const { textDecorationLine: line, textDecorationStyle: style, textDecorationThickness: size } = getComputedStyle(el);
  return `${line} ${style} ${size}`;
}));

test('each look has a line of its own, in the text, in bold and in a table, and all of it stands out from the paper', async () => {
  await withQuay(BODY, async ({ page }) => {
    await expect(drawn(page, 'thead')).toHaveCount(4);
    await expect(drawn(page, 'thead').nth(1)).toHaveClass(/hne-link-started/);
    for (const [theme, turn] of Object.entries(THEMES)) {
      await page.evaluate(turn);
      for (const [look, { words, line }] of Object.entries(LOOKS)) {
        // one in the text, one in bold, two in the table, and two suggested; the marked and talked of are here too
        expect(await linesOf(drawn(page).filter({ hasText: words })), `${theme}, ${look}`).toEqual(Array(8).fill(`underline ${line}`));
      }
      const { faint, seen } = await contrast(page, NOTE);
      expect(faint, theme).toEqual([]);
      expect(seen).toBeGreaterThan(32);
    }
  });
});

test('a screen reader hears a link by its words, and then what it leads to where that is not a note with something in it', async () => {
  await withQuay(BODY, async ({ page }) => {
    await expect(drawn(page, 'thead').nth(1)).toHaveClass(/hne-link-started/);
    const cdp = await page.context().newCDPSession(page);
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    const said = nodes.filter((n) => !n.ignored && n.role?.value === 'link').map((n) => [n.name.value, n.description?.value ?? '']);
    for (const { words, said: rest } of Object.values(LOOKS)) {
      const heard = said.filter(([name]) => name === words);
      expect(heard, words).toEqual(Array(8).fill([words, rest]));
      for (const el of await drawn(page).filter({ hasText: words }).all()) expect(await el.getAttribute('title') ?? '').toBe(rest);
    }
  });
});

test('the arrow after a link to a web page stays with the word before it, wherever the line breaks', async () => {
  const to = (words) => `<a href="https://example.com/">${words}</a>`;
  await withQuay(`<p>See ${to('the tide tables')} here.</p>\n<p>See ${to('the tide<br>tables')} here.</p>\n<p>See ${to('the tide tables ')} here.</p>\n<p>${to('Tidetables'.repeat(8))}</p>\n<table><tr><td>See ${to('the tide tables')} here.</td></tr></table>`, async ({ page }) => {
    const arrows = page.locator(`${NOTE} .hne-link-arrow`);
    await expect(arrows).toHaveCount(5);
    const breaks = new Set();
    for (let width = 90; width < 260; width += 3) {
      await page.locator(NOTE).evaluate((el, width) => { el.style.inlineSize = `${width}px`; }, width);
      const places = await arrows.evaluateAll((els) => els.map((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const letters = [...range.getClientRects()].filter((r) => r.width).at(-1);
        const all = [...el.getClientRects()].at(-1);
        return { alone: Math.abs(all.top - letters.top) > 2, room: Math.round(all.right - letters.right), top: Math.round(letters.top) };
      }));
      for (const [i, { alone, room }] of places.entries()) {
        expect(alone, `${width} px, link ${i}`).toBe(false);
        expect(room, `${width} px, link ${i}`).toBeGreaterThan(8);
      }
      breaks.add(String(places.map((p) => p.top)));
    }
    expect(breaks.size).toBeGreaterThan(5);
  });
});

test('beside a suggestion, a comment or a highlight a link keeps its own line in sight, and its words can be read', async () => {
  await withQuay(BODY, async ({ page }) => {
    await expect(drawn(page, 'ins')).toHaveCount(4);
    // the line of the suggestion stands clear under the link's own
    const gaps = await drawn(page, 'ins').evaluateAll((els) => els.map((el) => parseFloat(getComputedStyle(el.closest('ins')).textUnderlineOffset) - parseFloat(getComputedStyle(el).textUnderlineOffset)));
    for (const gap of gaps) expect(gap).toBeGreaterThan(3);
    for (const kept of ['hoard-pane-suggestion', 'hoard-pane-insertion']) {
      const below = await drawn(page).first().evaluate((el, kept) => parseFloat(getComputedStyle(el, `::highlight(${kept})`).textUnderlineOffset) - parseFloat(getComputedStyle(el).textUnderlineOffset), kept);
      expect(below, kept).toBeGreaterThan(3);
    }
    await dragOver(page, 'Talked of: the harbour, ferry tolls, Night Ferry and the tide tables, all four');
    await page.getByRole('button', { name: 'Comment on selection' }).click();
    await page.keyboard.type('Which?');
    await page.keyboard.press('Control+Enter');
    await expect.poll(() => marked(page, 'hoard-pane-comment')).toHaveLength(1);
    const talked = page.locator(`${NOTE} .cm-line`, { hasText: 'Talked of' });
    for (const [theme, turn] of Object.entries(THEMES)) {
      await page.evaluate(turn);
      const plain = await talked.evaluate((el) => getComputedStyle(el).color);
      for (const name of ['hoard-pane-comment', 'hoard-pane-highlight', 'hoard-pane-flagged', 'hoard-wiki-found']) {
        const inks = await talked.locator('.hne-link').evaluateAll((els, name) => els.map((el) => getComputedStyle(el, `::highlight(${name})`).color), name);
        expect(inks, `${theme}, ${name}`).toEqual(Array(4).fill(plain));
      }
      expect(await drawn(page, 'mark').evaluateAll((els) => els.map((el) => getComputedStyle(el).color)), theme).toEqual(Array(4).fill(plain));
    }
  });
});

test('on the colour of a plain <mark> a link has the colour of its words there, and its line does not stand below the colour', async () => {
  await withQuay(`<p>Here.</p>\n<div><mark>Marked ${ALL}.</mark></div>`, async ({ page }) => {
    await expect(drawn(page, 'mark')).toHaveCount(4);
    const found = await drawn(page, 'mark').evaluateAll((els) => els.map((el) => {
      const [{ color, textUnderlineOffset, textDecorationThickness, font }, mark] = [getComputedStyle(el), el.closest('mark')];
      const pen = document.createElement('canvas').getContext('2d');
      pen.font = font;
      // the colour goes as far down as the font does, which the browser rounds to a pixel
      return [color === getComputedStyle(mark).color, parseFloat(textUnderlineOffset) + parseFloat(textDecorationThickness) <= pen.measureText('x').fontBoundingBoxDescent + 0.5];
    }));
    expect(found).toEqual(Array(4).fill([true, true]));
  });
});

test('the save that takes a note past 40 words, and the one that takes it back, change the look of the links to it', async () => {
  await withQuay('<p>On <a href="Quay.html">this quay</a>.</p>\n<table><tr><td>[[Quay]]</td></tr></table>\n<p>Here</p>', async ({ page, library }) => {
    const links = async () => drawn(page).evaluateAll((els) => els.map((el) => el.classList.contains('hne-link-started')));
    await expect.poll(links).toEqual([true, true]);
    // five words are there, the title apart
    await clickOn(page, 'Here');
    await page.keyboard.press('End');
    const typed = Array.from({ length: 34 }, (_, i) => `w${i}`).join(' ');
    await page.keyboard.type(` ${typed}`);
    await expect.poll(() => pageFile(library, QUAY)).toContain(typed);
    expect(await links()).toEqual([true, true]);
    await page.keyboard.type(' last');
    await expect.poll(links).toEqual([false, false]);
    for (let i = 0; i < ' last'.length; i++) await page.keyboard.press('Backspace');
    await expect.poll(links).toEqual([true, true]);
    await expect.poll(() => pageFile(library, QUAY)).toContain(`<p>Here ${typed}</p>`);
  });
});

const shots = process.env.LOOK_SHOTS;
test('the pictures', async () => {
  test.skip(!shots, 'LOOK_SHOTS names no folder');
  mkdirSync(shots, { recursive: true });
  await withQuay(BODY, async ({ page }) => {
    await expect(drawn(page, 'thead').nth(1)).toHaveClass(/hne-link-started/);
    await dragOver(page, 'Talked of: the harbour, ferry tolls, Night Ferry and the tide tables, all four');
    await page.getByRole('button', { name: 'Comment on selection' }).click();
    await page.keyboard.type('Which of them?');
    await page.keyboard.press('Control+Enter');
    await expect.poll(() => marked(page, 'hoard-pane-comment')).toHaveLength(1);
    const cdp = await page.context().newCDPSession(page);
    const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    await cdp.send('Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: 2, mobile: false });
    // out of the words talked of, whose card would be the one the writer is at
    await page.evaluate(() => { document.querySelector('.hoard-col-scroll').scrollTop = 0; });
    await clickOn(page, 'From the wall');
    await expect.poll(() => marked(page, 'hoard-pane-active')).toHaveLength(0);
    await page.evaluate(() => { document.activeElement.blur(); });
    for (const [theme, turn] of Object.entries(THEMES)) {
      await page.evaluate(turn);
      const { x, y, width } = await page.locator('.hoard-page-column').boundingBox();
      const note = await page.locator(NOTE).boundingBox();
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { x, y, width, height: note.y + note.height + 16 - y, scale: 1 } });
      writeFileSync(path.join(shots, `looks-${theme}.png`), Buffer.from(data, 'base64'));
    }
  });
});
