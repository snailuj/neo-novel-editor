// What the app says of a note's saving (wiki/save-line.ts), its words and its times.
// The rules: it says "Saved" only of a note whose file holds just what is on the screen, whatever
// else is true of it; and the time it gives reads true on any later day.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lostLines, savedAt, saveState, shownAs, stillOut, type Facts } from '../../src/hoard/wiki/save-line.ts';

const REST: Facts = { conflict: false, gone: false, begun: false, waits: false, same: true, failed: false, offline: false, slow: false, saved: true };

test('"Saved" is said only while the file holds what is on the screen, of every case there is', () => {
  const keys = Object.keys(REST) as (keyof Facts)[];
  const seen = new Set<string>();
  for (let n = 0; n < 2 ** keys.length; n++) {
    const facts = Object.fromEntries(keys.map((key, i) => [key, !!(n & (2 ** i))])) as unknown as Facts;
    const state = saveState(facts);
    seen.add(state);
    if (state === 'saved') assert.ok(facts.same && facts.saved && !facts.waits && !facts.conflict && !facts.gone, JSON.stringify(facts));
    if (state === '') assert.ok(!facts.conflict && !facts.gone && !(facts.waits && (facts.failed || facts.offline)), JSON.stringify(facts));
  }
  assert.deepEqual([...seen].sort(), ['', 'choose', 'editing', 'failed', 'gone', 'offline', 'saved', 'saving']);
});

test('each thing that can be true of a note has its own state', () => {
  const state = (change: Partial<Facts>) => saveState({ ...REST, ...change });
  const typed = { same: false, waits: true };
  assert.equal(state({}), 'saved');
  assert.equal(state({ saved: false }), '', 'a note opened and left as it was');
  assert.equal(state({ offline: true }), 'saved', 'nothing waits for the connection');
  assert.equal(state(typed), 'editing');
  assert.equal(state({ ...typed, slow: true }), 'saving');
  assert.equal(state({ ...typed, failed: true }), 'failed');
  assert.equal(state({ ...typed, failed: true, offline: true }), 'offline');
  assert.equal(state({ ...typed, conflict: true, offline: true }), 'choose');
  assert.equal(state({ gone: true }), 'gone');
  assert.equal(state({ ...typed, begun: true }), '', 'the line above it says that it is being made');
  assert.equal(state({ ...typed, begun: true, failed: true }), 'failed');
});

test('the time is the writer\'s own, with the day once it is another', () => {
  const at = new Date(2031, 2, 14, 14, 5).getTime();
  const on = (day: number, hour: number, locale: string) => savedAt(at, new Date(2031, 2, day, hour).getTime(), locale).replace(/\s/g, ' ');
  assert.equal(on(14, 23, 'en-GB'), 'Saved 14:05');
  assert.equal(on(14, 23, 'en-US'), 'Saved 2:05 PM');
  assert.equal(on(15, 0, 'en-GB'), 'Saved yesterday 14:05');
  assert.equal(on(16, 0, 'en-GB'), 'Saved 14 Mar 14:05');
  assert.equal(savedAt(at, new Date(2032, 2, 14, 15).getTime(), 'en-GB'), 'Saved 14 Mar 2031 14:05');
});

test('a text not chosen leaves the lines that the other has not, each as often as it is missing', () => {
  const won = '<body>\n<h1>Quay</h1>\n<p>Low tide.</p>\n<p>Bell.</p>\n</body>\n';
  const lost = '<body>\n<h1>Quay</h1>\n<p>High <b>tide</b>.</p>\n<p>Bell.</p>\n<p>Bell.</p>\n<ul><li>Rope &amp; tar</li></ul>\n</body>\n';
  const lines = lostLines(won, lost);
  assert.deepEqual(lines, [{ text: 'High tide.', of: 1, out: true }, { text: 'Bell.', of: 2, out: true }, { text: 'Rope & tar', of: 1, out: true }]);
  assert.deepEqual(stillOut(won, lines), lines);
  assert.deepEqual(stillOut(won.replace('</body>', '<p>Bell.</p>\n<p>High tide</p>\n</body>'), lines).map(({ text }) => text), ['High tide.', 'Rope & tar'], 'nearly the same line is not that line');
  assert.deepEqual(stillOut(lost, lines), []);
  assert.deepEqual(lostLines(won, won.replace('<p>Bell.</p>', '<p><img src="bell.png"></p>')).map(({ text }) => text), ['<p><img src="bell.png"></p>'], 'a picture has no words, and is said as its HTML');
});

test('a line that reads the same but differs in its HTML is left out as its HTML, until that very HTML is there, counted', () => {
  const plain = '<body>\n<h1>Quay</h1>\n<p>Low tide.</p>\n<p>Low tide.</p>\n</body>\n';
  for (const line of ['<p>Low <b>tide</b>.</p>', '<p class="late">Low tide.</p>', '<p><a href="Tide.html">Low tide.</a></p>', '<h2>Low tide.</h2>']) {
    const other = plain.replace('<p>Low tide.</p>', line);
    const lines = lostLines(plain, other);
    assert.deepEqual(lines, [{ text: 'Low tide.', html: line, of: 1, out: true }], line);
    assert.deepEqual(stillOut(plain, lines), lines, line);
    assert.deepEqual(stillOut(other, lines), [], line);
    const twice = plain.replaceAll('<p>Low tide.</p>', line);
    assert.equal(stillOut(other, lostLines(plain, twice)).length, 2, 'one there is not two');
    assert.deepEqual(stillOut(twice, lostLines(plain, twice)), []);
  }
  assert.deepEqual(lostLines('<p>Low.</p>', '<p>Low <b>tide</b>.</p>'), [{ text: 'Low tide.', of: 1, out: true }], 'where the words differ they are what is said');
});

test('a property left out is said in plain words, and the day the app keeps itself is never among the lines', () => {
  const note = (head: string, words = 'Low tide.') => `<title>Quay</title>\n${head}\n<body>\n<p>${words}</p>\n</body>\n`;
  const shown = (won: string, lost: string) => lostLines(won, lost).map(shownAs);
  const day = (value: string) => `<meta name="modified" content="${value}">`;
  assert.deepEqual(shown(note(day('2031-03-14')), note(day('2031-03-15'), 'High tide.')), ['High tide.']);
  assert.deepEqual(shown(note(''), note("<META content='2031-03-15' name='modified'>")), [], 'however it is written');
  const head = ['<meta name="draft_status" content="revised">', '<link rel="topic" href="The%20old%20wall.html">', '<meta name="topics" content="[[Bell signals|the bells]]">', '<meta name="wreck_depth" content="4 &lt; 5">', day('2031-03-15')];
  assert.deepEqual(shown(note(''), note(head.join('\n'))), ['Draft status: revised', 'Topics: The old wall', 'Topics: the bells', 'Wreck depth: 4 < 5']);
  assert.deepEqual(shown(note(''), note('<meta name="created" content="2031-03-14">')), ['<meta name="created" content="2031-03-14">'], 'what has no field is shown as it is written');
  // each is looked for as the tag it is
  const lines = lostLines(note(''), note(head.join('\n')));
  assert.deepEqual(stillOut(note(head[0]!), lines).map(shownAs), ['Topics: The old wall', 'Topics: the bells', 'Wreck depth: 4 < 5']);
});
