import assert from 'node:assert/strict';
import test from 'node:test';
import { downWords, netLine, noticeLine } from '../../../src/web/status.ts';
import { StoreError } from '../../../src/store/types.ts';
import { SyncOffline } from '../../../src/web/files.ts';

const t = (text: string, vars: Record<string, string> = {}) => text.replace(/\{(\w+)\}/g, (_, k) => vars[k]);
const NOW = 100_000;
const state = (offline: boolean, waited: number | null, unstored = false) => ({ offline, waitingSince: waited === null ? null : NOW - waited, unstored });

test('the line is there while the server is away or words have waited, and says whether the browser holds them', () => {
  assert.equal(netLine(t, state(false, null), NOW), '');
  assert.equal(netLine(t, state(false, 800), NOW), '', 'a save on its way is not news');
  assert.equal(netLine(t, state(true, null), NOW), 'Not connected. Your words are kept in this browser and sent when the server answers.');
  assert.equal(netLine(t, state(true, 800), NOW), 'Not connected. Your words are kept in this browser and sent when the server answers.');
  assert.match(netLine(t, state(false, 9000), NOW), /^Some words are not on the server yet\. They are kept in this browser/);
  assert.match(netLine(t, state(true, 800, true), NOW), /^Not connected\. This browser cannot keep your words, so keep this page open/);
  assert.match(netLine(t, state(false, 800, true), NOW), /this browser cannot keep them, so keep this page open/);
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
  assert.match(noticeLine(t, { kind: 'undeleted', path: 'book-tide', file: 'Tide' }), /“Tide” could not be moved/);
});
