// What the tray makes of a text before anything is drawn: the title it suggests, the words
// marked for checking, and how a length, a date and a refusal are said.
import assert from 'node:assert/strict';
import test from 'node:test';
import { dayWords, factsOf, lengthWords, listProblem, localTime, marksCount, marksIn, notDone, remarksShown, suggestTitle } from '../../../src/web/waiting-text.ts';

test('the suggested title is the first few words of the first sentence that has any', () => {
  const cases: [string, string][] = [
    ['Ask the harbour master about the winter mooring fees before Friday.', 'Ask the harbour master'],
    ['Gate hinge. Buy two, and the long screws.', 'Gate hinge'],
    ['\n\n  ---\n\n"The tide-clock," she said, and stopped\nmore', '"The tide-clock," she said, and stopped'],
    ['Pears, quinces;', 'Pears, quinces'],
    ['Note to self: the', 'Note to self'],
    ['And the', 'And'],
    ['Ring  Morwenna[?] about [illegible] the boat shed\u2026', 'Ring Morwenna about the boat shed'],
    ['Supercalifragilisticexpialidocious supercalifragilisticexpialidocious again', 'Supercalifragilisticexpialidocious'],
  ];
  assert.deepEqual(cases.map(([text]) => suggestTitle(text)), cases.map(([, title]) => title));
});

test('a text with no words of the writer\'s suggests no title', () => {
  for (const text of ['', '  \n\n', '\u2026 !', '[illegible] [?]', 'There is no writing in this photo.', 'There is no writing on page 1.\n\nThere is no writing on page 2.']) {
    assert.equal(suggestTitle(text), '', JSON.stringify(text));
  }
  assert.equal(suggestTitle('There is no writing on page 1.\n\nMend the net.'), 'Mend the net');
});

test('each mark is found with the word it is about', () => {
  const text = 'Meet Perran[?] at the slip [?] with [illegible] and[?] [ILLEGIBLE]. A [?] alone [x]';
  assert.deepEqual(marksIn(text).map(({ from, to }) => text.slice(from, to)), ['Perran[?]', 'slip [?]', '[illegible]', 'and[?]', '[ILLEGIBLE]', 'A [?]']);
  assert.deepEqual(marksIn('No marks here [1].'), []);
  assert.equal(marksIn('[?] first')[0]!.from, 0);
  assert.deepEqual([0, 1, 3].map(marksCount), ['Nothing left marked to check.', '1 word to check', '3 words to check']);
});

test('a length is said in the two largest parts that matter', () => {
  assert.deepEqual([900, 48_400, 60_000, 250_000, 3_600_000, 3_905_000].map(lengthWords), ['1 sec', '48 sec', '1 min', '4 min 10 sec', '1 hr', '1 hr 5 min']);
});

test('a day is said as people say it, with the year only when it is not this one', () => {
  const now = new Date(2026, 11, 27, 9, 0);
  assert.equal(dayWords(new Date(2026, 11, 24, 22, 7).toISOString(), now), '24 December, 22:07');
  assert.equal(dayWords(new Date(2025, 0, 3, 8, 0).toISOString(), now), '3 January 2025, 08:00');
});

test('a time is given as the device\'s own clock shows it', () => {
  const zone = process.env.TZ;
  try {
    for (const [tz, shown] of [['Pacific/Auckland', '2026-06-04T00:05'], ['America/Los_Angeles', '2026-06-03T05:05'], ['UTC', '2026-06-03T12:05']]) {
      process.env.TZ = tz;
      assert.equal(localTime('2026-06-03T12:05:59.000Z'), shown);
    }
  } finally {
    if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
  }
});

test('each refusal says what did not happen, why, and what to do next, and that the words are safe', () => {
  const safe = 'Your words are safe on this device.';
  const keep = (status: number, code: string) => notDone('keep', status, code);
  assert.equal(keep(0, ''), `No answer from the server, so it may not be kept yet. ${safe} Press Keep again: it will not make a second note.`);
  assert.equal(keep(500, 'internal'), `The server had a fault (internal), so it may not be kept yet. ${safe} Press Keep again in a moment: it will not make a second note.`);
  const refusals: [number, string, string, string][] = [
    [503, 'store_unreachable', 'the server cannot get at the folder with your texts just now.', 'Check that its computer is awake, then press Keep again.'],
    [503, 'busy', 'the server is busy with your notes (busy).', 'Press Keep again in a moment.'],
    [503, 'rebase_in_progress', 'the server is busy with your notes (rebase_in_progress).', 'Press Keep again in a moment.'],
    [403, 'not_served', 'the server is not set up to keep notes in your inbox.', 'Add inbox to its --folders list, start it again and press Keep.'],
    [404, 'not_served', 'this page is not turned on at the server.', 'Start it with --scribe-store, then press Keep again.'],
    [409, 'not_ready', 'this one has no text yet.', 'Wait for its text, then press Keep.'],
    [404, 'not_found', 'the server no longer has this one.', 'Copy anything you need, then go back to the list.'],
    [409, 'already_kept', 'it is already a note.', 'Open the note to change it.'],
    [422, 'unreadable', 'the server cannot read its record of this one.', 'To save your words, copy them into a quick note.'],
    [409, 'no_free_name', 'there are too many notes with this title.', 'Change the title and press Keep again.'],
    [413, 'too_large', 'the text is too long for the server to take.', 'Cut some of it, then press Keep again.'],
    [421, 'foreign_host', 'the server would not take it (foreign_host).', 'Press Keep again, or copy your words into a quick note.'],
  ];
  assert.deepEqual(refusals.map(([status, code]) => keep(status, code)), refusals.map(([, , why, next]) => `Not kept: ${why} ${safe} ${next}`));
  assert.equal(notDone('aside', 0, ''), 'No answer from the server, so it may not be set aside. Try again when it answers.');
  assert.equal(notDone('back', 0, ''), 'No answer from the server, so it may not be put back. Try again when it answers.');
  assert.equal(notDone('aside', 409, 'already_kept'), 'Not set aside: it is already a note. Open the note to change it.');
  assert.equal(notDone('aside', 404, 'not_found'), 'Not set aside: the server no longer has this one. Go back to the list.');
  assert.equal(notDone('back', 422, 'unreadable'), 'Not put back: the server cannot read its record of this one. Try again in a moment.');
});

test('of what scribe writes under a text, what the page does not already say is shown', () => {
  assert.deepEqual(remarksShown([
    'Recording: memo.m4a', 'Length: 4:10', 'Date: 2026-12-24', 'The recording is damaged. 4:10 of it could be read, so words may be missing.',
    'Whisper wrote this; nobody has checked it.', 'Nothing was heard in these stretches:', '- 1:05 to 1:40',
  ]), ['The recording is damaged. 4:10 of it could be read, so words may be missing.', 'Whisper wrote this; nobody has checked it.', 'Nothing was heard in these stretches:', '1:05 to 1:40']);
  assert.deepEqual(remarksShown(['Photo: page.jpg', 'Date: 2026-12-24', 'Claude read this; nobody has checked it.', 'Marked [?]: 2. Marked [illegible]: 0.']), ['Claude read this; nobody has checked it.']);
});

test('a row says what the item is, how long, and when', () => {
  const now = new Date(2026, 11, 27);
  const date = new Date(2026, 11, 24, 9, 15).toISOString();
  assert.equal(factsOf({ kind: 'recording', lengthMs: 250_000, date }, now), 'Recording, 4 min 10 sec \u00b7 24 December, 09:15');
  assert.equal(factsOf({ kind: 'recording', lengthMs: null, date }, now), 'Recording \u00b7 24 December, 09:15');
  assert.equal(factsOf({ kind: 'photo', lengthMs: null, date }, now), 'Photo \u00b7 24 December, 09:15');
});

test('a list that could not be got says why, and whether what shows is old', () => {
  const said = (status: number, code: string, old = false) => listProblem({ status, code }, old);
  assert.equal(said(404, 'not_served'), 'This page is not turned on yet. To turn it on, start the Neohoard server with --scribe-store and the folder scribe works in. The phone guide says how.');
  assert.equal(said(0, ''), 'The server did not answer, so nothing can be shown yet. This page keeps trying.');
  assert.equal(said(0, '', true), 'No answer from the server. This is what was here when it last answered.');
  assert.equal(said(503, 'store_unreachable'), 'The server cannot get at the folder with your texts just now. Check that its computer is awake and the folder is connected. This page keeps trying.');
  assert.equal(said(500, 'internal'), 'The server could not list your texts (internal). This page keeps trying.');
  assert.equal(said(503, 'store_unreachable', true), 'The server cannot list your texts just now. This is what was here when it last answered.');
});
