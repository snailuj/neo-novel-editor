// Rules, for notes begun from links and with no name, after any run of typing, leaving, coming back,
// saves that fail or whose answer is lost, the same note made or deleted somewhere else, and windows
// closed and opened again:
// - No-Word-Lost: a word typed is on the page, kept, or in a file, until the writer takes it out or
//   chooses the file's text; and with an answer again it is in its note's file;
// - No-Word-Doubled: it is in one file at most, and once in it, and once on the page;
// - Nothing-Written-Over: a file somebody else made stays as they made it until the writer chooses;
// - No-Trace-Unstarted: no file is asked for with nothing typed, but one the writer has made again;
// - A-New-Name-Takes-No-Alias: with an answer, no file is made by a name another note goes by;
// - A-Deleted-Note-Stays-Deleted: no file is made again but by the button that says so;
// - No-Other-File: the files the writer only passed through are never written.
// Each word is one of its own, so it can be counted wherever it is. Steps are picked by a seeded
// generator, so a failure names the run that made it, with its steps.
import { expect, it, mock } from './note-editor/kit.ts';
import { random } from './server/prose.ts';
import { after, Library, linesOf, NeoWindow, note, turns, type Way } from './starting-support.ts';

/** START_RUNS=1000 runs more of them, from START_SEED. */
const RUNS = Number(process.env.START_RUNS ?? 40);
const FIRST = Number(process.env.START_SEED ?? 1);
const STEPS = 30;
const HOME = 'inbox/Quay.html';
const PASSED = 'sources/Tollen.html';
const LINKS = ['[[Night Ferry]]', '[[Who holds the lamp?]]', '<a href="../lore/Moon%20Pull.html">'];
const MOON = 'lore/Moon goddess.html';
const MOONS = ['Night Ferry', 'Who holds the lamp', 'Who holds the lamp?', 'Moon Pull'];
const IDS = ['inbox/Night Ferry.html', 'inbox/Who holds the lamp.html', 'lore/Moon Pull.html'];

const seen = { made: 0, lost: 0, failed: 0, twin: 0, gone: 0, offered: 0, untouched: 0, unnamed: 0, chose: 0, cleared: 0, numbered: 0, waited: 0 };
const times = (text: string, word: string) => text.split(new RegExp(`\\b${word}\\b`)).length - 1;

async function run(seed: number) {
  const r = random(seed);
  const pick = <T>(list: readonly T[]) => list[Math.floor(r() * list.length)]!;
  localStorage.clear();
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: new Date(2026, 11, 24, 22, 47).getTime() });
  const library = new Library({ [HOME]: note('Quay', `<p>${LINKS[0]} ${LINKS[1]} ${LINKS[2]}the moon</a></p>`), [PASSED]: note('Tollen', '<p>A fair.</p>') });
  const first = new Map(library.files);
  let neo = new NeoWindow(library);
  await neo.start();
  await neo.pane.open(HOME);
  await turns();

  const steps: string[] = [];
  /** The text of each file somebody deleted that the writer's window knew was there, until it is made again as it says; and how many changes had been asked for as a window last closed, which has no time to read the names. */
  const deleted = new Map<string, string>();
  let [checked, unread] = [0, 0];
  /** The writer's words, less those they took out or gave up; and somebody else's, less those the writer chose against. */
  const live = new Set<string>();
  const theirs = new Map<string, string>();
  let words = 0;

  const onPage = () => (neo.shown && neo.text) || '';
  const inFiles = (word: string) => [...library.files].filter(([, html]) => times(html, word));
  const forget = (text: string) => { for (const word of live) if (times(text, word)) live.delete(word); };
  const say = () => `run ${seed}\n${steps.join('\n')}\npage ${neo.shown}: ${JSON.stringify(neo.text)}\nkept ${JSON.stringify(localStorage)}\nfiles ${JSON.stringify([...library.files], null, 1)}`;
  const check = (ok: unknown, what: string) => { if (!ok) throw new Error(`${what}\n${say()}`); };

  function hold() {
    const stored = JSON.stringify(localStorage);
    for (const word of live) {
      const files = inFiles(word);
      check(onPage().includes(word) || files.length || times(stored, word), `${word} is lost`);
      check(files.length <= 1 && files.every(([, html]) => times(linesOf(html).join('\n'), word) === 1), `${word} is doubled in the files`);
      check(times(linesOf(onPage()).join('\n'), word) <= 1, `${word} is doubled on the page`);
    }
    for (const [word, id] of theirs) check(library.files.get(id)?.includes(word), `${word}, which somebody else wrote, is written over`);
    for (const [id, html] of first) check(library.files.get(id) === html, `${id} was written`);
    for (const { channel, id, html } of library.asked) check(channel !== 'pages.create' || /\bw\d+\b/.test(html) || steps.includes('Save as a new note'), `${id} was made with nothing typed`);
  }

  function made() {
    for (const [i, { channel, id, html, made: is, way, other }] of library.asked.entries()) {
      if (i < checked || channel !== 'pages.create' || !is) continue;
      check(!(html.match(/\bw\d+\b/g) ?? []).some((word) => times(deleted.get(id) ?? '', word)), `${id} was deleted, and is made again unasked`);
      check(!other || way !== 'through' || i < unread, `${id} takes a name of ${other}`);
      seen.numbered += Number(/ 2\.html$/.test(id));
    }
    checked = library.asked.length;
  }

  const start = async () => {
    if (neo.shown !== HOME) { await neo.pane.open(HOME); await turns(); }
    if (neo.shown === HOME) await neo.follow(pick(LINKS));
  };
  const reopen = async (lands: boolean) => {
    await neo.close(lands);
    unread = library.asked.length;
    neo = new NeoWindow(library);
    await neo.start();
    if (neo.shown === null) await neo.pane.open(HOME);
    await turns();
  };
  /** A note for somebody else to act on, which is most often the one the writer is at. */
  const aimed = () => (neo.shown && !first.has(neo.shown) && r() < 0.8 ? neo.shown : pick(IDS));
  /** One of a note's buttons pressed: the writer's word on which text stands. */
  const choose = async () => {
    const button = ['Save again', 'Save as a new note', 'Keep what I typed', 'Use the file\'s text'].filter((words) => neo.button(words));
    if (!button.length) return;
    const words = pick(button);
    steps.push(words);
    if (words === 'Save as a new note') deleted.delete(neo.shown!);
    if (words === 'Use the file\'s text') forget(onPage());
    if (words === 'Keep what I typed') for (const [word, id] of theirs) if (id === neo.shown) theirs.delete(word);
    seen.chose += Number(/^(?:Keep|Use) /.test(words));
    await neo.press(words);
  };

  const type = async () => {
    if (neo.shown === HOME) await start();
    if (first.has(neo.shown ?? HOME) || !neo.text) return;
    const word = `w${++words}`;
    live.add(word);
    steps.push(word);
    if (r() < 0.8 || !neo.text.includes('<h1></h1>')) neo.typeAtEnd(` ${word}`);
    else neo.type(` ${word}`);
    await turns();
  };

  const does: [number, string, () => Promise<void>][] = [
    [6, 'a link', start],
    [1, 'a note with no name', async () => { await neo.pane.start({}); await turns(); seen.unnamed++; }],
    [9, 'typed', type],
    [1, 'taken out', async () => {
      if (first.has(neo.shown ?? HOME) || !neo.text) return;
      seen.cleared++;
      const before = onPage();
      neo.clear();
      // where a file stood against it, that file's text has come in its place, and may hold them
      for (const word of [...live, ...theirs.keys()]) if (times(before, word) && !times(onPage(), word)) { live.delete(word); theirs.delete(word); }
      await turns();
    }],
    [5, 'a moment', () => after(pick([100, 500, 800, 1600]))],
    [2, 'a while', () => after(16_000)],
    [3, 'the way', async () => { library.way = pick<Way>(['through', 'through', 'away', 'lost']); steps.push(library.way); }],
    [2, 'made elsewhere', async () => {
      const id = aimed();
      if (library.files.has(id)) return;
      const word = `t${++words}`;
      steps.push(`${id} ${word}`);
      deleted.delete(id);
      theirs.set(word, id);
      library.files.set(id, note('Theirs', `<p>${word}</p>`));
    }],
    [3, 'deleted elsewhere', async () => {
      const id = aimed();
      const html = library.files.get(id);
      if (html === undefined) return;
      steps.push(id);
      if (library.asked.some((a) => a.id === id && a.made && a.way === 'through')) deleted.set(id, html);
      library.files.delete(id);
      // what was in it goes with it; what of it is on the page or kept may be written again
      forget(html);
      for (const [word, at] of theirs) if (at === id) theirs.delete(word);
      // the writer finds out as the next words are saved
      if (id === neo.shown && r() < 0.7) await type();
    }],
    [2, 'other names', async () => {
      const names = MOONS.filter(() => r() < 0.4);
      steps.push(names.join());
      const html = note('Moon goddess', '<p>The moon.</p>').replace('<body>', `${names.map((name) => `<meta name="aliases" content="${name}">\n`).join('')}<body>`);
      library.files.set(MOON, html);
      first.set(MOON, html);
    }],
    // a link clicked, or a note's first save, while the names have no answer, and something more before they come
    [3, 'the names wait', async () => {
      const clicks = neo.shown === HOME;
      const release = library.hold('pages.names');
      if (clicks) await neo.follow(pick(LINKS));
      else await after(800);
      const names = clicks ? ['a moment', 'the window is come to'] : ['typed', 'taken out', 'made elsewhere', 'deleted elsewhere'];
      for (const name of [pick(names), pick(names)]) {
        steps.push(name);
        await does.find(([, at]) => at === name)![2]();
      }
      seen.waited++;
      await release();
    }],
    [2, 'back', async () => { await neo.pane.back(); await turns(); }],
    [1, 'forward', async () => { await neo.pane.forward(); await turns(); }],
    [1, 'another page', async () => { await neo.pane.open(PASSED); await turns(); }],
    [1, 'to the book and back', async () => { await neo.move(false); await neo.move(true); }],
    [1, 'the window is come to', async () => { window.dispatchEvent(new Event('focus')); await turns(); }],
    [2, 'closed', async () => { const lands = r() < 0.5; steps.push(String(lands)); await reopen(lands); }],
    [3, 'a button', choose],
    [4, 'an offer', async () => { if (neo.button('Open it')) { seen.offered++; await neo.press('Open it'); } }],
  ];
  // in some runs nobody types a word
  const quiet = seed % 10 === 0;
  const all = does.filter(([, name]) => !quiet || !['typed', 'made elsewhere', 'the names wait'].includes(name)).flatMap(([weight, ...step]) => Array.from({ length: weight }, () => step));

  hold();
  for (let i = 0; i < STEPS; i++) {
    const [name, step] = pick(all);
    steps.push(name);
    await step();
    made();
    seen.lost += Number(library.way === 'lost' && library.asked.at(-1)?.made === true);
    seen.failed += Number(!!neo.alert);
    seen.twin += Number(!!neo.button('Keep what I typed'));
    seen.gone += Number(!!neo.button('Save as a new note'));
    hold();
  }

  // the server answers again, and the writer goes to every note there are words for
  steps.push('-- settled');
  library.way = 'through';
  const settle = async () => {
    for (let i = 0; i < 3; i++) await after(16_000);
    while (neo.button('Keep what I typed') || neo.button('Save as a new note')) await choose();
    for (let i = 0; i < 3; i++) await after(1000);
    hold();
  };
  await settle();
  await neo.pane.open(HOME);
  await turns();
  for (let i = 0; i < 9 && neo.button('Open it'); i++) {
    await neo.press('Open it');
    await settle();
    await neo.pane.open(HOME);
    await turns();
  }
  for (const id of [...library.files.keys()].filter((at) => !first.has(at))) {
    await neo.pane.open(id);
    await turns();
    await settle();
  }
  await neo.pane.open(HOME);
  await turns();
  made();
  check(!neo.offers.length, 'words are still offered with nothing in their way');
  hold();
  const beside = Object.keys(localStorage).filter((name) => !name.includes('drafts')).map((name) => localStorage.getItem(name)).join('\n');
  for (const word of live) check(inFiles(word).length === 1 || times(beside, word), `${word} is in no file`);
  check(!Object.keys(JSON.parse(localStorage.getItem('hoard-note-drafts v') ?? '{}') as object).length, 'words are still kept that are saved');
  seen.made += library.asked.filter((a) => a.channel === 'pages.create' && a.made).length;
  seen.untouched += Number(library.files.size === first.size);
  await neo.close(false);
  mock.timers.reset();
}

it('no word is lost, doubled or written over, and no file is made with nothing typed, whatever comes between', async () => {
  for (let seed = FIRST; seed < FIRST + RUNS; seed++) await run(seed);
  if (process.env.START_RUNS) console.log(JSON.stringify(seen));
  for (const [what, n] of Object.entries(seen)) expect([what, n > 0]).toEqual([what, true]);
});
