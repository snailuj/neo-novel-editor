import assert from 'node:assert/strict';
import test from 'node:test';
import { downWords, netLine, noticeLine, type NetState } from '../../../src/web/status.ts';
import { StoreError } from '../../../src/store/types.ts';
import { SyncOffline } from '../../../src/web/files.ts';

const t = (text: string, vars: Record<string, string> = {}) => text.replace(/\{(\w+)\}/g, (_, k) => vars[k]);
const NOW = 100_000;
const state = (offline: boolean, waited: number | null, unstored = false, more: Partial<NetState> = {}): NetState => ({ offline, waitingSince: waited === null ? null : NOW - waited, unstored, refused: [], unreadable: 0, note: '', ...more });

test('the line is there while the server is away or words have waited, and says whether the browser holds them', () => {
  assert.equal(netLine(t, state(false, null), NOW), '');
  assert.equal(netLine(t, state(false, 800), NOW), '', 'a save on its way is not news');
  assert.equal(netLine(t, state(true, null), NOW), 'Not connected. Your words are kept in this browser and sent when the server answers.');
  assert.equal(netLine(t, state(true, 800), NOW), 'Not connected. Your words are kept in this browser and sent when the server answers.');
  assert.match(netLine(t, state(false, 9000), NOW), /^Some words are not on the server yet\. They are kept in this browser/);
  assert.match(netLine(t, state(false, -3_600_000), NOW), /^Some words are not on the server yet\./, 'written before the clock was put back');
  assert.match(netLine(t, state(true, 800, true), NOW), /^Not connected\. This browser cannot keep your words, so keep this page open/);
  assert.match(netLine(t, state(false, 800, true), NOW), /this browser cannot keep them, so keep this page open/);
});

test('with a note open the line is of its words, which go only while it is open', () => {
  assert.equal(netLine(t, state(true, null, false, { note: 'phone' }), NOW), 'Offline. Your words are kept on this phone and saved when it is back online with the note open.');
  assert.equal(netLine(t, state(true, null, false, { note: 'browser' }), NOW), 'Offline. Your words are kept in this browser and saved when it is back online with the note open.');
  assert.match(netLine(t, state(true, 800, false, { note: 'phone' }), NOW), /^Not connected\. .* sent when the server answers\.$/, 'a book\'s words wait too, and go by themselves');
  assert.match(netLine(t, state(true, null, true, { note: 'phone' }), NOW), /cannot keep your words/);
  assert.equal(netLine(t, state(false, null, false, { note: 'phone' }), NOW), '');
});

test('the start-up screen says what is wrong and offers no reset, and says when words are waiting', () => {
  const away = downWords(t, new SyncOffline('GET: fetch failed'), false);
  assert.match(away.heading, /cannot reach your server/);
  assert.doesNotMatch(away.lines.join(' '), /waiting/);
  assert.match(downWords(t, new SyncOffline('x'), true).lines.join(' '), /Words waiting in this browser are kept/);
  const torn = downWords(t, new StoreError('unreadable', 'library.json does not parse'), false);
  assert.match(torn.heading, /library file cannot be read/);
  assert.match(torn.lines.join(' '), /Nothing has been changed/);
  assert.doesNotMatch(torn.lines.join(' '), /reset|start over|new library/i);
  assert.match(downWords(t, new Error('boom'), false).lines.join(' '), /boom/);
});

test('a notice names the file the words are in, or the book left on the shelf', () => {
  assert.match(noticeLine(t, { kind: 'parked', path: 'b/chapters/c.html', file: 'Unsaved/b-c-1.html' }), /could not go where they belong.*Unsaved\/b-c-1\.html/);
  assert.match(noticeLine(t, { kind: 'kept', path: 'b/x.json', file: 'Unsaved/b-x-1.json' }), /Another device.*Unsaved\/b-x-1\.json/);
  const gone = { path: 'book-tide/chapters/c.html', name: 'Tide' };
  assert.match(noticeLine(t, { ...gone, kind: 'chapter-gone', file: 'Unsaved/b-c-1.html' }), /^A chapter of “Tide” was deleted on another device.*kept in Unsaved\/b-c-1\.html/);
  assert.match(noticeLine(t, { ...gone, kind: 'book-gone', file: 'Unsaved/b-' }), /^“Tide” was deleted on another device.*names begin with “Unsaved\/b-”\./);
  assert.match(noticeLine(t, { kind: 'half-deleted', path: 'book-tide', file: 'Tide' }), /^“Tide” was not completely moved.*chapters may be there.*Delete it again to finish/);
  assert.match(noticeLine(t, { kind: 'undeleted', path: 'book-tide', file: 'Tide' }), /“Tide” could not be moved/);
});

test('words the server will not take are never said to be on their way, and the line says why and where they are', () => {
  const refused = (more = {}) => [{ kind: 'chapter' as const, path: 'b/chapters/c.html', name: 'Tide', status: 413, code: 'too_large', stored: true, ...more }];
  const line = netLine(t, state(false, null, false, { refused: refused() }), NOW);
  assert.match(line, /^A chapter of “Tide” is too long for the server to take\. What you wrote is kept in this browser only\./);
  assert.doesNotMatch(line, /shortly/);
  assert.match(netLine(t, state(false, null, false, { refused: refused({ status: 400, code: 'bad_path' }) }), NOW), /will not take a chapter of “Tide” \(it answered bad_path\)/);
  assert.match(netLine(t, state(false, null, false, { refused: refused({ stored: false }) }), NOW), /cannot keep what you wrote either, so copy it/);
  assert.match(netLine(t, state(true, 9000, false, { refused: refused({ kind: 'json' }) }), NOW), /^Not connected\..*The notes or lists of “Tide” are too long/);
  assert.equal(netLine(t, state(false, null, false, { refused: [...refused(), ...refused()] }), NOW), line, 'two chapters, said once');
});

test('words of another version that cannot be read are said to be there', () => {
  assert.match(netLine(t, state(false, null, false, { unreadable: 2 }), NOW), /^This browser holds unsent words from another version of this page \(2\)\. .*stay where they are\.$/);
});
