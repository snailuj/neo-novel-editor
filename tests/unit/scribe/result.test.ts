import assert from 'node:assert/strict';
import { appendFile, mkdir, open, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, mock, test } from 'node:test';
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
    said(25_000, 26_000, 'The tide went out.'), said(26_000, 27_000, 'Once again.'), said(27_000, 28_000, 'Once again.'),
    said(28_000, 29_000, 'Once again.'), said(29_000, 30_000, 'Once again.'),
  ];
  assert.equal(compose({ name: 'memo.m4a', length: 3_725_400, modified: new Date(2026, 4, 3, 12).getTime(), segments }), [
    'The tide went out. Once again. Once again. Once again. Once again.',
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
const ID = '0123456789ab';
const text = (name: string) => ({ name, mark: '' as const, id: ID });
const write = async (content: string, name = 'memo.m4a', s = slot()) => {
  await writeBeside(dirs.drop, text(name), content, s.held.output, s.remember);
  return s.held.output!;
};
const read = (file: string) => readFile(path.join(dirs.drop, file), 'utf8');

test('the text goes beside the recording under its full name, and the path is remembered before the file is made', async () => {
  const s = slot();
  await write('words', 'memo.m4a', s);
  assert.deepEqual(s.held.all.map(({ file, written, made }) => [file, written, made !== null]), [
    ['memo.m4a.txt', false, false], ['memo.m4a.txt', false, true], ['memo.m4a.txt', true, true],
  ]);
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
  await writeBeside(dirs.drop, text('memo.m4a'), 'ours', null, async (o) => {
    if (!o.made && o.file === 'memo.m4a.txt') await writeFile(path.join(dirs.drop, o.file), 'raced in');
    await s.remember(o);
  });
  assert.equal(await read('memo.m4a.txt'), 'raced in');
  assert.equal(await read('memo.m4a (2).txt'), 'ours');
  assert.deepEqual([s.held.output!.file, s.held.output!.written], ['memo.m4a (2).txt', true]);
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

/** Stops the write once `left` of the content is in the file, as a crash would, and gives what the store then remembers. */
async function crashAfter(left: string): Promise<Output> {
  const s = slot();
  await assert.rejects(writeBeside(dirs.drop, text('memo.m4a'), 'words and more', null, async (o) => {
    await s.remember(o);
    if (o.made) throw new Error('crash');
  }), /crash/);
  await appendFile(path.join(dirs.drop, 'memo.m4a.txt'), left);
  return s.held.output!;
}

test('a write cut short by a crash is finished, not written a second time', async () => {
  for (const left of ['', 'wo', 'words and more']) {
    const held = slot();
    held.held.output = await crashAfter(left);
    await write('words and more', 'memo.m4a', held);
    assert.deepEqual(await readdir(dirs.drop), ['memo.m4a.txt'], `left as ${JSON.stringify(left)}`);
    assert.equal(await read('memo.m4a.txt'), 'words and more');
    assert.equal(held.held.output!.written, true);
    await rm(path.join(dirs.drop, 'memo.m4a.txt'));
  }
});

test('a write that is finished counts as written only once every byte is in the file', async () => {
  const any = await open(path.join(dirs.root, 'any'), 'w');
  const kind = Object.getPrototypeOf(any);
  await any.close();
  const real = kind.write;
  // a disk with little room takes the start of a write and reports no error
  for (const [takes, whole] of [[4, true], [0, false]] as const) {
    const s = slot();
    s.held.output = await crashAfter('wo');
    const sizes: number[] = [];
    mock.method(kind, 'write', function (this: unknown, bytes: Buffer, from: number, length: number, at: number) {
      sizes.push(length);
      return real.call(this, bytes, from, Math.min(takes, length), at);
    });
    try {
      if (whole) await write('words and more', 'memo.m4a', s);
      else await assert.rejects(write('words and more', 'memo.m4a', s), /whole/);
    } finally {
      mock.restoreAll();
    }
    assert.deepEqual(sizes, whole ? [12, 8, 4] : [12]);
    assert.equal(s.held.output!.written, whole);
    await write('words and more', 'memo.m4a', s);
    assert.deepEqual(await readdir(dirs.drop), ['memo.m4a.txt']);
    assert.equal(await read('memo.m4a.txt'), 'words and more');
    await rm(path.join(dirs.drop, 'memo.m4a.txt'));
  }
});

test('a whole text whose writing was not recorded is not written again', async () => {
  await writeFile(path.join(dirs.drop, 'memo.m4a.txt'), 'words');
  await writeBeside(dirs.drop, text('memo.m4a'), 'words', { file: 'memo.m4a.txt', written: false, made: null }, async () => {});
  assert.deepEqual(await readdir(dirs.drop), ['memo.m4a.txt']);
});

test("a file put in the place of one scribe had begun is someone else's", async () => {
  const s = slot();
  s.held.output = await crashAfter('wo');
  // the first is kept, so that the new file cannot be given its number on the disk
  await rename(path.join(dirs.drop, 'memo.m4a.txt'), path.join(dirs.root, 'moved'));
  await writeFile(path.join(dirs.drop, 'memo.m4a.txt'), '');
  await write('words and more', 'memo.m4a', s);
  assert.equal(await read('memo.m4a.txt'), '');
  assert.equal(await read('memo.m4a (2).txt'), 'words and more');
});

test('a folder under the remembered name is left alone', async () => {
  await mkdir(path.join(dirs.drop, 'memo.m4a.txt'));
  const s = slot();
  s.held.output = { file: 'memo.m4a.txt', written: false, made: null };
  assert.equal((await write('words', 'memo.m4a', s)).file, 'memo.m4a (2).txt');
});

test('a name too long to add to is shortened, with the short id in it', async () => {
  const bytes = (name: string) => Buffer.byteLength(name);
  const fits = `${'n'.repeat(247)}.m4a`;
  assert.equal((await write('a', fits)).file, `${fits}.txt`, 'as long as a name can be');
  const second = (await write('b', fits)).file;
  assert.equal(second, `${'n'.repeat(234)}~${ID} (2).txt`);
  // three bytes to a letter, so that the cut could fall inside one
  const wide = `${'\u8a18'.repeat(83)}.m4a`;
  for (const mark of ['', '.failed'] as const) {
    const s = slot();
    await writeBeside(dirs.drop, { name: wide, mark, id: ID }, 'c', null, s.remember);
    const { file } = s.held.output!;
    assert.match(file, new RegExp(`^\u8a18+~${ID}${mark.replace('.', '\\.')}\\.txt$`));
    assert.ok(bytes(file) <= 255 && bytes(file) > 250, `${bytes(file)} bytes`);
    assert.equal(await read(file), 'c');
  }
});

test('a crash before the file was made writes it under the remembered name', async () => {
  await writeBeside(dirs.drop, text('memo.m4a'), 'words', { file: 'memo.m4a (4).txt', written: false, made: null }, async () => {});
  assert.deepEqual(await readdir(dirs.drop), ['memo.m4a (4).txt']);
});

test("someone else's file under the remembered name is kept, and the text goes beside it", async () => {
  // longer than ours, as long, shorter, one that starts the same and then differs, the start of ours, and an empty one
  for (const theirs of ['other words', 'other', 'ab', 'wx', 'wo', '']) {
    await writeFile(path.join(dirs.drop, 'memo.m4a.txt'), theirs);
    await rm(path.join(dirs.drop, 'memo.m4a (2).txt'), { force: true });
    const s = slot();
    s.held.output = { file: 'memo.m4a.txt', written: false, made: null };
    await write('words', 'memo.m4a', s);
    assert.equal(await read('memo.m4a.txt'), theirs);
    assert.equal(await read('memo.m4a (2).txt'), 'words');
  }
});
