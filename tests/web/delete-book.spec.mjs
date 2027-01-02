// Rule: a book the writer deletes in the browser leaves every shelf and its words are kept, whole,
// under Deleted Books and in the clone's history, whatever folder list the server was given.
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { note, vault } from './support.mjs';

const WORDS = { c1: '<p>The lamps were lit before the ferry came.</p>', c2: '<p>Nobody on the quay would say who lit them.</p>' };
const BOOK = {
  'library.json': JSON.stringify({ firstRunDone: true, authorName: 'Wren Ashby', penNames: [], pageTheme: 'night', hintShown: true, shelves: [{ id: 'shelf-1', name: 'Shelf', bookIds: ['book-tide-1'] }] }),
  'book-tide-1/book.json': JSON.stringify({ id: 'book-tide-1', title: 'The Tide', author: 'Wren Ashby', chapterOrder: ['c1', 'c2'], wordCount: 18, created: '2026-01-01T00:00:00.000Z', modified: '2026-01-01T00:00:00.000Z' }),
  'book-tide-1/chapters/c1.html': WORDS.c1,
  'book-tide-1/chapters/c2.html': WORDS.c2,
  'lore/Lamp Harbour.html': note('Lamp Harbour', '<p>A harbour of lamps.</p>'),
};

const books = (page) => page.locator('#places [data-place=books]').tap();
const under = (v, dir) => (fs.existsSync(path.join(v.repo, dir)) ? fs.readdirSync(path.join(v.repo, dir), { recursive: true }).sort() : []);

test('a book deleted on a phone is moved, whole, to Deleted Books on a vault, and leaves the other phone’s shelf', async () => {
  const v = await vault(BOOK);
  try {
    const first = await v.phone();
    const other = await v.phone();
    await books(other.page);
    await expect(other.page.locator('.book')).toHaveCount(1);
    await books(first.page);
    await first.page.locator('.book').dispatchEvent('contextmenu');
    await first.page.getByRole('button', { name: /^Delete book/ }).tap();
    await expect(first.page.locator('.book')).toHaveCount(0);
    expect(under(v, 'book-tide-1').filter((p) => p.endsWith('.html') || p.endsWith('.json'))).toEqual([]);
    for (const [ch, words] of Object.entries(WORDS)) expect(v.read(`Deleted Books/book-tide-1/chapters/${ch}.html`)).toBe(words);
    expect(JSON.parse(v.read('Deleted Books/book-tide-1/book.json')).title).toBe('The Tide');
    await other.page.reload();
    await books(other.page);
    await expect(other.page.locator('.book')).toHaveCount(0);
    expect(first.errors).toEqual([]);
    expect(other.errors).toEqual([]);
  } finally {
    await v.close();
  }
});
