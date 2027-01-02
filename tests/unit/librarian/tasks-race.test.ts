// Rule: a task command never writes over bytes it has not read. Commands on one library run
// one at a time, and a save that lands while one is at work is read and kept.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { type TestContext, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { main } from '../../../src/librarian/cli.ts';
import { setTaskDeps } from '../../../src/librarian/cli-tasks.ts';
import { lockFileOf, writeAtomic } from '../../../src/librarian/vault-fs.ts';
import { page, sweepVault } from './sweep-support.ts';
import { BACKLOG, BOX, DONE, TICKED, backlog, doneNote, li, tasksVault } from './tasks-support.ts';

const CLI = path.resolve('src/librarian/cli.ts');
const NOTE = 'inbox/Shed Jobs.html';
const CHAPTER = 'book-one/chapters/ch_1.html';
const MARKS = '.neo/book-one/chapters/ch_1.json';

/** A command in a process of its own. */
const apart = (root: string, ...argv: string[]) => new Promise<{ code: number | null; out: string }>((resolve) => {
  const child = spawn(process.execPath, [CLI, 'tasks', ...argv, '--vault', root]);
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  child.on('close', (code) => resolve({ code, out }));
});

test('commands run at once on one library lose no line and no task', async (t) => {
  const v = sweepVault(t, { [NOTE]: page('<p>Oil the gate #todo</p>') },
    backlog({ New: [li('Dig the drain', 'aaaa1'), li('Fell the ash', 'aaaa2'), li('Keep this', 'aaaa3')] }));
  const adds = Array.from({ length: 12 }, (_, i) => `Job number ${i}`);
  const got = await Promise.all([
    ...adds.map((words) => apart(v.root, 'add', words)),
    apart(v.root, 'sweep'), apart(v.root, 'done', 'aaaa1'), apart(v.root, 'retire', 'aaaa2'), apart(v.root, 'set', 'aaaa3', '--due', '2027-05-05'),
  ]);
  assert.deepEqual(got.filter((r) => r.code !== 0), []);
  const count = (note: string, words: string) => note.split(`> ${words} <code>`).length - 1;
  for (const words of [...adds, 'Oil the gate', 'Dig the drain', 'Keep this']) assert.equal(count(v.tasks(), words), 1, words);
  assert.deepEqual([count(v.tasks(), 'Fell the ash'), count(v.done(), 'Fell the ash')], [0, 1]);
  assert.match(v.tasks(), /<input type="checkbox" checked> Dig the drain <code>done:/);
  assert.match(v.tasks(), /> Keep this <code>due:2027-05-05 aaaa3</);
});

// ---- a save that lands between a command's read and its write -------------------------------

const SAVED = li('Saved meanwhile', 'zz1sv');
// in the done note a ticked one: an open line there is put back under New
const FILED_SAVE = li('Saved meanwhile', 'done:2027-03-01 zz1sv', TICKED);
const AT = '2027-03-01T00:00:00.000Z';
/** A comment the writer leaves on the chapter. */
const WRITERS = {
  id: 'm-writer', kind: 'comment', anchor: { exact: 'Check', prefix: '', suffix: ' the', pIdx: 0, off: 0, commit: null },
  state: 'open', created: { who: 'author', at: AT }, thread: [{ id: 'm-writer-0', who: 'author', at: AT, body: 'Mine' }], history: [],
};
/** What a person does to each file while a command is at work, and what must be there after. */
const SAVES: Record<string, { save: (text: string) => string; kept: string }> = {
  [BACKLOG]: { save: (text) => text.replace('</ul>', `${SAVED}\n</ul>`), kept: SAVED },
  [DONE]: { save: (text) => text.replace('</ul>', `${FILED_SAVE}\n</ul>`), kept: FILED_SAVE },
  [NOTE]: { save: (text) => text.replace('<p>Rain', '<p>Sleet'), kept: '<p>Sleet' },
  [MARKS]: {
    save: (text) => {
      const data = JSON.parse(text) as { marks: unknown[] };
      data.marks.push(WRITERS);
      return `${JSON.stringify(data, null, 2)}\n`;
    },
    kept: '"id": "m-writer"',
  },
};

const TASKS = backlog({ New: [li('Dig the drain', 'aaaa1'), li('Buy twine', 'done:2027-03-01 aaaa2', TICKED), li('No ID yet')] });
const FILED = doneNote({ Done: [li('Oil the hinge', 'done:2027-03-01 bbbb1', TICKED)], Retired: [li('Learn the oboe', 'retired:2027-03-01 cccc1')] });
const MARKED = `${JSON.stringify({ version: 1, marks: [] }, null, 2)}\n`;

function library(t: TestContext) {
  return sweepVault(t, {
    [NOTE]: page('<p>Oil the gate #todo</p>', '<p>Rain.</p>'),
    'book-one/book.json': '{"title": "Book One"}',
    [CHAPTER]: '<h1>One</h1>\n<p>Check the tides #todo</p>\n',
    [MARKS]: MARKED,
  }, TASKS, FILED);
}

/** Every item line of both notes, whatever their order, and what the other files hold. */
const held = (v: ReturnType<typeof library>) => ({
  items: `${v.tasks()}\n${v.done()}`.split('\n').filter((line) => line.startsWith('<li>')).sort(),
  cards: v.read(NOTE).split('{author=').length - 1,
  // a mark has an ID and a time of its own
  marks: (JSON.parse(v.read(MARKS)) as { marks: { id: string }[] }).marks.filter((mark) => mark.id !== WRITERS.id).length,
});

const COMMANDS: string[][] = [
  ['add', 'Buy rope'], ['done', 'aaaa1'], ['undo', 'bbbb1'], ['undo', 'cccc1'], ['set', 'aaaa1', '--due', '2027-04-01'],
  ['retire', 'aaaa1'], ['file'], ['sweep'],
];

for (const argv of COMMANDS) {
  test(`a save made while ${argv.join(' ')} is at work is kept, whichever write it falls before`, (t) => {
    const clean = library(t);
    let writes = 0;
    setTaskDeps({ write: (root, rel, text) => { writes++; writeAtomic(root, rel, text); } });
    assert.equal(clean.run(...argv).code, 0);
    assert.ok(writes > 0);
    const undisturbed = held(clean);
    for (let nth = 1; nth <= writes; nth++) {
      for (const [file, { save, kept }] of Object.entries(SAVES)) {
        const v = library(t);
        let n = 0;
        setTaskDeps({
          write: (root, rel, text) => {
            if (++n === nth) v.write(file, save(v.read(file)));
            writeAtomic(root, rel, text);
          },
        });
        const got = v.run(...argv);
        const where = `save of ${file} before write ${nth}: ${got.out}${got.err}\n${v.tasks()}\n${v.done()}`;
        assert.equal(got.code, 0, where);
        assert.ok(v.read(file).includes(kept), where);
        // a note changed under a sweep gets its card from the next one
        if (argv[0] === 'sweep') assert.equal(v.run(...argv).code, 0);
        const after = held(v);
        assert.deepEqual({ ...after, items: after.items.filter((line) => line !== SAVED && line !== FILED_SAVE) }, undisturbed, where);
      }
    }
    setTaskDeps({ write: writeAtomic });
  });
}

test('a save made while the sweep walks the library is read, not run into', (t) => {
  // the note that does not read is warned of in the middle of the walk, which is when the person saves
  const v = sweepVault(t, { 'inbox/a.html': Buffer.from([0x3c, 0xff, 0xfe]), 'lore/c.html': page('<p>#todo string</p>') });
  let saves = 0;
  const code = main(['tasks', 'sweep', '--vault', v.root], {
    stdout: () => {},
    stderr: (s) => {
      if (s.includes('is not swept')) v.write(BACKLOG, v.tasks().replace('<ul>\n', `<ul>\n${li('Saved meanwhile', `sv${++saves}aa`)}\n`));
    },
    env: {},
    cwd: v.root,
  });
  assert.deepEqual([code, saves], [0, 1], v.tasks());
  assert.ok(v.tasks().includes('Saved meanwhile') && v.tasks().includes('> string <code>'), v.tasks());
});

test('a command that writes a file twice does not take its own write for a save', (t) => {
  const v = library(t);
  const wrote: string[] = [];
  setTaskDeps({ write: (root, rel, text) => { wrote.push(rel); writeAtomic(root, rel, text); } });
  assert.equal(v.run('sweep').code, 0);
  setTaskDeps({ write: writeAtomic });
  // an ID for the line typed without one, the new tasks, a card in each file, the owed marks off
  assert.deepEqual(wrote.sort(), [MARKS, NOTE, BACKLOG, BACKLOG, BACKLOG].sort());
});

test('a sweep that has to read again still tells of every task it added', (t) => {
  const v = library(t);
  let saves = 0;
  setTaskDeps({
    write: (root, rel, text) => {
      if (rel === MARKS && !saves++) v.write(MARKS, SAVES[MARKS]!.save(v.read(MARKS)));
      writeAtomic(root, rel, text);
    },
  });
  const got = v.run('sweep');
  setTaskDeps({ write: writeAtomic });
  assert.deepEqual([got.code, saves], [0, 2], got.out + got.err);
  assert.match(got.out, /bi9bq Check the tides[^]*ordz1 Oil the gate/);
  assert.equal(got.out.split('Check the tides').length, 2, got.out);
});

test('a sweep that gives up still tells of the tasks it had added', (t) => {
  const v = library(t);
  let saves = 0;
  setTaskDeps({
    write: (root, rel, text) => {
      if (rel === MARKS) v.write(MARKS, `${v.read(MARKS)}${' '.repeat(++saves)}`);
      writeAtomic(root, rel, text);
    },
  });
  const got = v.run('sweep');
  setTaskDeps({ write: writeAtomic });
  assert.deepEqual([got.code, saves], [3, 5], got.out + got.err);
  assert.match(got.out, /Check the tides[^]*Oil the gate/);
});

test('a marks file the writer starts while the sweep is at work is not written over', (t) => {
  const v = library(t);
  rmSync(path.join(v.root, MARKS));
  let saves = 0;
  setTaskDeps({
    write: (root, rel, text) => {
      if (rel === MARKS && !saves++) v.write(MARKS, SAVES[MARKS]!.save(MARKED));
      writeAtomic(root, rel, text);
    },
  });
  const got = v.run('sweep');
  setTaskDeps({ write: writeAtomic });
  assert.equal(got.code, 0, got.out + got.err);
  assert.ok(v.read(MARKS).includes(SAVES[MARKS]!.kept), v.read(MARKS));
  assert.equal(held(v).marks, 1);
});

test('a task note taken away while a command is at work is not written back', (t) => {
  const v = tasksVault(t, backlog());
  setTaskDeps({
    write: (root, rel, text) => {
      rmSync(path.join(root, BACKLOG), { force: true });
      writeAtomic(root, rel, text);
    },
  });
  const got = v.run('add', 'Buy rope');
  setTaskDeps({ write: writeAtomic });
  assert.deepEqual([got.code, existsSync(path.join(v.root, BACKLOG))], [1, false], got.out + got.err);
  assert.match(got.out + got.err, /Task Backlog\.html is missing/);
});

test('a file saved before every write is given up on, with the reason, and every save stays', (t) => {
  const v = tasksVault(t, backlog());
  let saves = 0;
  setTaskDeps({
    write: (root, rel, text) => {
      v.write(BACKLOG, v.tasks().replace('<ul>\n', `<ul>\n${li(`Saved ${++saves}`, `sv${saves}aa`)}\n`));
      writeAtomic(root, rel, text);
    },
  });
  const got = v.run('add', 'Buy rope');
  setTaskDeps({ write: writeAtomic });
  assert.deepEqual([got.code, saves], [3, 5], got.out + got.err);
  assert.match(got.out, /^projects\/Task Backlog\.html was saved while this command read it, 5 times over/);
  for (let i = 1; i <= saves; i++) assert.ok(v.tasks().includes(`Saved ${i} `), v.tasks());
  assert.ok(!v.tasks().includes('Buy rope'), v.tasks());
});

// ---- one command at a time ------------------------------------------------------------------

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const HOLD = `
import { writeFileSync } from 'node:fs';
import { holdingVault } from ${JSON.stringify(pathToFileURL(path.resolve('src/librarian/vault-fs.ts')).href)};
const [root, signal, ms] = process.argv.slice(1);
holdingVault(root, () => {
  writeFileSync(signal + '.held', '');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(ms));
  writeFileSync(signal + '.released', '');
});
`;

/** Another process holding the library at `root` for `ms`, once it has it. */
function holder(t: TestContext, root: string, signal: string, ms: number) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', HOLD, root, signal, String(ms)], { stdio: 'inherit' });
  t.after(() => child.kill('SIGKILL'));
  const until = Date.now() + 10_000;
  while (!existsSync(`${signal}.held`)) {
    assert.ok(Date.now() < until, 'the holder never took the library');
    pause(10);
  }
  return child;
}

/** Runs a command that waits `wait` ms at most for the library. */
function waiting(v: ReturnType<typeof tasksVault>, wait: number, ...argv: string[]) {
  const before = setTaskDeps({ wait });
  const got = v.run(...argv);
  setTaskDeps({ wait: before.wait });
  return got;
}

test('a command waits for the one that holds the library', (t) => {
  const v = tasksVault(t);
  const signal = path.join(v.root, 'first');
  holder(t, v.root, signal, 700);
  assert.equal(v.run('add', 'Buy rope').code, 0);
  assert.ok(existsSync(`${signal}.released`), 'it went ahead while the library was held');
});

test('a library held for too long is refused, by whatever path it is held, and no other library is', (t) => {
  const v = tasksVault(t);
  const other = tasksVault(t);
  const link = `${v.root}-link`;
  symlinkSync(v.root, link, 'junction');
  t.after(() => rmSync(link, { force: true }));
  const was = v.tasks();
  holder(t, link, path.join(v.root, 'first'), 60_000);
  const got = waiting(v, 200, 'add', 'Buy rope');
  assert.deepEqual([got.code, v.tasks()], [3, was], got.out + got.err);
  assert.match(got.out, /^Another command holds this library.*\.lock/);
  assert.equal(waiting(other, 200, 'add', 'Buy rope').code, 0);
});

test('a lock left by a process that died is taken over', async (t) => {
  const v = tasksVault(t);
  const child = holder(t, v.root, path.join(v.root, 'first'), 60_000);
  const gone = new Promise((resolve) => child.on('exit', resolve));
  child.kill('SIGKILL');
  await gone;
  const got = waiting(v, 500, 'add', 'Buy rope');
  assert.equal(got.code, 0, got.out + got.err);
});

test('a lock that names this process, or a dead one still being cleared, is a leftover', (t) => {
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  for (const [lock, breaking] of [[process.pid, null], [dead, dead]] as const) {
    const v = tasksVault(t);
    writeFileSync(lockFileOf(v.root), String(lock));
    if (breaking !== null) writeFileSync(`${lockFileOf(v.root)}.break`, String(breaking));
    const got = waiting(v, 500, 'add', 'Buy rope');
    assert.equal(got.code, 0, `${lock} ${breaking}: ${got.out}${got.err}`);
    assert.ok(!existsSync(lockFileOf(v.root)) && !existsSync(`${lockFileOf(v.root)}.break`));
  }
});

test('the library is let go after a command, one that fails too', (t) => {
  const v = tasksVault(t, backlog({ New: [li('Dig the drain', 'aaaa1', BOX)] }));
  assert.equal(v.run('done', 'aaaa1').code, 0);
  assert.equal(v.run('done', 'zz9zz').code, 1);
  setTaskDeps({ write: () => { throw new Error('disk full'); } });
  assert.equal(v.run('add', 'Buy rope').code, 3);
  setTaskDeps({ write: writeAtomic });
  assert.equal(existsSync(lockFileOf(v.root)), false);
});
