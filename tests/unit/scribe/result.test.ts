import assert from 'node:assert/strict';
import { readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { compose, paragraphs, writeBeside, type Output } from '../../../src/scribe/result.ts';
import { folder } from './support.ts';

const said = (from: number, to: number, text: string) => ({ from, to, text });

test('a pause of 2 s or more starts a new paragraph', () => {
  assert.deepEqual(paragraphs([said(0, 1000, 'One.'), said(2999, 4000, 'Two.'), said(6000, 7000, 'Three.')]), ['One. Two.', 'Three.']);
});

test('after about 1200 characters a new paragraph starts at a sentence end', () => {
  const words = (letter: string, n: number) => letter.repeat(n);
  const got = paragraphs([said(0, 1, words('a', 1199)), said(1, 2, 'b.'), said(2, 3, words('c', 1300)), said(3, 4, 'd'), said(4, 5, 'e."'), said(5, 6, 'f')]);
  assert.deepEqual(got.map((p) => [p[0], p.at(-1)]), [['a', '.'], ['c', '"'], ['f', 'f']]);
  assert.equal(got[0], `${words('a', 1199)} b.`);
});

test("Whisper's blank mark is not put in the text", () => {
  assert.deepEqual(paragraphs([said(0, 1000, 'Before.'), said(1000, 30_000, '[BLANK_AUDIO]'), said(30_000, 31_000, 'After.')]), ['Before.', 'After.']);
});

test('the text ends with what it is, and with where nothing was heard', () => {
  const segments = [
    said(25_000, 26_000, 'The tide went out.'), said(26_000, 27_000, 'Again.'), said(27_000, 28_000, 'Again.'),
    said(28_000, 29_000, 'Again.'), said(29_000, 30_000, 'Again.'),
  ];
  assert.equal(compose({ name: 'memo.m4a', length: 3_725_400, modified: new Date(2026, 4, 3, 12).getTime(), segments }), [
    'The tide went out. Again. Again. Again. Again.',
    '',
    '---',
    '',
    'Recording: memo.m4a',
    'Length: 1:02:05',
    'Date: 2026-05-03',
    'Whisper wrote this; nobody has checked it.',
    '',
    'Nothing was heard in these stretches:',
    '- 0:00 to 0:25',
    '- 0:30 to 1:02:05',
    '',
    'Whisper may have got stuck here:',
    '- 0:26 to 0:30',
    '',
  ].join('\n'));
});

test('with nothing to list, the text ends at the line about Whisper', () => {
  const text = compose({ name: 'short.wav', length: 9000, modified: new Date(2026, 0, 9, 12).getTime(), segments: [said(0, 9000, 'Hello.')] });
  assert.equal(text, 'Hello.\n\n---\n\nRecording: short.wav\nLength: 0:09\nDate: 2026-01-09\nWhisper wrote this; nobody has checked it.\n');
});

test('a recording that could be read only in part is said to be damaged, with how much was read', () => {
  const damaged = (stated: number | null) => compose({ name: 'a.wav', length: 200_000, damage: { stated }, modified: 0, segments: [] });
  assert.match(damaged(600_000), /\nThe recording is damaged\. Only 3:20 of its 10:00 could be read, so words may be missing\.\n/);
  // a file can state no length, or have lost less than shows
  assert.match(damaged(null), /\nThe recording is damaged\. 3:20 of it could be read, so words may be missing\.\n/);
  assert.match(damaged(200_400), /\nThe recording is damaged\. 3:20 of it could be read, so words may be missing\.\n/);
});

let dirs: Awaited<ReturnType<typeof folder>>;
beforeEach(async () => { dirs = await folder(); });
afterEach(() => dirs.remove());

const slot = () => {
  const held: { output: Output | null; all: Output[] } = { output: null, all: [] };
  return { held, remember: async (o: Output) => { held.output = o; held.all.push(o); } };
};
const write = async (content: string, stem = 'memo.m4a', s = slot()) => {
  await writeBeside(dirs.drop, stem, content, s.held.output, s.remember);
  return s.held.output!;
};
const read = (file: string) => readFile(path.join(dirs.drop, file), 'utf8');

test('the text goes beside the recording under its full name, and the path is remembered before the file is made', async () => {
  const s = slot();
  await write('words', 'memo.m4a', s);
  assert.deepEqual(s.held.all, [{ file: 'memo.m4a.txt', written: false }, { file: 'memo.m4a.txt', written: true }]);
  assert.equal(await read('memo.m4a.txt'), 'words');
});

test('an existing file is never overwritten', async () => {
  await writeFile(path.join(dirs.drop, 'memo.m4a.txt'), 'the person wrote this');
  assert.equal((await write('second')).file, 'memo.m4a (2).txt');
  assert.equal((await write('third')).file, 'memo.m4a (3).txt');
  assert.equal(await read('memo.m4a.txt'), 'the person wrote this');
  assert.equal(await read('memo.m4a (2).txt'), 'second');
  assert.equal(await read('memo.m4a (3).txt'), 'third');
});

test('a file that appears between the look and the write is not overwritten either', async () => {
  const s = slot();
  await writeBeside(dirs.drop, 'memo.m4a', 'ours', null, async (o) => {
    if (!o.written && o.file === 'memo.m4a.txt') await writeFile(path.join(dirs.drop, o.file), 'raced in');
    await s.remember(o);
  });
  assert.equal(await read('memo.m4a.txt'), 'raced in');
  assert.equal(await read('memo.m4a (2).txt'), 'ours');
  assert.deepEqual(s.held.output, { file: 'memo.m4a (2).txt', written: true });
});

test('a link with that name is left alone, whatever it points to', async (t) => {
  try {
    await symlink(path.join(dirs.root, 'elsewhere.txt'), path.join(dirs.drop, 'memo.m4a.txt'));
  } catch (e) {
    t.skip(`links cannot be made here: ${(e as NodeJS.ErrnoException).code}`);
    return;
  }
  assert.equal((await write('words')).file, 'memo.m4a (2).txt');
  assert.deepEqual((await readdir(dirs.root)).filter((n) => n === 'elsewhere.txt'), []);
});

test('once written it is not written again, also when the person has deleted it', async () => {
  const s = slot();
  await write('words', 'memo.m4a', s);
  await rm(path.join(dirs.drop, 'memo.m4a.txt'));
  await write('words', 'memo.m4a', s);
  assert.deepEqual(await readdir(dirs.drop), []);
});

test('a write cut short by a crash is finished, not written a second time', async () => {
  for (const torn of ['', 'wo', 'words and more']) {
    await writeFile(path.join(dirs.drop, 'memo.m4a.txt'), torn);
    await writeBeside(dirs.drop, 'memo.m4a', 'words and more', { file: 'memo.m4a.txt', written: false }, async () => {});
    assert.deepEqual(await readdir(dirs.drop), ['memo.m4a.txt'], `left as ${JSON.stringify(torn)}`);
    assert.equal(await read('memo.m4a.txt'), 'words and more');
  }
});

test('a crash before the file was made writes it under the remembered name', async () => {
  await writeBeside(dirs.drop, 'memo.m4a', 'words', { file: 'memo.m4a (4).txt', written: false }, async () => {});
  assert.deepEqual(await readdir(dirs.drop), ['memo.m4a (4).txt']);
});

test("someone else's file under the remembered name is kept, and the text goes beside it", async () => {
  // longer than ours, as long, shorter, and one that starts the same and then differs
  for (const theirs of ['other words', 'other', 'ab', 'wx']) {
    await writeFile(path.join(dirs.drop, 'memo.m4a.txt'), theirs);
    await rm(path.join(dirs.drop, 'memo.m4a (2).txt'), { force: true });
    const s = slot();
    s.held.output = { file: 'memo.m4a.txt', written: false };
    await write('words', 'memo.m4a', s);
    assert.equal(await read('memo.m4a.txt'), theirs);
    assert.equal(await read('memo.m4a (2).txt'), 'words');
  }
});
