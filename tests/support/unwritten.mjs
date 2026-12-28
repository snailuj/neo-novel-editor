// Notes whose links lead nowhere, for the specs of the Not written yet list (src/hoard/wiki/not-written.ts).
import { note } from './notes-vault.mjs';

export const ACT = 'writing/Act Two.html';
export const WINTER = 'writing/Winter Ferry.html';
export const QUAY = 'lore/Low Quay.html';
export const TOLLS = 'lore/Ferry Tolls.html';
/** What a link to it becomes in one of the two notes in Writing, once it is pointed. */
export const leads = (words) => `<a href="../lore/Ferry%20Tolls.html">${words}</a>`;

export const LINKED = {
  [ACT]: note('Act Two', '<p>Nobody has settled what happens at [[The Drowned Fair|the drowned fair]], only that she gets there late.</p>\n<p>The letter from [[Harbor Master]] has to reach her before she pays the [[Ferry Toll]].</p>\n<p>Decide who signs the <a href="../lore/Kelp%20Treaty.html">treaty</a>.</p>'),
  [WINTER]: note('Winter Ferry', '<p>The usual [[Ferry Toll]] is dropped until spring.</p>\n<p>Noon is slack water only on some days, as [[tide-tables.pdf]] shows.</p>\n<p>It misses [[The Drowned Fair]].</p>'),
  [QUAY]: note('Low Quay', '<p>From here [[The Drowned Fair]] is out of sight, and [[Kelp Treaty]] is not spoken of.</p>'),
  [TOLLS]: note('Ferry Tolls', '<p>A coin each way, and two after dark.</p>'),
  'lore/Harbour Master.html': note('Harbour Master', '<p>He keeps the bell.</p>'),
};
/** What the list says of them, a name at a time: how much it is used, a sentence, what can be done, and where the sentence is. */
export const ENTRIES = [
  ['The Drowned Fair', 'Used in 3 notes', 'From here The Drowned Fair is out of sight, and Kelp Treaty is not spoken of.', ['Start this note'], 'From Low Quay'],
  ['Kelp Treaty', 'Used in 2 notes', 'From here The Drowned Fair is out of sight, and Kelp Treaty is not spoken of.', ['Start this note'], 'From Low Quay'],
  ['Ferry Toll', 'Used in 2 notes', 'The letter from Harbor Master has to reach her before she pays the Ferry Toll.', ['Point to Ferry Tolls in 2 notes'], 'From Act Two'],
  ['Harbor Master', 'Used in 1 note', 'The letter from Harbor Master has to reach her before she pays the Ferry Toll.', ['Point to Harbour Master'], 'From Act Two'],
  ['tide-tables.pdf', 'Used in 1 note', 'Noon is slack water only on some days, as tide-tables.pdf shows.', [], 'From Winter Ferry'],
];

/** `n` names with no note, a note using fifty of them each, for a list too long to draw at once. */
export const many = (n) => Object.fromEntries(Array.from({ length: Math.ceil(n / 50) }, (_, i) => [
  `lore/Ledger ${i + 1}.html`,
  note(`Ledger ${i + 1}`, Array.from({ length: Math.min(50, n - i * 50) }, (_, k) => `<p>Owed to [[Cousin ${i * 50 + k + 1}]].</p>`).join('\n')),
]));

export const LIST = '.hoard-unwritten';
export const TITLE = '.hoard-page-column .hoard-wiki-title';
/** The row of the Pages list that opens it. */
export const way = (page) => page.getByRole('button', { name: /^Not written yet/ });
export const entry = (page, name) => page.locator(`${LIST} li`, { has: page.locator('.hoard-unwritten-name', { hasText: new RegExp(`^${name}$`) }) });
export const entries = (page) => page.evaluate((list) => [...document.querySelectorAll(`${list} li`)].map((li) => {
  const text = (part) => li.querySelector(`.hoard-unwritten-${part}`)?.textContent ?? null;
  return [text('name'), text('used'), text('words'), [...li.querySelectorAll('button')].map((b) => b.textContent), text('from')];
}), LIST);
