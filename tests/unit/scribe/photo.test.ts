import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, mock, test } from 'node:test';
import type { Config } from '../../../src/scribe/config.ts';
import { ProgramError, runProgram, type RunProgram } from '../../../src/scribe/exec.ts';
import { photoReader } from '../../../src/scribe/photo.ts';
import { audioReader } from '../../../src/scribe/reader.ts';
import { watch } from '../../../src/scribe/run.ts';
import { askedOf, FAKE_WHISPER, fakeClaude, folder, logged, script, sha, stampedWav } from './support.ts';

// A synthetic photo is a line of text. The fake ffmpeg writes what it was asked to do
// after what it was given, so that each picture claude is shown says how it was made.
const FFMPEG = { program: 'fake-ffmpeg', lead: [] };

let dirs: Awaited<ReturnType<typeof folder>>;
let log: ReturnType<typeof logged>;
let config: Config;
let steps: string;
let clock: number;

beforeEach(async () => {
  dirs = await folder();
  log = logged();
  scripted = false;
  steps = path.join(dirs.root, 'claude.json');
  clock = Date.UTC(2026, 4, 3, 1);
  config = {
    drop: dirs.drop, store: dirs.store, model: dirs.model, whisper: FAKE_WHISPER, ffmpeg: FFMPEG,
    claude: fakeClaude(steps), claudeModel: 'sonnet',
    hint: null, language: 'en', threads: null, vadModel: null, everySeconds: 60, once: true,
  };
});
afterEach(() => dirs.remove());

/** Whether claude is being asked which of four turns is upright. */
const isSheet = (args: readonly string[], input?: string) => args.includes('--system-prompt') && !!input?.includes('is shown four times');
const said = (answer: string) => `${JSON.stringify({ type: 'result', is_error: false, num_turns: 1, result: answer, stop_reason: 'end_turn' })}\n`;

/** Photos are upright unless a test sets `scripted`: then its script answers for the turn too. */
let scripted = false;
const fakeRun: RunProgram = async (command, args, options) => {
  if (!scripted && isSheet(args, options.input)) return { stdout: said('{"upright": "top left"}'), stderr: '' };
  if (command !== FFMPEG) return runProgram(command, args, options);
  const out = args.at(-1)!;
  if (out.endsWith('decoded.wav.part')) await stampedWav(out, 10);
  else {
    const filters = args.includes('-vf') ? args[args.indexOf('-vf') + 1] : 'as it is';
    const crop = /crop=[^,]*/.exec(filters)?.[0];
    const turned = { 'transpose=clock': 'turned 90 ', 'hflip,vflip': 'turned 180 ', 'transpose=cclock': 'turned 270 ' };
    const turn = Object.entries(turned).find(([filter]) => filters.startsWith(`${filter},`))?.[1] ?? '';
    const made = filters.includes('xstack') ? 'sheet' : turn + (filters.includes('1000') ? 'small' : crop ?? 'upright');
    await writeFile(out, `${await readFile(args[args.indexOf('-i') + 1], 'utf8')} > ${made}`);
  }
  return { stdout: '', stderr: '' };
};

/** `onSleep` may put things in the drop folder, or look at it, between two looks. */
function start(onSleep: (sleeps: number) => unknown = () => {}, limit = 40, run: RunProgram = fakeRun) {
  const stop = new AbortController();
  let sleeps = 0;
  const done = watch(config, {
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
      sleeps += 1;
      // a loop that never ends must fail the test rather than hang it
      if (sleeps > limit) stop.abort();
      await onSleep(sleeps);
    },
    log: log.log,
    readers: [audioReader, photoReader],
    run,
    signal: stop.signal,
  });
  return { done, stop, sleeps: () => sleeps };
}
const runOnce = () => start().done;

const put = (name: string, content: string) => writeFile(path.join(dirs.drop, name), content);
const read = (name: string) => readFile(path.join(dirs.drop, name), 'utf8');
const listing = async () => (await readdir(dirs.drop)).sort();
const itemDir = (content: string) => path.join(dirs.store, 'items', sha(content));
const record = async (content: string) => JSON.parse(await readFile(path.join(itemDir(content), 'record.json'), 'utf8'));
const words = (text: string) => text.split('\n---\n')[0].trim();

/** What claude was sent on each call: how the picture was made, and which of the three questions. */
async function calls(): Promise<string[]> {
  return (await askedOf(steps)).map(({ stdin }) => {
    const [image, text] = JSON.parse(stdin).message.content;
    const picture = Buffer.from(image.source.data, 'base64').toString();
    return `${text.text === READING ? 'read' : text.text.includes('is shown four times') ? 'turn' : 'lay out'} ${picture}`;
  });
}

const READING = `Copy out the handwriting in the photo, exactly as written. Put the copy between a line <page> and a line </page>, like this:
<page>
the writing
</page>
- Every word, in reading order.
- Keep the writer's spelling, abbreviations, crossings-out you can still read, and mistakes. Do not correct or complete anything.
- A word you are not sure of: write your best guess followed by [?]. A word you cannot read: [illegible]. Mark every doubt; an unmarked wrong word is the worst mistake you can make.
- Words in a sketch or diagram: copy them, one label to a line, after the line "[diagram]".
- Words cut off at the edge belong to the neighbouring page: leave them out.
- Keep the writer's line breaks. Add nothing of your own: no title, summary or comment.
- If there is no writing at all, put exactly [no writing] between those two lines.
- If you cannot copy the page out, answer exactly [cannot read] and nothing else.`;
/** A page as claude is asked to give it. */
const written = (text: string) => ({ answer: `<page>\n${text}\n</page>` });

const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom });
const layout = (turn: number, ...pages: object[]) => ({ answer: JSON.stringify({ turn, pages }) });
const SPREAD = layout(0, box(0, 0.1, 0.5, 0.9), box(0.5, 0.2, 1, 0.8));
const FIRST_CUT = 'crop=w=iw*0.5200:h=ih*0.8400:x=iw*0.0000:y=ih*0.0800';
const SECOND_CUT = 'crop=w=iw*0.5200:h=ih*0.6400:x=iw*0.4800:y=ih*0.1800';

test('a photo is laid out on a small copy, read page by page, and its text put beside it', async () => {
  await put('page.jpg', 'a spread');
  await utimes(path.join(dirs.drop, 'page.jpg'), 1_600_000_000, 1_600_000_000);
  await script(steps, [SPREAD, written('Tueday, rain[?] agian\nsecond line [illegible]\n'), written('the next page [?] [ILLEGIBLE] [?]')]);
  assert.equal(await runOnce(), 0);
  assert.deepEqual(await calls(), ['lay out a spread > upright > small', `read a spread > upright > ${FIRST_CUT}`, `read a spread > upright > ${SECOND_CUT}`]);
  assert.match((await askedOf(steps))[1].args.join(' '), /--model sonnet /);
  assert.equal((await askedOf(steps))[0].cwd.endsWith(path.join(sha('a spread'), 'work')), true);
  assert.deepEqual(await listing(), ['page.jpg', 'page.jpg.txt']);
  assert.equal(await read('page.jpg'), 'a spread');
  assert.equal((await stat(path.join(dirs.drop, 'page.jpg'))).mtimeMs, 1_600_000_000_000);
  assert.match(await read('page.jpg.txt'), /^Tueday, rain\[\?\] agian\nsecond line \[illegible\]\n\nthe next page \[\?\] \[ILLEGIBLE\] \[\?\]\n\n---\n\nPhoto: page\.jpg\nDate: 2020-09-1[34]\nClaude read this; nobody has checked it\. A word it was unsure of is followed by \[\?\]\. A word it could not read is \[illegible\]\.\nMarked \[\?\]: 3\. Marked \[illegible\]: 2\.\n$/);
  assert.equal(await readFile(path.join(itemDir('a spread'), 'text.txt'), 'utf8'), await read('page.jpg.txt'));
  assert.deepEqual(await readdir(path.join(itemDir('a spread'), 'work')), []);
  assert.equal((await record('a spread')).state, 'done');
  for (const line of log.lines) assert.doesNotMatch(line, /Tueday|rain|next page|spread|page\.jpg/i);
});

test('the model is the one set', async () => {
  config = { ...config, claudeModel: 'opus' };
  await put('page.png', 'a note');
  await script(steps, [layout(0, box(0, 0, 1, 1)), written('words')]);
  await runOnce();
  assert.deepEqual((await askedOf(steps)).map(({ args }) => args[args.indexOf('--model') + 1]), ['opus', 'opus']);
});

const WHOLE = 'crop=w=iw*1.0000:h=ih*1.0000:x=iw*0.0000:y=ih*0.0000';
const whole = box(0, 0, 1, 1);
const good = box(0.1, 0.1, 0.9, 0.9);

test('boxes that are no good mean the whole picture, as one page, and that is logged', async () => {
  const bad: Record<string, string> = {
    'not JSON': 'It is sideways.',
    'broken JSON': '{"turn": 90, "pages": [',
    'no turn': JSON.stringify({ pages: [good] }),
    'a turn that is no quarter': JSON.stringify({ turn: 45, pages: [good] }),
    'no pages': JSON.stringify({ turn: 0, pages: [] }),
    'pages that are no list': JSON.stringify({ turn: 0, pages: good }),
    'seven pages': JSON.stringify({ turn: 0, pages: Array(7).fill(good) }),
    'a box under 5%': JSON.stringify({ turn: 0, pages: [good, box(0.1, 0.1, 0.3, 0.3)] }),
    'a box past the edge': JSON.stringify({ turn: 0, pages: [box(0.1, 0.1, 1.2, 0.9)] }),
    'a box before the edge': JSON.stringify({ turn: 0, pages: [box(-0.1, 0.1, 0.9, 0.9)] }),
    'a box inside out both ways': JSON.stringify({ turn: 0, pages: [box(0.9, 0.9, 0.1, 0.1)] }),
    'a box in words': JSON.stringify({ turn: 0, pages: [{ ...good, left: '0.1' }] }),
    'a box that is nothing': JSON.stringify({ turn: 0, pages: [null] }),
    'an empty answer': '',
  };
  for (const [i, [what, answer]] of Object.entries(bad).entries()) {
    log = logged();
    await put(`${i}.jpg`, what);
    await rm(`${steps}.calls`, { force: true });
    await script(steps, [{ answer }, written('words')]);
    assert.equal(await runOnce(), 0, what);
    assert.deepEqual(await calls(), [`lay out ${what} > upright > small`, `read ${what} > upright > ${WHOLE}`], what);
    assert.equal(log.events().filter((e) => e === 'photo.layout-unusable').length, 1, what);
    assert.deepEqual([(await record(what)).photo.turn, (await record(what)).photo.pages], [0, [whole]], what);
  }
});

test('a good layout is taken as it is, fenced or not, up to six pages', async () => {
  const six = Array(6).fill(box(0.1, 0.1, 0.36, 0.3));
  await put('a.jpg', 'six pages');
  await script(steps, [{ answer: `\`\`\`json\n${JSON.stringify({ turn: 0, pages: six })}\n\`\`\`` }, written('words')]);
  assert.equal(await runOnce(), 0);
  assert.equal((await calls()).length, 7);
  assert.deepEqual([(await record('six pages')).photo.turn, (await record('six pages')).photo.pages.length], [0, 6]);
  assert.ok(!log.events().includes('photo.layout-unusable'));
});

const upright = (corner: string) => ({ answer: JSON.stringify({ upright: corner }) });
const UPRIGHT = upright('top left');
const PAGES = [box(0, 0.1, 0.5, 0.9), box(0.5, 0.2, 1, 0.8)];

// Rule: no page is read until the turn found on the sheet and the picture turned so are both called upright.
test('a photo is turned as the sheet says, and its pages are found on the turned picture', async () => {
  scripted = true;
  for (const [corner, turn, by] of [['top left', 0, ''], ['top right', 90, 'turned 90 '], ['bottom left', 180, 'turned 180 '], ['bottom right', 270, 'turned 270 ']] as const) {
    await put(`${turn}.jpg`, corner);
    await rm(`${steps}.calls`, { force: true });
    await script(steps, [upright(corner), layout(0, ...PAGES), written('words')]);
    assert.equal(await runOnce(), 0, corner);
    assert.deepEqual(await calls(), [
      `turn ${corner} > upright > sheet`, `lay out ${corner} > upright > ${by}small`,
      `read ${corner} > upright > ${by}${FIRST_CUT}`, `read ${corner} > upright > ${by}${SECOND_CUT}`,
    ]);
  }
});

test('where the two answers differ the turn is found afresh', async () => {
  scripted = true;
  const doubts: Record<string, object[]> = {
    'a doubt': [upright('bottom right'), layout(180, good)],
    'a doubt with a tiny box': [upright('bottom right'), layout(180, good, box(0.1, 0.1, 0.2, 0.2))],
    'a doubt with no pages': [upright('bottom right'), layout(180)],
    'no corner': [{ answer: 'None of them.' }],
    'two corners': [{ answer: 'top left or top right' }],
  };
  for (const [name, first] of Object.entries(doubts)) {
    log = logged();
    await put(`${name}.jpg`, name);
    await rm(`${steps}.calls`, { force: true });
    await script(steps, [...first, upright('top right'), layout(0, whole), written('words')]);
    assert.equal(await runOnce(), 0, name);
    assert.deepEqual((await calls()).map((call) => call.split(' > upright > ')[1]), ['sheet', ...(first.length === 2 ? ['turned 270 small'] : []), 'sheet', 'turned 90 small', `turned 90 ${WHOLE}`], name);
    for (const line of log.lines) assert.doesNotMatch(line, /None of them|top left/);
  }
});

test('a photo whose turn stays in doubt is not read, and its note says to turn it', async () => {
  scripted = true;
  await put('page.jpg', 'a spinner');
  await script(steps, [upright('top left'), layout(90, whole), upright('top left'), layout(90, whole), written('made up')]);
  assert.equal(await runOnce(), 1);
  assert.deepEqual((await calls()).map((call) => call.split(' a spinner')[0]), ['turn', 'lay out', 'turn', 'lay out']);
  assert.match(await read('page.jpg.failed.txt'), /Claude could not tell which way up the photo is\. Turn it upright and send it again\./);
  // another go begins with the turn, not with the one that was doubted
  await rm(path.join(dirs.drop, 'page.jpg.failed.txt'));
  await rm(`${steps}.calls`);
  await script(steps, [upright('top right'), layout(0, whole), written('words')]);
  assert.equal(await runOnce(), 0);
  assert.deepEqual((await calls()).map((call) => call.split(' a spinner')[0]), ['turn', 'lay out', 'read']);
  assert.equal(words(await read('page.jpg.txt')), 'words');
});

test('a photo that no sheet gives a turn for is not read', async () => {
  scripted = true;
  await put('page.jpg', 'a blur');
  await script(steps, [{ answer: 'None of them.' }]);
  assert.equal(await runOnce(), 1);
  assert.equal((await calls()).length, 2);
  assert.match(await read('page.jpg.failed.txt'), /could not tell which way up/);
});

test('a doubt stands over a stop, and so does the count of them', async () => {
  scripted = true;
  await put('page.jpg', 'a spinner');
  const stop = { error: 'rate_limit', status: 429 };
  await script(steps, [upright('top left'), layout(90, whole), stop]);
  await runOnce();
  await rm(`${steps}.calls`);
  await script(steps, [upright('top left'), stop]);
  await runOnce();
  await rm(`${steps}.calls`);
  await script(steps, [layout(90, whole), written('made up')]);
  assert.equal(await runOnce(), 1);
  assert.deepEqual(await calls(), ['lay out a spinner > upright > small'], 'the fourth answer is the last');
});

test('a turn that was found is not paid for again after a stop', async () => {
  scripted = true;
  await put('page.jpg', 'a sideways one');
  await script(steps, [upright('top right'), { error: 'rate_limit', status: 429 }]);
  await runOnce();
  assert.deepEqual([(await record('a sideways one')).photo.turn, (await record('a sideways one')).photo.looks], [90, 1]);
  await rm(`${steps}.calls`);
  await script(steps, [layout(0, whole), written('words')]);
  assert.equal(await runOnce(), 0);
  assert.deepEqual(await calls(), ['lay out a sideways one > upright > turned 90 small', `read a sideways one > upright > turned 90 ${WHOLE}`]);
});

/** Reads one photo of one page with these answers for the page, and gives the exit code. */
async function readWith(name: string, answers: object[]): Promise<number> {
  log = logged();
  await put(`${name}.jpg`, `photo ${name}`);
  await rm(`${steps}.calls`, { force: true });
  await script(steps, [layout(0, whole), ...answers]);
  return runOnce();
}

test('an empty answer, or one that says the page cannot be read, is a failure and never a text', async () => {
  const answers = ['', '  \n ', '<page>\n</page>', '<page>\n \n\n</page>\n', '[cannot read]', ' [cannot read]\n', '<page>\n[cannot read]\n</page>'];
  for (const [i, answer] of answers.entries()) {
    assert.equal(await readWith(`${i}`, [{ answer }]), 1, answer);
    assert.deepEqual((await listing()).filter((name) => name.startsWith(`${i}.`)), [`${i}.jpg`, `${i}.jpg.failed.txt`], answer);
    assert.match(await read(`${i}.jpg.failed.txt`), i < 4 ? /Claude gave an empty answer\. It tried 3 times/ : /Claude answered that it cannot read it\. It tried 3 times/, answer);
    assert.equal((await record(`photo ${i}`)).photo.read.length, 0);
    assert.equal((await askedOf(steps)).length, 4, 'the layout is paid for once, and the page three times');
    await rm(path.join(dirs.drop, `${i}.jpg`));
  }
});

test('the page is what stands between the markers, whatever its words, and nothing outside them', async () => {
  const pages: [string, string][] = [
    ['I\'m sorry, but I can\'t transcribe the handwriting in this image.', '<page>\n@\n</page>'],
    ['Unfortunately the image in my head never makes it to the page.', 'Here is the page:\n\n<page>\n@\n</page>\n\nI left nothing out.'],
    ['  indented\n\nand spaced', '```\r\n <page> \r\n@\r\n</page>\r\n```'],
    ['Notes on markup:\n</page>\nends one, and\n<page>\nstarts the next.\n</page>\nMust ring Mum.', '<page>\n@\n</page>'],
    ['the sign <page> in a line of mine', '<page>\n@\n</page>'],
    ['She wrote: [cannot read]', '<page>\n@\n</page>'],
  ];
  for (const [i, [page, answer]] of pages.entries()) {
    assert.equal(await readWith(`${i}`, [{ answer: answer.replace('@', () => page) }]), 0, page);
    assert.equal((await read(`${i}.jpg.txt`)).split('\n\n---\n')[0], page);
    assert.doesNotMatch(await read(`${i}.jpg.txt`), /may not be a copy/);
    assert.equal((await askedOf(steps)).length, 2, page);
  }
});

const DOUBT = /Claude did not mark where (the page|page \d) begins and ends, so (its|that) text may not be a copy of it\./;

test('an answer with no markers is a failed try, and the third in a row is kept with a remark', async () => {
  const bare = ['Dear Mum,', '<page>\ncut off half way', 'and it ends\n</page>', '</page>\nthe wrong way round\n<page>'].map((answer) => ({ answer }));
  assert.equal(await readWith('mended', [bare[0], bare[1], written('Dear Mum, at last')]), 0);
  assert.equal(words(await read('mended.jpg.txt')), 'Dear Mum, at last');
  assert.doesNotMatch(await read('mended.jpg.txt'), DOUBT);
  assert.deepEqual(events('item.try-failed').map(({ error }) => error), Array(2).fill('Claude did not mark where the page begins and ends.'));

  assert.equal(await readWith('kept', [bare[2], bare[3], bare[0]]), 0);
  assert.equal(words(await read('kept.jpg.txt')), 'Dear Mum,');
  assert.match(await read('kept.jpg.txt'), /\nClaude did not mark where the page begins and ends, so its text may not be a copy of it\.\n/);
  assert.equal((await askedOf(steps)).length, 4);

  // two of these and a fault of another kind are three failed tries, and nothing is kept
  assert.equal(await readWith('mixed', [bare[0], { answer: '[cannot read]' }, bare[0], written('never asked for')]), 1);
  assert.deepEqual((await listing()).filter((name) => name.startsWith('mixed')), ['mixed.jpg', 'mixed.jpg.failed.txt']);
  // and another go starts from none
  await rm(path.join(dirs.drop, 'mixed.jpg.failed.txt'));
  await rm(`${steps}.calls`);
  await script(steps, [bare[0], bare[0], written('in the end')]);
  assert.equal(await runOnce(), 0);
  assert.equal(words(await read('mixed.jpg.txt')), 'in the end');
});

test('only the page that was kept without its markers is said to be in doubt', async () => {
  await put('page.jpg', 'a spread');
  await script(steps, [SPREAD, { answer: 'one' }, { answer: 'one' }, { answer: 'one' }, { answer: 'two' }, written('two')]);
  assert.equal(await runOnce(), 0);
  assert.equal(words(await read('page.jpg.txt')), 'one\n\ntwo');
  assert.deepEqual((await read('page.jpg.txt')).match(new RegExp(DOUBT, 'g')), ['Claude did not mark where page 1 begins and ends, so that text may not be a copy of it.']);
});

test('a page with no writing is said to have none', async () => {
  await put('blank.jpg', 'blank');
  await script(steps, [layout(0, whole), written('[no writing]')]);
  assert.equal(await runOnce(), 0);
  assert.equal(words(await read('blank.jpg.txt')), 'There is no writing in this photo.');
  await put('half.jpg', 'half');
  await rm(`${steps}.calls`);
  await script(steps, [SPREAD, written('left page'), written(' [no writing]\n')]);
  assert.equal(await runOnce(), 0);
  assert.equal(words(await read('half.jpg.txt')), 'left page\n\nThere is no writing on page 2.');
  assert.equal(await readWith('bare', [{ answer: '[no writing]' }]), 0);
  assert.equal(words(await read('bare.jpg.txt')), 'There is no writing in this photo.', 'said without the markers');
});

test('a finished page is never paid for twice', async () => {
  await put('page.jpg', 'a spread');
  await script(steps, [layout(0, box(0, 0.1, 0.5, 0.9), box(0.5, 0.2, 1, 0.8), box(0, 0, 1, 1)), written('one'), { hang: true }, written('two'), written('three')]);
  const first = start();
  while ((await askedOf(steps)).length < 3) await new Promise((resolve) => setTimeout(resolve, 20));
  first.stop.abort();
  assert.equal(await first.done, 0);
  const stopped = await record('a spread');
  assert.deepEqual([stopped.state, stopped.tries, stopped.photo.read], ['waiting', 0, ['one']]);
  assert.equal(await runOnce(), 0);
  assert.deepEqual(await calls(), [
    'lay out a spread > upright > small', `read a spread > upright > ${FIRST_CUT}`, `read a spread > upright > ${SECOND_CUT}`,
    `read a spread > upright > ${SECOND_CUT}`, `read a spread > upright > ${WHOLE}`,
  ]);
  assert.equal(words(await read('page.jpg.txt')), 'one\n\ntwo\n\nthree');
  assert.equal(await runOnce(), 0);
  assert.equal((await askedOf(steps)).length, 5);
});

test('tries are counted afresh after the layout and after each page', async () => {
  await put('page.jpg', 'a spread');
  const no = { error: 'invalid_request', status: 400 };
  await script(steps, [no, no, SPREAD, no, no, written('one'), no, no, written('two')]);
  assert.equal(await runOnce(), 0);
  assert.equal(words(await read('page.jpg.txt')), 'one\n\ntwo');
});

test('a photo and a recording of one name, side by side, are both done', async () => {
  await put('memo.m4a', 'a recording');
  await put('memo.JPG', 'a photo');
  await script(steps, [layout(0, whole), written('written')]);
  assert.equal(await runOnce(), 0);
  assert.deepEqual(await listing(), ['memo.JPG', 'memo.JPG.txt', 'memo.m4a', 'memo.m4a.txt']);
  assert.equal(words(await read('memo.JPG.txt')), 'written');
  assert.equal(words(await read('memo.m4a.txt')), 'words of call 1');
});

test('every kind of photo is taken', async () => {
  for (const suffix of ['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif']) await put(`a.${suffix}`, `a ${suffix}`);
  await script(steps, [written('words')]);
  assert.equal(await runOnce(), 0);
  assert.equal((await listing()).filter((name) => name.endsWith('.txt')).length, 6);
});

test('a claude that is not there ends the run and counts against no photo', async () => {
  await put('page.jpg', 'a photo');
  config = { ...config, claude: { program: path.join(dirs.root, 'no-claude'), lead: [] } };
  await assert.rejects(runOnce(), (e: unknown) => e instanceof ProgramError && e.fault === 'missing');
  assert.equal((await record('a photo')).tries, 0);
});

test('without --claude photos are left alone, with one line saying why, and are done once it is given', async () => {
  const given = config.claude;
  config = { ...config, claude: null };
  for (const name of ['a.jpg', 'b.heic', 'memo.m4a']) await put(name, name);
  await script(steps, [written('words')]);
  assert.equal(await runOnce(), 0);
  assert.deepEqual(await listing(), ['a.jpg', 'b.heic', 'memo.m4a', 'memo.m4a.txt']);
  assert.deepEqual(await readdir(path.join(dirs.store, 'items')), [sha('memo.m4a')], 'no photo is taken into the store');
  const lines = log.lines.map((line) => JSON.parse(line));
  assert.deepEqual(lines.filter(({ msg }) => msg === 'photos.left-alone').map(({ reason }) => reason), ['no --claude was given, so photos stay where they are until it is']);
  assert.ok(!lines.some(({ msg }) => msg === 'file.unknown-type' || msg === 'item.try-failed'));
  config = { ...config, claude: given };
  log = logged();
  assert.equal(await runOnce(), 0);
  assert.deepEqual(await listing(), ['a.jpg', 'a.jpg.txt', 'b.heic', 'b.heic.txt', 'memo.m4a', 'memo.m4a.txt']);
  assert.ok(!log.events().includes('photos.left-alone'));
});

test('a photo begun with --claude is left as it stands without it', async () => {
  await put('page.jpg', 'a spread');
  await script(steps, [SPREAD, { hang: true }, written('words')]);
  const first = start();
  while ((await askedOf(steps)).length < 2) await new Promise((resolve) => setTimeout(resolve, 20));
  first.stop.abort();
  await first.done;
  const given = config.claude;
  config = { ...config, claude: null };
  const without = start();
  assert.equal(await without.done, 0);
  assert.equal(without.sleeps(), 0, '--once does not wait for it');
  assert.deepEqual([(await record('a spread')).state, (await record('a spread')).tries], ['waiting', 0]);
  assert.deepEqual(await listing(), ['page.jpg']);
  config = { ...config, claude: given };
  assert.equal(await runOnce(), 0);
  assert.equal((await askedOf(steps)).length, 4, 'the layout is not asked again');
});

test('a text already in the store is delivered without --claude', async () => {
  await put('page.jpg', 'a photo');
  await script(steps, [layout(0, whole), written('words')]);
  await runOnce();
  await rm(path.join(dirs.drop, 'page.jpg.txt'));
  await writeFile(path.join(itemDir('a photo'), 'record.json'), JSON.stringify({ ...await record('a photo'), state: 'waiting', text: null }));
  config = { ...config, claude: null };
  assert.equal(await runOnce(), 0);
  assert.deepEqual(await listing(), ['page.jpg', 'page.jpg.txt']);
});

test('the notes beside photos are not mistaken for files of an unknown kind', async () => {
  for (const name of ['a.jpg.txt', 'a.jpg.failed.txt', 'a.HEIC.waiting.txt', 'a.webp.waiting (2).txt', 'memo.m4a.waiting.txt']) await put(name, 'a note');
  for (const claude of [config.claude, null]) {
    config = { ...config, claude };
    assert.equal(await runOnce(), 0);
  }
  assert.ok(!log.events().includes('file.unknown-type'));
});

test('a photo that has lost its record and its name is called a photo', async () => {
  await put('page.jpg', 'a photo');
  const given = config.claude;
  // the run takes the photo into the store and then cannot start claude
  config = { ...config, claude: { program: path.join(dirs.root, 'no-claude'), lead: [] } };
  await assert.rejects(runOnce());
  config = { ...config, claude: given };
  await rm(path.join(itemDir('a photo'), 'record.json'));
  await rm(path.join(itemDir('a photo'), 'taken.json'));
  await rm(path.join(dirs.drop, 'page.jpg'));
  await script(steps, [layout(0, whole), written('words')]);
  assert.equal(await runOnce(), 0);
  assert.deepEqual(await listing(), [`photo ${sha('a photo').slice(0, 12)}.jpg.txt`]);
});

const LIMIT = { error: 'rate_limit', status: 429, message: 'API Error: Request rejected (429)' };
const MINUTE = 60_000;
const events = (msg: string) => log.lines.map((line) => JSON.parse(line)).filter((line) => line.msg === msg);

/** Looks every five minutes, and notes at what minute after the first call each call was made. */
function timed(onMinute: (minute: number) => unknown, limit: number) {
  config = { ...config, once: false, everySeconds: 300 };
  const at: number[] = [];
  let first: number | null = null;
  const run = start(async () => {
    if (first !== null) await onMinute((clock - first) / MINUTE);
  }, limit, async (command, args, options) => {
    if (args.includes('--system-prompt') && (scripted || !isSheet(args, options.input))) {
      first ??= clock;
      at.push((clock - first) / MINUTE);
    }
    return fakeRun(command, args, options);
  });
  return { ...run, at };
}

test('claude out of reach is waited for, five minutes and doubling to six hours, and uses up no try', async () => {
  scripted = true;
  await put('page.jpg', 'a photo');
  await script(steps, [LIMIT]);
  const run = timed((minute) => { if (minute === 1400) run.stop.abort(); }, 400);
  await run.done;
  assert.deepEqual(run.at, [0, 5, 15, 35, 75, 155, 315, 635, 995, 1355]);
  const item = await record('a photo');
  assert.deepEqual([item.state, item.tries, item.photo], ['waiting', 0, null]);
  assert.deepEqual(await listing(), ['page.jpg'], 'no note within the day');
  assert.deepEqual(events('claude.waiting').map(({ reason }) => reason), ['Claude\'s usage limit has been reached, or the account has no credit left.']);
  assert.deepEqual(events('claude.still-waiting').map(({ nextTryMs }) => nextTryMs / MINUTE), [10, 20, 40, 80, 160, 320, 360, 360, 360], 'each try in vain says when the next is');
  assert.equal(events('claude.back').length, 0);
  assert.equal(events('item.try-failed').length, 0);
});

test('when claude answers again the waiting is over, and the next wait starts from five minutes', async () => {
  await put('page.jpg', 'a spread');
  await script(steps, [LIMIT, LIMIT, LIMIT, SPREAD, LIMIT, LIMIT, written('one'), written('two')]);
  const run = timed((minute) => { if (minute === 60) run.stop.abort(); }, 40);
  await run.done;
  assert.deepEqual(run.at, [0, 5, 15, 35, 35, 40, 50, 50]);
  assert.equal(words(await read('page.jpg.txt')), 'one\n\ntwo');
  assert.equal((await record('a spread')).tries, 0);
  assert.equal(events('claude.waiting').length, 2, 'once at the start of each wait');
  assert.equal(events('claude.back').length, 2, 'and once at the end');
});

test('a photo\'s own fault is an answer too, and ends the wait', async () => {
  await put('page.jpg', 'a photo');
  await script(steps, [LIMIT, LIMIT, { error: 'invalid_request', status: 400 }, LIMIT, layout(0, whole), written('words')]);
  const run = timed((minute) => { if (minute === 60) run.stop.abort(); }, 40);
  await run.done;
  assert.deepEqual(run.at, [0, 5, 15, 20, 25, 25], 'the next wait is five minutes again');
  assert.equal(events('claude.back').length, 2);
  assert.equal(events('item.try-failed').length, 1);
});

test('recordings go on while photos wait', async () => {
  await put('page.jpg', 'a photo');
  await script(steps, [LIMIT]);
  const run = timed(async (minute) => {
    if (minute === 20) await put('memo.m4a', 'a recording');
    // well before the next try for the photo, so the wait is still on
    if (minute === 30) run.stop.abort();
  }, 40);
  await run.done;
  assert.deepEqual(run.at, [0, 5, 15]);
  assert.deepEqual(await listing(), ['memo.m4a', 'memo.m4a.txt', 'page.jpg']);
});

const waitingNote = (name: string) => `Scribe is still waiting to read "${name}". Claude's usage limit has been reached, or the account has no credit left. It has waited for a day and goes on trying. Scribe removes this note when the text is there, unless the note has been changed.\n`;

test('after a day of waiting a note beside each photo says why, and goes once the text is there', async () => {
  scripted = true;
  await put('a.jpg', 'first photo');
  await put('b.jpg', 'second photo');
  await script(steps, [LIMIT]);
  const seen: Record<number, string[]> = {};
  const run = timed(async (minute) => {
    if (minute === 1435 || minute === 1445) seen[minute] = await listing();
    if (minute === 1450) {
      assert.equal(await read('a.jpg.waiting.txt'), waitingNote('a.jpg'));
      assert.equal(await read('b.jpg.waiting.txt'), waitingNote('b.jpg'), 'also for one that was never tried');
    }
    if (minute === 1500) run.stop.abort();
  }, 400);
  await run.done;
  assert.deepEqual(seen, { 1435: ['a.jpg', 'b.jpg'], 1445: ['a.jpg', 'a.jpg.waiting.txt', 'b.jpg', 'b.jpg.waiting.txt'] });
  assert.equal(events('waiting-note.written').length, 2);
  // a restart asks at once, and the texts take the notes' place
  await writeFile(path.join(dirs.drop, 'b.jpg.waiting.txt'), `${waitingNote('b.jpg')}I signed in again.\n`);
  await script(steps, [UPRIGHT, layout(0, whole), written('one'), UPRIGHT, layout(0, whole), written('two')]);
  await rm(`${steps}.calls`);
  config = { ...config, once: true };
  let atFirstSleep = 0;
  const second = start(async (sleeps) => {
    if (sleeps === 1) atFirstSleep = (await askedOf(steps)).length;
  });
  assert.equal(await second.done, 0);
  assert.equal(atFirstSleep, 6, 'both were asked about before there was any waiting');
  assert.deepEqual(await listing(), ['a.jpg', 'a.jpg.txt', 'b.jpg', 'b.jpg.txt', 'b.jpg.waiting.txt'], 'a changed note is the person\'s');
});

test('the day counts from when the photo began to wait, over restarts, and a note deleted stays deleted', async () => {
  await put('page.jpg', 'a photo');
  await script(steps, [LIMIT]);
  const first = timed((minute) => { if (minute === 1200) first.stop.abort(); }, 400);
  await first.done;
  assert.deepEqual(await listing(), ['page.jpg']);
  clock += 4 * 60 * MINUTE;
  const second = timed((minute) => { if (minute === 10) second.stop.abort(); }, 40);
  await second.done;
  assert.deepEqual(await listing(), ['page.jpg', 'page.jpg.waiting.txt']);
  await rm(path.join(dirs.drop, 'page.jpg.waiting.txt'));
  const third = timed((minute) => { if (minute === 30) third.stop.abort(); }, 40);
  await third.done;
  assert.deepEqual(await listing(), ['page.jpg']);
});

test('a note that cannot be removed is tried again, and the text is not written twice', async () => {
  await put('page.jpg', 'a photo');
  await script(steps, [LIMIT]);
  const first = timed((minute) => { if (minute === 1445) first.stop.abort(); }, 400);
  await first.done;
  await script(steps, [layout(0, whole), written('words')]);
  await rm(`${steps}.calls`);
  config = { ...config, once: true, everySeconds: 60 };
  const real = fs.promises.unlink;
  let held = true;
  mock.method(fs.promises, 'unlink', async (file: string) => {
    if (held && file.endsWith('.waiting.txt')) throw Object.assign(new Error('held'), { code: 'EACCES', syscall: 'unlink' });
    return real(file);
  });
  syncBuiltinESMExports();
  try {
    assert.equal(await runOnce(), 1, 'it gives up while the note is held');
    assert.deepEqual(await listing(), ['page.jpg', 'page.jpg.txt', 'page.jpg.waiting.txt']);
    assert.equal(events('waiting-note.not-removed').length, 1, 'said once');
    held = false;
    assert.equal(await runOnce(), 0);
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.deepEqual(await listing(), ['page.jpg', 'page.jpg.txt']);
  assert.equal((await askedOf(steps)).length, 2);
});

test('a photo that alone is turned away does not hold the others back', async () => {
  await put('a.jpg', 'first photo');
  await put('b.jpg', 'second photo');
  // the first call is the first photo's, and so is the last
  await script(steps, [{ error: 'server_error', status: 500 }, layout(0, whole), written('two'), { error: 'server_error', status: 500 }]);
  const run = timed((minute) => { if (minute === 25) run.stop.abort(); }, 40);
  await run.done;
  assert.deepEqual(await listing(), ['a.jpg', 'b.jpg', 'b.jpg.txt']);
  assert.deepEqual(run.at, [0, 5, 5, 5, 10, 20]);
});

test('--once goes on waiting for a photo, and ends when it is done', async () => {
  await put('page.jpg', 'a photo');
  await script(steps, [LIMIT, LIMIT, layout(0, whole), written('words')]);
  const run = start();
  assert.equal(await run.done, 0);
  assert.equal(run.sleeps(), 1 + 5 + 10, 'one look to settle, then five minutes of waiting and then ten');
  assert.deepEqual(await listing(), ['page.jpg', 'page.jpg.txt']);
});

/** Refuses each write of a photo's record that `when` picks, as a full disk does, while the body runs. */
async function refusing(when: () => boolean, body: () => Promise<void>): Promise<void> {
  const real = fs.promises.rename;
  mock.method(fs.promises, 'rename', async (from: string, to: string) => {
    if (to.endsWith('record.json') && when()) throw Object.assign(new Error('full'), { code: 'ENOSPC', syscall: 'write' });
    return real(from, to);
  });
  syncBuiltinESMExports();
  try {
    await body();
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
}

/** Runs scribe so many times over, each for four looks so far apart that no wait for claude is still on. */
async function restarted(times: number, run?: RunProgram, onStart: (stop: AbortController) => void = () => {}): Promise<void> {
  config = { ...config, once: false, everySeconds: 6 * 3600 };
  for (let i = 0; i < times; i += 1) {
    const { done, stop } = start(() => {}, 4, run);
    onStart(stop);
    await done;
  }
}

test('whatever fails, over restarts too, claude is asked no more than five questions for one step', async () => {
  scripted = true;
  let begun = false;
  let answered = false;
  const full: RunProgram = async (command, args, options) => {
    if (command === FFMPEG) return fakeRun(command, args, options);
    begun = true;
    answered = false;
    try {
      return await fakeRun(command, args, options);
    } finally {
      answered = true;
    }
  };
  let stop: AbortController;
  const cutOff: RunProgram = async (command, args, options) => {
    if (command === FFMPEG) return fakeRun(command, args, options);
    const asked = (await askedOf(steps)).length;
    const running = fakeRun(command, args, options);
    running.catch(() => {});
    while ((await askedOf(steps)).length === asked) await new Promise((resolve) => setTimeout(resolve, 10));
    stop.abort();
    return running;
  };
  const answer = [UPRIGHT];
  // [what goes wrong, what claude does, how scribe is run, whether a photo's record can be saved, how many are asked]
  const ways: [string, object[], () => Promise<void>, () => boolean, number][] = [
    ['nothing can be saved once claude was asked', answer, () => restarted(1, full), () => begun, 1],
    ['no answer can be saved, and scribe is started again each time', answer, () => restarted(8, full, () => { answered = false; }), () => answered, 5],
    ['scribe is stopped while each question is out', [{ hang: true }], () => restarted(8, cutOff, (s) => { stop = s; }), () => false, 5],
    ['each answer is cut off and the rest then turned away', [{ before: 'half', ...LIMIT }], () => restarted(3), () => false, 5],
    ['each answer is a fault', [{ error: 'invalid_request', status: 400 }], () => restarted(3), () => false, 3],
  ];
  for (const [i, [what, does, go, refused, asked]] of ways.entries()) {
    await rm(`${steps}.calls`, { force: true });
    await rm(path.join(dirs.drop, `${i - 1}.jpg`), { force: true });
    if (i > 0) await rm(itemDir(ways[i - 1][0]), { recursive: true });
    await put(`${i}.jpg`, what);
    await script(steps, does);
    [begun, answered] = [false, false];
    await refusing(refused, go);
    assert.equal((await calls()).length, asked, what);
    if (asked === 1) continue;
    // the first start after the trouble says that it has given up, and asks nothing more
    await restarted(1);
    assert.equal((await calls()).length, asked, what);
    assert.equal((await record(what)).state, 'failed', what);
    assert.match(await read(`${i}.jpg.failed.txt`), asked === 5 ? /asked about the same part of it 5 times, and no answer could be kept\. It tried 5 times/ : /It tried 3 times/, what);
  }
  // the person asks for another go
  await rm(path.join(dirs.drop, '4.jpg.failed.txt'));
  await script(steps, [...Array((await calls()).length).fill({}), UPRIGHT, layout(0, whole), written('words')]);
  await restarted(1);
  assert.equal(words(await read('4.jpg.txt')), 'words');
});

test('a question that cannot be counted is not asked: photos wait, and no photo is blamed', async () => {
  await put('a.jpg', 'first photo');
  await put('b.jpg', 'second photo');
  await script(steps, [layout(0, whole), written('one'), layout(0, whole), written('two')]);
  let room = false;
  let asked = 0;
  const taken = () => ['first photo', 'second photo'].every((content) => fs.existsSync(path.join(itemDir(content), 'record.json')));
  config = { ...config, once: false };
  await refusing(() => taken() && !room, async () => {
    const run = start(async (sleeps) => {
      if (sleeps === 30) asked = (await askedOf(steps)).length;
      room = sleeps >= 30;
      if (sleeps === 50) run.stop.abort();
    }, 60);
    await run.done;
  });
  assert.equal(asked, 0, 'nothing is asked while nothing can be saved');
  assert.equal((await calls()).length, 4);
  assert.deepEqual(await listing(), ['a.jpg', 'a.jpg.txt', 'b.jpg', 'b.jpg.txt']);
  assert.deepEqual(events('claude.waiting').map(({ reason }) => reason), ['Scribe cannot save its work in the store. The disk may be full.']);
  assert.equal(events('item.try-failed').length, 0);
});

test('an answer that cannot be saved is held, and only the saving is tried again', async () => {
  scripted = true;
  for (const [name, last] of [['turn.jpg', 1], ['layout.jpg', 2], ['page.jpg', 3]] as const) {
    log = logged();
    await put(name, name);
    await rm(`${steps}.calls`, { force: true });
    await script(steps, [UPRIGHT, layout(0, whole), written('words')]);
    let room = false;
    let asks = 0;
    const run: RunProgram = async (command, args, options) => {
      if (command !== FFMPEG) asks += 1;
      return fakeRun(command, args, options);
    };
    config = { ...config, once: false };
    await refusing(() => asks === last && !room, async () => {
      const looking = start(async (sleeps) => {
        if (sleeps === 10) {
          assert.equal((await calls()).length, last, name);
          // the file is dropped again under another name, which is saved while the answer is still held
          room = true;
          await put(`again ${name}`, name);
        }
        if (sleeps === 14) looking.stop.abort();
      }, 20, run);
      await looking.done;
    });
    assert.equal((await calls()).length, 3, name);
    assert.equal(words(await read(`${name}.txt`)), 'words');
    assert.deepEqual((await record(name)).names, [name, `again ${name}`]);
    assert.equal(events('item.try-failed').length, 0);
    await rm(path.join(dirs.drop, name));
    await rm(path.join(dirs.drop, `again ${name}`));
  }
});

test('a photo with nothing left to ask is finished while others wait for claude', async () => {
  scripted = true;
  // both are taken at one look, and then done in the order of their contents' hashes
  const [first, second] = ['one photo', 'another photo'].sort((a, b) => sha(a).localeCompare(sha(b)));
  await put('first.jpg', first);
  await put('second.jpg', second);
  await script(steps, [UPRIGHT, layout(0, whole), written('words')]);
  let asks = 0;
  let room = false;
  const seen: Record<number, string[]> = {};
  config = { ...config, once: false };
  await refusing(() => asks === 3 && !room, async () => {
    const run = start(async (sleeps) => {
      if (sleeps === 4) room = true;
      if (sleeps === 4 || sleeps === 5) seen[sleeps] = await listing();
      if (sleeps === 5) run.stop.abort();
    }, 40, async (command, args, options) => {
      if (command !== FFMPEG) asks += 1;
      return fakeRun(command, args, options);
    });
    await run.done;
  });
  assert.equal(events('claude.waiting').length, 1);
  assert.deepEqual(seen, { 4: ['first.jpg', 'second.jpg'], 5: ['first.jpg', 'first.jpg.txt', 'second.jpg'] });
});
