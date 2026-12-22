import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openJournal } from '../../../src/store/sync/journal.ts';

const tmp = () => path.join(fs.mkdtempSync(path.join(tmpdir(), 'neo-journal-')), 'journal.jsonl');
const noLog = () => {};

// Rule: an entry is pending from the moment append returns until an ack covers it, across reopening.
test('appended entries stay pending across a reopen until acked', () => {
  const file = tmp();
  const j = openJournal(file, noLog);
  const a = j.append('put', 'book-a/chapters/c1.html');
  j.append('delete', 'book-a/notes.html');
  const again = openJournal(file, noLog);
  assert.deepEqual([...again.pending().keys()].sort(), ['book-a/chapters/c1.html', 'book-a/notes.html']);
  assert.equal(again.latest('book-a/notes.html')?.op, 'delete');
  again.ack('book-a/chapters/c1.html', a.id);
  assert.deepEqual([...openJournal(file, noLog).pending().keys()], ['book-a/notes.html']);
});

test('an ack covers only entries up to its id, so a later write of the same path stays pending', () => {
  const j = openJournal(tmp(), noLog);
  const first = j.append('put', 'library.json');
  const second = j.append('put', 'library.json');
  j.ack('library.json', first.id);
  assert.equal(j.latest('library.json')?.id, second.id);
  j.ack('library.json', second.id);
  assert.equal(j.latest('library.json'), undefined);
});

test('ids keep rising across a reopen, so an old ack never covers a new entry', () => {
  const file = tmp();
  const first = openJournal(file, noLog).append('put', 'a.html');
  const second = openJournal(file, noLog).append('put', 'a.html');
  assert.ok(second.id > first.id);
});

// Rule: a crash mid-append loses at most that one line, never the entries before it.
test('a torn last line is dropped and logged, and the entries before it survive', () => {
  const file = tmp();
  openJournal(file, noLog).append('put', 'a.html');
  fs.appendFileSync(file, '{"id":2,"op":"pu');
  const logs: string[] = [];
  const j = openJournal(file, (s) => logs.push(s));
  assert.deepEqual([...j.pending().keys()], ['a.html']);
  assert.ok(logs.some((s) => s.includes('journal')));
  j.append('put', 'b.html');
  assert.deepEqual([...openJournal(file, noLog).pending().keys()].sort(), ['a.html', 'b.html']);
});

test('a compacted file keeps only what is pending, and ids keep rising after it', () => {
  const file = tmp();
  const j = openJournal(file, noLog);
  const e = j.append('put', 'a.html');
  j.ack('a.html', e.id);
  j.compact();
  assert.equal(fs.readFileSync(file, 'utf8').trim().split('\n').length, 1);
  assert.equal(openJournal(file, noLog).pending().size, 0);
  assert.ok(openJournal(file, noLog).append('put', 'a.html').id > e.id);
});

// Rule: a long time offline costs a journal the size of what is pending, not of every save.
test('many saves of one path while nothing is acked keep the file small', () => {
  const file = tmp();
  const j = openJournal(file, noLog);
  for (let i = 0; i < 5000; i++) j.append('put', 'c.html');
  assert.ok(fs.readFileSync(file, 'utf8').split('\n').length < 2100, 'compacted while entries were pending');
  assert.deepEqual([...openJournal(file, noLog).pending().keys()], ['c.html']);
  assert.equal(openJournal(file, noLog).latest('c.html')?.id, 5000);
});

test('acks and version lines while one path stays pending keep the file small too', () => {
  const file = tmp();
  let saved = 0;
  const j = openJournal(file, noLog, { beforeCompact: () => { saved += 1; } });
  j.append('put', 'stuck.html');
  // pulls write version lines and nothing else
  for (let i = 0; i < 3000; i++) { j.seen(`f${i}.html`, `v${i}`, 'pull'); if (j.due()) j.compact(); }
  assert.ok(fs.readFileSync(file, 'utf8').split('\n').length < 2100, 'compacted while one path was pending');
  assert.ok(saved > 0, 'the index was saved before each compaction');
  assert.deepEqual([...openJournal(file, noLog).pending().keys()], ['stuck.html']);
});

// Rule: whatever a full disk leaves of one line, no other line is lost with it.
test('a line the disk took only part of does not take the next one with it', (t) => {
  const file = tmp();
  const j = openJournal(file, noLog);
  j.append('put', 'a.html');
  const real = fs.writeSync;
  let calls = 0;
  const full = t.mock.method(fs, 'writeSync', ((fd: number, data: string | Buffer) => {
    calls += 1;
    if (calls > 1) throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
    return real(fd, Buffer.from(data as string).subarray(0, 20));
  }) as typeof fs.writeSync);
  assert.throws(() => j.append('put', 'b.html'), /no space/);
  full.mock.restore();
  j.append('put', 'c.html');
  assert.deepEqual([...openJournal(file, noLog).pending().keys()], ['a.html', 'c.html']);
});

test('a line written in pieces is whole', (t) => {
  const file = tmp();
  const j = openJournal(file, noLog);
  const real = fs.writeSync;
  const pieces = t.mock.method(fs, 'writeSync', ((fd: number, data: string | Buffer, off = 0) => real(fd, Buffer.from(data as string).subarray(off as number, (off as number) + 7))) as typeof fs.writeSync);
  j.append('put', 'a.html');
  pieces.mock.restore();
  assert.deepEqual([...openJournal(file, noLog).pending().keys()], ['a.html']);
});

test('a save on its way written before its seq was kept has none that is known', () => {
  const file = tmp();
  fs.writeFileSync(file, `${JSON.stringify({ id: 1, op: 'put', path: 'a.html', at: '' })}\n${JSON.stringify({ sending: 'a.html', key: 'k', version: 'v', base: 'b', upTo: 1, id: 2 })}\n`);
  assert.equal(openJournal(file, noLog).openSave('a.html')?.seq, null);
});
