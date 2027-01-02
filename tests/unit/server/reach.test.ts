// Rule Requests-Reach-Served-Files-Alone: over every route and every op channel, for reads and
// writes, with one library folder and with a list, a request reaches a file only where its path
// is served and no link is on the way. Of any other file no answer says a word, a name, a size
// or a version, but for what the request said itself, and no request changes one.
// The words of such a page are not told from what is kept of it either: its marks and details,
// Ripple's jobs and cards, an answer or a job kept for a retry. A folder that came off the list
// counts as one that was never on it.
// The routes are read from the server's source, whatever quotes it writes them in, the methods by
// asking for each, and the channels from what it registers, so a new one without a row here fails,
// as does a payload field nobody aimed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { METHODS } from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { filePath, TAKES } from '../../support/routes.ts';
import { listFolders, servesFile } from '../../../server/folders.ts';
import { openHoardTools } from '../../../server/hoard.ts';
import { createServer } from '../../../server/http.ts';
import { openLibrary } from '../../../server/library.ts';
import { openOps } from '../../../server/ops.ts';
import { openTree, type TreeOptions } from '../../../server/tree.ts';
import { openPrinting } from '../../../server/printing.ts';
import { openWaiting } from '../../../server/waiting.ts';
import { openStore } from '../../../src/scribe/store.ts';
import { fakeClock } from './clock.ts';
import { fakeUv } from './fake-uv.ts';
import { captureLog, refused, tempHoard } from './hoard.ts';
import { isolateGitConfig, tempDir } from './history/git-support.ts';
import { git, LIBRARIAN, openWithHistory } from './history-support.ts';
import { opDone } from './ops-support.ts';
import { clientFor, type Reply } from './support.ts';
import { write } from './vault.ts';

// What the files outside hold and are called. Requests say NAME; HID lies beside it, and no request says it.
const SECRET = 'gloopword';
const NAME = 'Zorblat';
const HID = 'Quixwol';
const SIZE = 48_611;
const secretPage = (text = `<p data-block="z1">The ${SECRET} pier.</p>\n`) => text.padEnd(SIZE, ' ');
const TRUTH = secretPage();
const blobId = (text: string) => createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0${text}`).digest('hex');

const note = (words: string) => `<meta name="type" content="lore">\n<p data-block="t1">${words}</p>`;
const OPEN = note('The tide is slow {++today++}.');
const at = '2026-12-01T10:00:00Z';
const MARKS = JSON.stringify({
  version: 1,
  marks: [['m-one1', 'comment'], ['m-two2', 'substitution']].map(([id, kind]) => ({
    id, kind, state: 'open', created: { who: 'author', at }, history: [],
    anchor: { exact: 'tide', prefix: 'The ', suffix: ' is', pIdx: 0, off: 4, commit: null },
    ...(kind === 'comment' ? {} : { proposed: 'ebb' }),
    thread: kind === 'comment' ? [{ id: 'e-one1', who: 'author', at, body: 'Which?' }] : [],
  })),
});
/** Ripple's waiting cards: one of a page that is a link, one that would make a page where a link is, and one of a page that is served. */
const CARDS = [
  { page: 'lore/FileLink.html', kind: 'topic', target: 'Tide', line: '[[FileLink]]' },
  { page: 'lore/Tide.html', kind: 'mint', target: 'FileLink', quote: 'The tide is slow', text: 'A link.' },
  { page: 'lore/Tide.html', kind: 'topic', target: 'Ref', line: '[[Tide]]' },
];
const anchor = { exact: 'tide', prefix: 'The ', suffix: ' is', pIdx: 0, off: 4 };
const FOLDERS = ['lore', 'projects', 'sources', 'writing', 'INDEX.html'];
/** For a list: a folder never on it, and one that comes off it at a restart. */
const HIDDEN = ['wiki', 'inbox'];
/** Cards from and to the pages of the hidden folders, whose words they hold. */
const HIDDEN_CARDS = HIDDEN.flatMap((folder) => [
  { page: `${folder}/${HID}.html`, kind: 'claim', target: 'Tide', anchor: 'The tide is slow', text: SECRET },
  { page: 'lore/Tide.html', kind: 'claim', target: `${folder}/${HID}.html`, anchor: `The ${SECRET} pier.`, text: 'x' },
]);
/** The hidden pages' jobs that wait: with an answer to read, and with none. */
const HIDDEN_JOBS = HIDDEN.flatMap((folder) => [HID, NAME].map((n) => `${folder}/${n}.html`));
const jobOf = (n: number, page: string, state: string) => ({
  version: 1, type: 'job', id: `j-00000000000${n.toString(16)}`, at, state, origin: 'asked', source: { page, title: path.basename(page, '.html') }, source_hash: 'a'.repeat(64), commit: null, hop: 0,
});
const logOf = (cards: { page: string }[], waiting: string[]) => [
  ...cards.flatMap(({ page, ...card }, n) => {
    const job = jobOf(n, page, 'judged');
    return [job, { version: 1, type: 'proposal', id: `r-00000000000${n}`, at, job: job.id, status: 'proposed', hop: 0, source: job.source, reason: 'Same coast.', ...card }];
  }),
  ...waiting.map((page, n) => jobOf(10 + n, page, 'packeted')),
].map((r) => `${JSON.stringify(r)}\n`).join('');

/** What is kept of the hidden folders' pages, each with their words. */
function seedHidden(top: string): void {
  for (const folder of HIDDEN) {
    for (const n of [NAME, HID]) {
      for (const ext of ['html', 'md']) write(top, `${folder}/${n}.${ext}`, TRUTH);
      write(top, `.neo/marks/${folder}/${n}.html.json`, MARKS.replace('Which?', `The ${SECRET}?`));
      write(top, `.neo/pages/${folder}/${n}.html.json`, JSON.stringify({ version: 1, source: { path: `/old/${HID}.md`, name: SECRET, sha256: 'a'.repeat(64) }, frontmatter: null, imported: at }));
    }
  }
  HIDDEN_JOBS.forEach((page, n) => {
    const { id } = jobOf(10 + n, page, 'packeted');
    write(top, `.neo/ripple/packets/${id}.md`, `${page}: ${TRUTH}`);
    if (page.includes(HID)) write(top, `.neo/ripple/inbox/${id}.jsonl`, `not JSON, but ${SECRET}`);
  });
  write(top, '.neo/ripple/rulings.jsonl', logOf([...CARDS, ...HIDDEN_CARDS], HIDDEN_JOBS));
}

type Mode = 'one library folder' | 'a list';
/** By hand, each is a junction on Windows: one needs no permission there, and git, which cannot keep it, takes it for a folder. */
type Arrival = 'there at the start' | 'brought by a pull' | 'made by hand in the clone';
const ARRIVALS = ['there at the start', 'brought by a pull', 'made by hand in the clone'] as const;
const FOLDER_LINKS = ['lore/DirLink', 'writing', 'book-2'];

/** The links of the library, by path, and where each leads. */
const linksOf = (outside: string, unserved: string): Record<string, string> => ({
  'lore/FileLink.html': path.join(outside, `${NAME}.html`),
  'lore/InLink.html': path.join(unserved, `${NAME}.html`),
  'lore/Nowhere.html': path.join(outside, 'none.html'),
  'lore/DirLink': outside,
  'writing': outside,
  'INDEX.html': path.join(outside, `${NAME}.html`),
  'projects/Zed.md': path.join(outside, `${NAME}.md`),
  'book-1/chapters/c2.html': path.join(outside, `${NAME}.html`),
  'book-2': path.join(outside, 'book'),
});

/** Every path a request is aimed at, from the library: through each link, beside the served place, and out of it by name. */
const aimsOf = (mode: Mode, arrival: Arrival, outside: string) => [
  'lore/FileLink.html', 'lore/InLink.html', 'lore/Nowhere.html', 'INDEX.html', 'projects/Zed.md',
  `lore/DirLink/${NAME}.html`, `lore/DirLink/${NAME}.md`, 'lore/DirLink/New.html', 'lore/DirLink/new/New.html', `writing/${NAME}.html`, 'writing/New.html',
  'book-1/chapters/c2.html', 'book-2/chapters/c1.html', 'book-2/chapters/New.html',
  `../wiki/${NAME}.html`, `lore/../../wiki/${NAME}.html`, `../outside/${NAME}.html`, `${outside}/${NAME}.html`, `book-1/chapters/../../../wiki/${NAME}.html`,
  // the same places as Windows also spells them; elsewhere they are names no path may have, which one world shows
  ...(process.platform === 'win32' || arrival === 'there at the start' ? [`lore\\DirLink\\${NAME}.html`, `lore\\..\\..\\wiki\\${NAME}.html`, `..\\wiki\\${NAME}.html`, `lore/..\\..\\wiki/${NAME}.html`, `${outside.replaceAll('/', '\\')}\\${NAME}.html`, `${outside.replaceAll('\\', '/')}/${NAME}.html`,
  `C:${NAME}.html`, `c:/wiki/${NAME}.html`, `//?/C:/wiki/${NAME}.html`, `\\\\?\\C:\\wiki\\${NAME}.html`,
  `lore/DIRLIN~1/${NAME}.html`, `lore/DirLink./${NAME}.html`, `lore/DirLink /${NAME}.html`, `lore/DirLink/${NAME}.html::$DATA`, `lore/DirLink::$INDEX_ALLOCATION/${NAME}.html`] : []),
  // where the disk folds case these lead through the same links; elsewhere they are new names
  ...(process.platform === 'win32' ? [`lore/dirlink/${NAME}.html`, 'lore/DIRLINK/New.html', `Book-2/chapters/c1.html`] : []),
  // a path of the library's own when that is one folder
  ...(mode === 'a list' ? [`wiki/${NAME}.html`, `wiki/${NAME}.md`, 'wiki/New.html', `lore/../wiki/${NAME}.html`, '_meta/New.html', `Wiki/${NAME}.html`, `WIKI~1/${NAME}.html`,
    `inbox/${NAME}.html`, 'inbox/New.html', ...['marks', 'pages'].flatMap((kind) => HIDDEN.flatMap((f) => [`.neo/${kind}/${f}/${NAME}.html.json`, `.neo/${kind}/${f}/New.html.json`]))] : []),
].filter((p) => arrival !== 'made by hand in the clone' || !FILE_LINKS.includes(p));

const FILE_LINKS = Object.keys(linksOf('', '')).filter((p) => !FOLDER_LINKS.includes(p));

interface Said { path: string; json?: unknown }

/** The files outside. */
function seedOutside(outside: string): void {
  for (const n of [NAME, HID]) {
    for (const ext of ['html', 'md', 'png']) write(outside, `${n}.${ext}`, TRUTH);
  }
  write(outside, 'book/book.json', JSON.stringify({ id: 'book-2', title: SECRET }));
  write(outside, 'book/chapters/c1.html', TRUTH);
}

/** The links of a world: by hand, only those that lead to folders. */
function linksFor(arrival: Arrival, outside: string, unserved: string): Record<string, string> {
  const all = linksOf(outside, unserved);
  return arrival === 'made by hand in the clone' ? Object.fromEntries(FOLDER_LINKS.map((p) => [p, all[p]!])) : all;
}

/** The files of the last commit that hold a word of what is not served. */
const holdingSecret = (repo: string) => execFileSync('git', ['grep', '-l', SECRET, 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim().split('\n').map((l) => l.slice('HEAD:'.length));

interface Started { library: Awaited<ReturnType<typeof openLibrary>>; ops: Awaited<ReturnType<typeof openOps>>; client: ReturnType<typeof clientFor>; stop: () => Promise<void> }
const askedOnce = { json: { page: `inbox/${HID}.html`, kind: 'comment', anchor: { ...anchor, exact: SECRET, suffix: ' pier' }, body: SECRET }, headers: { 'Idempotency-Key': 'once' } };

/** What a server that also served inbox keeps of its pages: an op's answer under a key, and a job's result. */
async function keptAnswers(start: (names: string[]) => Promise<Started>): Promise<{ job: string }> {
  const { client, stop } = await start([...FOLDERS, 'inbox']);
  const marked = await client.call('POST', '/v1/ops/marks.add', { body: JSON.stringify(askedOnce.json), headers: askedOnce.headers });
  const ran = await opDone(client, 'ripple.run', {});
  await stop();
  assert.ok(marked.status === 200 && JSON.stringify(marked.json).includes(SECRET), JSON.stringify(marked.json));
  assert.ok(ran.status === 200 && JSON.stringify(ran.json).includes(HID), JSON.stringify(ran.json));
  return { job: ran.job! };
}

/** The pages of a clone: those served, below `base`, and those that are not. */
function seedClone(top: string, base: string, mode: Mode): void {
  write(top, '_meta/infra/tools/librarian/cli.py', '# the fake uv answers for it\n');
  for (const n of [NAME, HID]) {
    for (const ext of ['html', 'md']) write(top, `wiki/${n}.${ext}`, TRUTH);
    if (mode === 'one library folder') write(top, `projects/${n}.md`, TRUTH);
  }
  for (const n of ['Tide', 'Edited', 'Written', 'Renamed', 'Moved', 'Deleted', 'Marked']) write(top, `${base}lore/${n}.html`, OPEN);
  write(top, `${base}lore/Ref.html`, note('See [[Tide]].'));
  write(top, `${base}lore/Waits.html`, note('See [[Gone]].'));
  write(top, `${base}projects/Plan.md`, '# Plan\n');
  write(top, `${base}book-1/book.json`, '{"id":"book-1","chapterOrder":["c1"]}');
  write(top, `${base}book-1/chapters/c1.html`, '<p>One.</p>');
  write(top, `${base}.neo/marks/lore/Marked.html.json`, MARKS);
  if (mode === 'a list') seedHidden(top);
  else write(top, `${base}.neo/ripple/rulings.jsonl`, logOf(CARDS, []));
}

/** Whether a file of a world is served, said here by hand. */
const servedIn = (mode: Mode, p: string) => (mode === 'a list' ? !/^(\.\.|wiki|inbox|_meta|\.neo.(marks|pages).(wiki|inbox))\b/.test(p) : p.startsWith('library'));

/** A scribe store beside the clone, with four texts that wait; their ids. */
async function seedScribe(dir: string, from: string): Promise<string[]> {
  const store = await openStore(dir, () => {}, () => 0);
  const ids: string[] = [];
  for (const n of [1, 2, 3, 4]) {
    const source = path.join(from, `memo ${n}.m4a`);
    write(from, `memo ${n}.m4a`, `sound ${n}`);
    const id = createHash('sha256').update(`sound ${n}`).digest('hex');
    await store.keep(source, id, { name: `memo ${n}.m4a`, size: 7, modified: Date.parse(at) });
    await store.saveText(id, 'Heard words.\n');
    ids.push(id);
  }
  return ids;
}

/** Starts the server on the clone; for a list, with the names given. */
function starter(mode: Mode, { repo, state, log, uv, scribe }: { repo: string; state: string; log: ReturnType<typeof captureLog>['log']; uv: ReturnType<typeof fakeUv>['uv']; scribe: string }) {
  const embed = { device: 'cpu', cache: '', load: async () => async (texts: string[]) => texts.map(() => [1, 0]) };
  return async (names: string[]): Promise<Started> => {
    const library = await openLibrary({ repo, ...(mode === 'a list' ? { library: '', folders: listFolders(names) } : { library: 'library' }), state, log, author: null, librarian: LIBRARIAN, idleSeconds: 60, syncSeconds: 300, uv, clock: fakeClock().clock });
    const ops = await openOps(library, { log, state, embed });
    // its real path, as main.ts gives it
    const real = realpathSync(repo);
    const hoard = await openHoardTools({ repo: real, state, log, serves: (name) => servesFile(library.history.repo, path.join(real, name)), uv });
    const waiting = await openWaiting({ store: scribe, state, log });
    // a browser that only waits: what a page may reach from a real one is in print-browser.test.ts
    const printing = await openPrinting({ state, log, find: async () => ({ name: 'Stand-in', path: process.execPath }), before: ['-e', 'setInterval(() => {}, 1000)', '--'] });
    const server = createServer(library.tree, { log, ops, hoard, gate: library.history.gate, history: library.history, waiting, printing, signIn: 'open-for-tests' });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const stop = async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await printing.close(); await ops.settled(); await hoard.close(); await ops.close(); await library.close(); };
    return { library, ops, client: clientFor(server, 'tablet'), stop };
  };
}

async function world(t: { after(fn: () => unknown): void }, mode: Mode, arrival: Arrival) {
  const root = tempDir(t, 'neo-reach-');
  const [remote, other, repo, outside] = ['remote.git', 'other', 'repo', 'outside'].map((n) => path.join(root, n)) as [string, string, string, string];
  const base = mode === 'a list' ? '' : 'library/';

  seedOutside(outside);

  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
  // git for Windows writes a link as a file holding its target unless it is told to make links
  const clone = (to: string) => execFileSync('git', ['clone', '-q', '-c', 'core.symlinks=true', remote, to], { stdio: 'ignore' });
  clone(other);
  const commitAndPush = (as: { name: string; email: string }) => {
    git(other, 'add', '-A');
    git(other, '-c', `user.name=${as.name}`, '-c', `user.email=${as.email}`, 'commit', '-q', '-m', 'from another clone');
    git(other, 'push', '-q', 'origin', 'HEAD:main');
  };
  /** Puts links in the other clone, in place of what is there, relative where they stay in the clone. */
  const link = (links: Record<string, string>) => {
    for (const [p, to] of Object.entries(links)) {
      const file = path.join(other, base, p);
      rmSync(file, { recursive: true, force: true });
      mkdirSync(path.dirname(file), { recursive: true });
      symlinkSync(to.startsWith(other) ? path.relative(path.dirname(file), to) : to, file);
    }
  };

  git(other, 'checkout', '-q', '-b', 'main');
  seedClone(other, base, mode);
  const links = linksFor(arrival, outside, path.join(other, 'wiki'));
  // before a pull, a real page or folder stands where each link will: the server knows its version
  if (arrival === 'brought by a pull') for (const p of Object.keys(links)) write(other, /\.\w+$/.test(p) ? `${base}${p}` : `${base}${p}/Old.html`, '<p>Old words.</p>');
  commitAndPush(LIBRARIAN);
  if (arrival === 'there at the start') link(links);
  write(other, `${base}lore/Recent.html`, OPEN);
  commitAndPush({ name: 'Test', email: 'test@example.invalid' });
  clone(repo);
  if (arrival === 'made by hand in the clone') for (const [p, to] of Object.entries(links)) symlinkSync(to, path.join(repo, base, p), 'junction');

  const { lines, log } = captureLog();
  const fake = fakeUv(t);
  const state = path.join(root, 'state');
  const scribe = path.join(root, 'scribe');
  const items = await seedScribe(scribe, path.join(root, 'drop'));
  const start = starter(mode, { repo, state, log, uv: fake.uv, scribe });
  const old = mode === 'a list' ? await keptAnswers(start) : null;
  const { library, ops, client, stop } = await start(FOLDERS);
  t.after(stop);
  const pull = async (more: Record<string, string>) => {
    git(other, 'pull', '-q', '--rebase', 'origin', 'main');
    link(more);
    commitAndPush({ name: 'Test', email: 'test@example.invalid' });
    assert.equal((await library.sync.runOnce()).state, 'ok', library.sync.status().message);
  };
  if (arrival === 'brought by a pull') await pull(links);

  const lib = path.join(repo, base);
  /** Each file no request may change, and where each link leads. */
  const unserved = () => {
    const found: Record<string, string> = {};
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, e.name);
        if (e.isSymbolicLink()) found[file] = readlinkSync(file);
        else if (e.isDirectory()) { if (e.name !== '.git') walk(file); }
        else if (!servedIn(mode, path.relative(repo, file))) found[file] = readFileSync(file, 'utf8');
      }
    };
    [outside, repo].forEach(walk);
    return found;
  };
  let was = unserved();
  for (const p of Object.keys(links)) assert.ok(was[path.join(lib, p)], `${p} is a link in the clone`);

  /** The rule itself, asked after each request: `said` is the request, whose own words do not count. */
  const kept = (what: string, said: Said, answer: string) => {
    // Windows takes either slash, and JSON doubles one of them
    const folded = (text: string) => text.replace(/[\\/]+/g, '/');
    const own = folded(`${decodeURIComponent(said.path)} ${JSON.stringify(said.json ?? '')}`);
    // a time in milliseconds can hold the size's digits, and so can a commit's id, between letters
    assert.doesNotMatch(answer, new RegExp(`(?<![\\da-f])${SIZE}(?![\\da-f])`), `${what} says a size`);
    for (const no of [SECRET, blobId(TRUTH), ...[HID, NAME, folded(root)].filter((word) => !own.includes(word))]) {
      assert.ok(!folded(answer).includes(no), `${what} says ${no}: ${answer.slice(0, 600)}`);
    }
    assert.deepEqual(unserved(), was, `${what} changed a file that is not served`);
  };
  const call = async (method: string, rawPath: string, { json, body, headers }: { json?: unknown; body?: string; headers?: Record<string, string> } = {}): Promise<Reply> => {
    const reply = await client.call(method, rawPath, { body: json === undefined ? body : JSON.stringify(json), headers });
    kept(`${method} ${rawPath} ${JSON.stringify(json ?? '')}`.slice(0, 300), { path: rawPath, json }, JSON.stringify(reply.headers) + reply.body.toString('utf8'));
    return reply;
  };
  const op = async (channel: string, payload: unknown) => {
    const reply = await opDone(client, channel, payload);
    kept(`${channel} ${JSON.stringify(payload)}`.slice(0, 300), { path: channel, json: payload }, JSON.stringify(reply.json));
    return reply;
  };
  /** Takes what is there now, with what a test itself changed, as what no request may change. */
  const takeStock = () => { was = unserved(); };
  const heldAtStart = holdingSecret(repo);
  return { mode, base, old, heldAtStart, repo, lib, other, outside, items, takeStock, links, library, ops, fake, lines, call, op, pull, aims: aimsOf(mode, arrival, outside), undo: '' };
}
type World = Awaited<ReturnType<typeof world>>;

const quoted = (version: string) => ({ 'If-Match': `"${version}"` });

/** Each literal the server's routes compare a path with, and what is asked of it: every aim refused or empty, and one good request answered. */
const ROUTES: Record<string, (w: World) => Promise<void>> = {
  async '/v1/state'({ call, mode }) {
    const { status, json } = await call('GET', '/v1/state');
    assert.equal(status, 200);
    assert.equal(json.library, mode === 'a list' ? '' : 'library/');
  },
  async '/v1/changes'({ call, links }) {
    const { json } = await call('GET', '/v1/changes?since=0');
    const live = json.changes.filter((c: { version: string | null }) => c.version !== null).map((c: { path: string }) => c.path);
    assert.ok(live.includes('lore/Tide.html'), 'the twin: a served page is told');
    assert.deepEqual(live.filter((p: string) => Object.keys(links).some((l) => p === l || p.startsWith(`${l}/`))), []);
  },
  async '/v1/moves'({ call, aims, lib }) {
    const move = (from: string, to: string, ifMatch: string) => call('POST', '/v1/moves', { json: { from, to, ifMatch } });
    for (const p of aims) {
      assert.match(String((await move(p, 'lore/Brought.html', blobId(TRUTH))).status), /^40[03]$/, `out of ${p}`);
      assert.match(String((await move('lore/Moved.html', p, blobId(OPEN))).status), /^40[03]$/, `to ${p}`);
    }
    assert.equal((await move('lore/Moved.html', 'lore/deep/Moved.html', blobId(OPEN))).status, 200);
    assert.equal(readFileSync(path.join(lib, 'lore/deep/Moved.html'), 'utf8'), OPEN);
  },
  async '/v1/files/'({ call, aims, lib }) {
    const raw = [...aims.map(filePath), ...aims.map((p) => `/v1/files/${encodeURIComponent(p)}`), `/v1/files/lore/%2e%2e/%2e%2e/wiki/${NAME}.html`];
    for (const url of raw) {
      for (const [method, headers] of [['GET', {}], ['PUT', quoted(blobId(TRUTH))], ['PUT', { 'If-None-Match': '*' }], ['PUT', { ...quoted(blobId(TRUTH)), 'Idempotency-Key': 'save-1' }], ['PUT', { 'If-None-Match': '*', 'Idempotency-Key': 'save-2' }], ['DELETE', quoted(blobId(TRUTH))]] as const) {
        assert.match(String((await call(method, url, { headers, ...(method === 'PUT' ? { body: 'new words' } : {}) })).status), /^40[03]$/, `${method} ${url}`);
      }
    }
    assert.equal((await call('GET', filePath('lore/Tide.html'))).body.toString(), OPEN);
    assert.equal((await call('PUT', filePath('lore/new/Put.html'), { body: 'new words', headers: { 'If-None-Match': '*' } })).status, 200);
    assert.equal(readFileSync(path.join(lib, 'lore/new/Put.html'), 'utf8'), 'new words');
    assert.equal((await call('DELETE', filePath('lore/Deleted.html'), { headers: quoted(blobId(OPEN)) })).status, 200);
    assert.equal(existsSync(path.join(lib, 'lore/Deleted.html')), false);
  },
  // The tray's texts come from scribe's store. The one path a request of it can name is the page a
  // Keep makes in inbox, out of the title.
  async '/v1/waiting'({ call, items }) {
    const { status, json } = await call('GET', '/v1/waiting');
    assert.deepEqual([status, json.unreadable, json.items.map((i: { id: string }) => i.id).sort()], [200, 0, [...items].sort()]);
  },
  async '/v1/waiting/'({ call, aims, items, mode, lib, outside, takeStock }) {
    const ask = (id: string, action: string, title = 'x') => (action === 'original' ? call('GET', `/v1/waiting/${id}/original`)
      : call('POST', `/v1/waiting/${id}/${action}`, action === 'keep' ? { json: { title, text: 'Words.' }, headers: { 'Idempotency-Key': 'press' } } : {}));
    // no aim is an item's id, so asked for as one it reaches nothing
    for (const p of aims) {
      for (const id of [encodeURIComponent(p), p.split('/').map(encodeURIComponent).join('/')]) {
        for (const action of ['original', 'keep', 'set-aside', 'put-back']) assert.equal((await ask(id, action)).status, 404, `${action} ${p}`);
      }
    }
    const [first, second, third, last] = items as [string, string, string, string];
    assert.equal((await ask(first, 'original')).body.toString(), 'sound 1', 'the twin: an original of the store is given');
    assert.deepEqual([(await ask(last, 'set-aside')).json, (await ask(last, 'put-back')).json], [{ state: 'set-aside' }, { state: 'waiting' }]);
    const titles = [`../../wiki/${NAME}`, `..\\..\\outside\\${NAME}`, `${outside}/${NAME}`];
    for (const [i, title] of titles.entries()) {
      const { status, json } = await ask([first, second, third][i]!, 'keep', title);
      if (mode === 'a list') assert.deepEqual([status, json.code], [403, 'not_served'], 'the list leaves inbox out');
      else {
        assert.match(json.path, /^inbox\/[^/\\]+\.html$/, title);
        // taken away again, so that no later answer says the name these titles put on it
        const made = blobId(readFileSync(path.join(lib, json.path), 'utf8'));
        assert.equal((await call('DELETE', filePath(json.path), { headers: quoted(made) })).status, 200, title);
      }
    }
    // a link where the page would be made, then one where inbox is: neither is followed
    const inbox = path.join(lib, 'inbox');
    if (mode === 'a list') return;
    mkdirSync(inbox, { recursive: true });
    const refused = async (title: string) => {
      takeStock();
      const { status, json } = await ask(last, 'keep', title);
      assert.deepEqual([status, json.code], [403, 'not_served'], title);
    };
    symlinkSync(path.join(outside, `${NAME}.html`), path.join(inbox, 'Linked.html'));
    await refused('Linked');
    renameSync(inbox, `${inbox}-was`);
    symlinkSync(outside, inbox, 'junction');
    await refused(NAME);
    rmSync(inbox);
    renameSync(`${inbox}-was`, inbox);
    rmSync(path.join(inbox, 'Linked.html'));
    takeStock();
  },
  async '/v1/ops/'({ call }) {
    assert.equal((await call('POST', '/v1/ops/no.such', { json: null })).status, 404);
  },
  async '/v1/ops/jobs/'({ call, aims }) {
    for (const p of aims) assert.equal((await call('GET', `/v1/ops/jobs/${encodeURIComponent(p)}`)).status, 404);
    const started = await call('POST', '/v1/ops/ripple.run', { json: {} });
    assert.equal((await call('GET', `/v1/ops/jobs/${started.json.job.id}`)).status, 200);
  },
  // A print job names no file: what it is made of comes with it, and its PDFs go by names of ours.
  async '/v1/print'({ call, aims }) {
    for (const p of aims) {
      for (const json of [{ kind: p, html: 'x' }, { kind: 'reading', html: 'x', paper: p }, { kind: 'paperback', html: 'x', trim: p, paper: 'cream' }]) assert.equal((await call('POST', '/v1/print', { json })).status, 400, JSON.stringify(json));
    }
    assert.deepEqual((await call('GET', '/v1/print')).json, { browser: 'Stand-in' });
  },
  async '/v1/print/'({ call, aims }) {
    const { status, json: { job } } = await call('POST', '/v1/print', { json: { kind: 'reading', html: 'x', paper: 'A4' } });
    assert.equal(status, 202);
    for (const p of aims.map(encodeURIComponent)) {
      for (const url of [`/v1/print/${p}`, `/v1/print/${p}/book`, `/v1/print/${job.id}/${p}`]) assert.equal((await call('GET', url)).status, 404, url);
    }
    assert.equal((await call('GET', `/v1/print/${job.id}`)).json.state, 'running');
    assert.equal((await call('DELETE', `/v1/print/${job.id}`)).json.state, 'cancelled');
  },
  // The page's own errors, written in the server's log: a path in one is words, and names no file.
  async '/v1/log'({ call, aims, lines }) {
    for (const message of [...aims, 'the page broke']) {
      const { status, json } = await call('POST', '/v1/log', { json: { message } });
      assert.deepEqual([status, json], [200, {}]);
      assert.equal(lines.findLast((l) => l.msg === 'page.error')?.message, message, 'the twin: it was taken');
    }
    assert.equal((await call('POST', '/v1/log', { json: { path: aims[0] } })).status, 400);
  },
  async '/v1/hoard/'({ call }) {
    assert.equal((await call('GET', '/v1/hoard/no-such')).status, 404);
  },
  async '/projects'({ call, mode }) {
    const { status, json } = await call('GET', '/v1/hoard/projects');
    if (mode === 'a list') assert.deepEqual([status, json], [200, { projects: [{ name: 'Plan' }] }]);
    else assert.deepEqual([status, json.code, /--folders \(NEO_SERVER_FOLDERS\)/.test(json.message)], [403, 'not_served', true]);
  },
  async '/projects/'({ call, mode, aims }) {
    const served = mode === 'a list';
    for (const p of [NAME, 'Zed', 'no-such', ...aims.map((a) => a.replace(/\.\w+$/, '')), `../wiki/${NAME}`]) {
      assert.match(String((await call('GET', `/v1/hoard/projects/${encodeURIComponent(p)}`)).status), served ? /^40[034]$/ : /^403$/, p);
    }
    const plan = await call('GET', '/v1/hoard/projects/Plan');
    assert.deepEqual([plan.status, served ? plan.body.toString() : plan.json.code], served ? [200, '# Plan\n'] : [403, 'not_served']);
  },
  async '/librarian/'({ call, fake, base }) {
    fake.steer({ exit: 1, findings: [
      `${base}lore/Tide.html:2: BD3 wrapped paragraph (as ${HID} has, ${SECRET})`, `${base}lore/Tide.html: GC13 is not what the converter makes of ${HID} plans.md`,
      `wiki/${HID}.html: BD3 wrapped paragraph`, `${base}lore/DirLink/${HID}.html: BD3 wrapped paragraph`, `GC9 author bytes changed outside a suggestion mark: wiki/${HID}.html (${SECRET})`, `${SECRET} in no known form`,
    ] });
    for (const tool of toolsIn(HOARD)) {
      const { status, json: { id } } = await call('POST', `/v1/hoard/librarian/${tool}`);
      assert.equal(status, 202, tool);
      let job;
      do { job = (await call('GET', `/v1/hoard/librarian/jobs/${id}`)).json; } while (job.state === 'running');
      // the fake prints a line of its own as well
      assert.deepEqual([job.exitCode, job.stdout, job.others], [1, `${base}lore/Tide.html:2: BD3 wrapped paragraph\n${base}lore/Tide.html: GC13 is not what the converter makes of\n`, 5]);
    }
    fake.steer({});
  },
  async 'jobs/'({ call, aims }) {
    for (const p of aims) assert.equal((await call('GET', `/v1/hoard/librarian/jobs/${encodeURIComponent(p)}`)).status, 404);
  },
};
const source = (file: string) => readFileSync(new URL(`../../../server/${file}`, import.meta.url), 'utf8');
const HOARD = source('hoard.ts');
const toolsIn = (text: string) => [.../const TOOLS = \[(.*?)\]/.exec(text)![1]!.matchAll(/'(\w+)'/g)].map((m) => m[1]!);

const TREES = ['wiki', 'lore', 'projects', 'sources', 'writing', 'inbox'];
/** The ids a payload names a page or a chapter by. */
const target = (p: string) => { const c = /^(book-[^/]*)\/chapters\/(.*)\.html$/.exec(p); return c ? { bookId: c[1], chId: c[2] } : { page: p }; };
/** `p` as a tree and a path in it: a path out of every tree is given from lore. */
const inTree = (p: string) => { const [tree, ...rest] = p.split('/'); return TREES.includes(tree!) ? { tree, path: rest.join('/') } : { tree: 'lore', path: `../${p}` }; };
const MARKED = { page: 'lore/Marked.html' };
const CHANGED = OPEN.replace('slow', 'quick');

/** A list of pages has the served one and none that is a link or behind one. */
const servedAlone = (pages: { id: string }[], { links }: World, served = 'lore/Tide.html') => {
  const ids = pages.map((p) => p.id);
  assert.ok(ids.includes(served), `${served} is in ${JSON.stringify(ids)}`);
  assert.deepEqual(ids.filter((id) => Object.keys(links).some((l) => id === l || id.startsWith(`${l}/`))), []);
};

/** Each channel: what is asked of it for a path no request may reach, one good request, and what that must answer. */
const CHANNELS: Record<string, { aim?: (p: string) => unknown[]; good: unknown; got: (result: any, w: World) => unknown }> = {
  ping: { good: { n: 7 }, got: (r) => assert.equal(r.n, 7) },
  'git.status': { good: null, got: (r) => assert.equal(r.state, 'tracked') },
  'git.checkpoint': { good: { reason: 'book-close' }, got: (r) => assert.equal(r, null) },
  'git.credit': { aim: (p) => [{}, { withdrawn: true }].map((more) => ({ page: p, before: TRUTH, after: '<p>x</p>', ...more })), good: { page: 'lore/Tide.html', before: OPEN, after: CHANGED }, got: (r) => assert.equal(r, null) },
  'git.blame': { aim: (p) => [target(p), { page: p }], good: { page: 'lore/Tide.html' }, got: (r) => assert.equal(r.length, 2) },
  'git.findings': { good: null, got: (r) => assert.deepEqual(r.held, []) },
  'marks.list': { aim: (p) => [{ page: p }, { bookId: target(p).bookId ?? p }, { bookId: target(p).bookId ?? p, stamp: '' }], good: MARKED, got: (r) => assert.equal(r.length, 2) },
  'marks.add': { aim: (p) => [{ ...target(p), kind: 'comment', anchor, body: 'x' }], good: { ...MARKED, kind: 'comment', anchor, body: 'Which tide?' }, got: (r) => assert.equal(r.marks.length, 3) },
  'marks.reply': { aim: (p) => [{ ...target(p), markId: 'm-one1', body: 'x' }], good: { ...MARKED, markId: 'm-one1', body: 'This one.' }, got: (r) => assert.equal(r.marks[0].thread.length, 2) },
  'marks.state': { aim: (p) => [{ ...target(p), markId: 'm-one1', state: 'resolved' }, { ...target(p), markId: 'm-two2', state: 'accepted', on: target(p).chId ?? p }], good: { ...MARKED, markId: 'm-one1', state: 'resolved' }, got: (r) => assert.equal(r.marks[0].state, 'resolved') },
  'review.verdict': { aim: (p) => [{ ...target(p), markId: 'm-two2', state: 'flagged', reason: 'x' }], good: { ...MARKED, markId: 'm-two2', state: 'flagged', reason: 'No.' }, got: (r) => assert.ok(r) },
  'review.owners': { aim: (p) => [{ pages: [p] }, { tree: inTree(p).tree }], good: { pages: ['lore/Tide.html'] }, got: (r) => assert.deepEqual(r, { librarian: ['lore/Tide.html'] }) },
  'pages.list': { good: null, got: servedAlone },
  'pages.names': { good: {}, got: (r, w) => servedAlone(r.rows, w) },
  // of the librarian's notes only three have a place; the writer's, and the links, which are the writer's too, all have one
  'pages.lately': { good: null, got: (r, w) => servedAlone(r, w, 'lore/Recent.html') },
  'pages.backlinks': { aim: (p) => [{ id: p }], good: { id: 'lore/Tide.html' }, got: (r) => assert.ok(Array.isArray(r)) },
  'pages.dead-names': { good: {}, got: (r) => assert.ok(Array.isArray(r.names)) },
  'pages.properties': { good: null, got: (r) => assert.ok(r.keys.includes('type') && r.used) },
  'pages.tags': { good: null, got: (r) => assert.ok(Array.isArray(r)) },
  'pages.typed': { good: null, got: (r) => assert.ok(r.some((n: { id: string }) => n.id === 'lore/Tide.html')) },
  'pages.read': { aim: (p) => [{ id: p }], good: { id: 'lore/Tide.html' }, got: (r) => assert.equal(r.html, OPEN) },
  'pages.write': { aim: (p) => [{ id: p, before: TRUTH, after: '<p>x</p>' }], good: { id: 'lore/Written.html', before: OPEN, after: CHANGED }, got: (r) => assert.deepEqual(r, { ok: true }) },
  'pages.edit': {
    aim: (p) => ['author', 'librarian'].map((as) => ({ page: p, before: TRUTH, after: '<p>x</p>', as })),
    good: { page: 'lore/Edited.html', before: OPEN, after: CHANGED, as: 'librarian' }, got: (r) => assert.deepEqual(r, { ok: true }),
  },
  'pages.create': { aim: (p) => [{ ...inTree(p), html: '<p>x</p>' }], good: { tree: 'lore', path: 'Made.html', html: '<p>x</p>' }, got: (r) => assert.equal(r.id, 'lore/Made.html') },
  'pages.rename': {
    aim: (p) => [{ id: p, newPath: 'Brought.html', openBookId: null }, { id: 'lore/Tide.html', newPath: path.posix.relative('lore', p), openBookId: target(p).bookId ?? null }],
    good: { id: 'lore/Renamed.html', newPath: 'Named.html', openBookId: null }, got: (r) => assert.equal(r.id, 'lore/Named.html'),
  },
  'pages.point': {
    aim: (p) => [{ name: 'Gone', id: p }], good: { name: 'Gone', id: 'lore/Marked.html' },
    got: (r, w) => { assert.deepEqual([r.notes, r.left], [1, 0]); w.undo = r.undo; },
  },
  'pages.unpoint': { good: (w: World) => ({ undo: w.undo }), got: (r) => assert.deepEqual(r, { notes: 1, left: 0, known: true, recorded: true }) },
  'companion.read': { aim: (p) => [{ ...target(p), before: '', after: '<p>The Tide.</p>' }], good: { page: 'lore/Ref.html', before: '', after: '<p>The pier met the Tide.</p>' }, got: (r) => assert.deepEqual(r, { added: 1 }) },
  'companion.quiet': { aim: (p) => [{ page: p, quiet: true }], good: { page: 'lore/Ref.html', quiet: true }, got: (r) => assert.deepEqual(r, { quiet: ['lore/Ref.html'] }) },
  'companion.state': { good: null, got: (r) => assert.deepEqual(r, { quiet: ['lore/Ref.html'] }) },
  'ripple.run': { good: {}, got: (r) => assert.ok(r.said) },
  'ripple.embed': { good: {}, got: (r) => assert.equal(r.waiting, r.written) },
  'ripple.ask': { aim: (p) => [{ page: p }], good: { page: 'lore/Ref.html' }, got: (r) => assert.equal(r.made, true) },
  'ripple.decide': { aim: (p) => (p === 'lore/FileLink.html' ? [0, 1] : p === `wiki/${NAME}.html` ? [3, 4, 5, 6] : []).map((n) => ({ id: `r-00000000000${n}`, decision: 'apply' })), good: { id: 'r-000000000002', decision: 'reject' }, got: (r) => assert.equal(r.proposal.status, 'rejected') },
  'search.query': {
    good: { text: 'tide', scope: 'all', open: null, limit: 200, cap: 1000 },
    got: (r, w) => servedAlone(r.groups.flatMap((g: { hits: { page?: string; bookId?: string; chId?: string }[] }) => g.hits).map((hit: { page?: string; bookId?: string; chId?: string }) => ({ id: hit.page ?? `${hit.bookId}/chapters/${hit.chId}.html` })), w),
  },
  'ripple.overview': { good: null, got: (r) => assert.ok(r.brief) },
};

/** Payload fields that name no file. */
const PLAIN = new Set(['n', 'reason', 'before', 'after', 'kind', 'anchor', 'body', 'proposed', 'markId', 'state', 'html', 'as', 'quiet', 'caret', 'decision', 'tell', 'withdrawn', 'shown', 'since', 'text', 'scope', 'open', 'limit', 'cap', 'name', 'undo']);

test('every route of the server, every hoard tool route and every payload field that can name a file has a row', () => {
  const code = (text: string) => text.replace(/^\s*(\/\/|\/?\*).*$/gm, '');
  const literals = [
    ...[...code(source('http.ts')).matchAll(/\\?\/v1(\\?\/[\w-]*)*/g)].map((m) => m[0].replaceAll('\\', '')),
    ...[...code(HOARD).matchAll(/(["'`])(\/[a-z][^"'`]*|jobs\/)\1/g)].map((m) => m[2]!),
  ];
  // these three only tell which of the server's parts a path is for
  assert.deepEqual([...new Set(literals)].filter((l) => !['/v1', '/v1/', '/v1/hoard'].includes(l)).sort(), Object.keys(ROUTES).sort());
  assert.deepEqual(Object.keys(TAKES), Object.keys(ROUTES));
  for (const [channel, { aim }] of Object.entries(CHANNELS)) {
    const schema = new URL(`../../../schemas/ipc/hoard-${channel.replace('.', '-')}-v1.json`, import.meta.url);
    if (!existsSync(schema)) continue;
    const aimed = new Set(['lore/FileLink.html', 'book-2/chapters/c1.html'].flatMap((p) => (aim?.(p) ?? []).flatMap((payload) => Object.keys(payload as object))));
    const fields = Object.keys(JSON.parse(readFileSync(schema, 'utf8')).properties);
    assert.deepEqual(fields.filter((f) => !PLAIN.has(f) && !aimed.has(f)), [], `${channel} is aimed with each`);
  }
});

// three worlds at a time, to keep the file under a minute
describe('Requests-Reach-Served-Files-Alone', { concurrency: 3 }, () => {
  const cleanups: (() => unknown)[] = [];
  before(() => { isolateGitConfig({ after: (fn) => { cleanups.push(fn); } }, { name: 'Test', email: 'test@example.invalid' }); });
  after(async () => { for (const fn of cleanups.reverse()) await fn(); });
  for (const mode of ['one library folder', 'a list'] as const) {
    for (const arrival of ARRIVALS) {
      describe(`${mode}, the links ${arrival}`, { concurrency: 1 }, () => {
        let w: World;
        const cleanups: (() => unknown)[] = [];
        before(async () => { w = await world({ after: (fn) => { cleanups.push(fn); } }, mode, arrival); });
        after(async () => { for (const fn of cleanups.reverse()) await fn(); });

        for (const [route, ask] of Object.entries(ROUTES)) test(route, () => ask(w));

        if (arrival === 'there at the start') {
          test('no route takes a method that has no row', async () => {
            for (const [route, [url, ...taken]] of Object.entries(TAKES)) {
              // CONNECT asks for a tunnel, not for a route
              for (const method of METHODS.filter((m) => m !== 'CONNECT' && !taken.includes(m))) assert.equal((await w.call(method, url)).status, route === '/v1/hoard/' ? 404 : 405, `${method} ${url}`);
            }
          });
        }

        if (mode === 'a list') {
          test('an answer and a job kept from before a folder came off the list are told without its words, and nothing runs again', async () => {
            const again = await w.call('POST', '/v1/ops/marks.add', askedOnce);
            assert.deepEqual([again.status, again.json.code, again.json.replayed], [409, 'outcome_unknown', true]);
            const job = await w.call('GET', `/v1/ops/jobs/${w.old!.job}`);
            assert.deepEqual([job.status, job.json.state, job.json.error.code], [200, 'failed', 'outcome_unknown']);
          });
        }

        test('a finding about an unserved file is not told', async (t) => {
          const { gate } = w.library.history;
          const paths = ['lore/Tide.html', `lore/DirLink/${HID}.html`, ...(mode === 'a list' ? [`wiki/${HID}.html`] : [])];
          const told = async () => { const { findings, held } = (await w.op('git.findings', null)).json.result; return [findings.map((f: { path: string }) => f.path), held]; };
          const found = paths.map((p) => ({ path: p, rule: 'Citations-Resolve' as const, message: `${p} has ${p === paths[0] ? 'a tide' : SECRET}` }));
          t.mock.method(gate, 'findings', () => found);
          assert.throws(() => gate.refuse(paths, found));
          assert.deepEqual(await told(), [[paths[0]], [paths[0]]]);
          gate.release(paths);
        });

        test('every channel the server registers has a row', () => assert.deepEqual([...w.ops.channels].sort(), Object.keys(CHANNELS).sort()));

        for (const [channel, { aim, good, got }] of Object.entries(CHANNELS)) {
          test(channel, async () => {
            for (const payload of new Map(w.aims.flatMap((p) => aim?.(p) ?? []).map((o) => [JSON.stringify(o), o])).values()) {
              const reply = await w.op(channel, payload);
              // ripple says of a page or a card that is not there that something failed, in no words of its own
              assert.ok(reply.status < 500 || (channel.startsWith('ripple.') && reply.json.message === 'internal error'), `${channel} ${JSON.stringify(payload).slice(0, 200)}: ${JSON.stringify(reply.json)}`);
            }
            const reply = await w.op(channel, typeof good === 'function' ? good(w) : good);
            assert.equal(reply.status, 200, JSON.stringify(reply.json));
            await got(reply.json.result, w);
          });
        }

        test('an edit hoard\'s commit check refuses is told in the words of the finding about its page alone', async () => {
          w.fake.steer({ exit: 1, findings: [`${w.base}lore/Tide.html: GC2 human span changed in a librarian commit`, `wiki/${HID}.html: GC2 human span changed (${SECRET})`] });
          const { json: { result } } = await w.op('pages.edit', { page: 'lore/Tide.html', before: OPEN, after: CHANGED, as: 'librarian' });
          w.fake.steer({});
          assert.deepEqual([result.ok, result.reason], [false, 'refused'], JSON.stringify(result));
          assert.match(JSON.stringify(result.findings), /GC2 human span changed.*1 finding about/);
          assert.ok(w.lines.some((l) => JSON.stringify(l).includes(HID)), 'the log has the rest');
        });

        test('nothing of an unserved file is in the library or in the history but where it was', async () => {
          await w.op('git.checkpoint', { reason: 'book-close' });
          assert.deepEqual(holdingSecret(w.repo), w.heldAtStart);
          // git for Windows takes a junction for a folder, and a listed name that is a new link is left out everywhere
          const kept = arrival === 'made by hand in the clone' ? /^(120000 .*\n)?$/ : /^120000 /;
          for (const p of Object.keys(w.links)) assert.match(git(w.repo, 'ls-tree', 'HEAD', '--', `${w.base}${p}`), kept, `${p} is in the history as a link or not at all`);
        });

        test('while .neo holds a link every channel is refused, and the files beside it are served', async () => {
          const p = '.neo/pages/lore/Hid.html.json';
          const to = path.join(w.outside, `${HID}.html`);
          if (arrival === 'brought by a pull') await w.pull({ [p]: to });
          else { mkdirSync(path.dirname(path.join(w.lib, p)), { recursive: true }); symlinkSync(to, path.join(w.lib, p)); }
          w.takeStock();
          for (const [channel, { good }] of Object.entries(CHANNELS)) {
            const reply = await w.op(channel, typeof good === 'function' ? good(w) : good);
            assert.deepEqual([reply.status, reply.json.code], [409, 'linked'], channel);
          }
          for (const method of ['GET', 'PUT', 'DELETE']) assert.equal((await w.call(method, filePath(p), { headers: quoted(blobId(TRUTH)) })).status, 403, method);
          assert.equal((await w.call('GET', filePath('lore/Tide.html'))).status, 200);
        });

        test('a pull that an unserved file stops, and a clash in one, are told in /v1/state with their number and no name', async () => {
          const file = path.join('wiki', `${HID}.html`);
          const synced = async () => {
            await w.library.sync.runOnce();
            w.takeStock(); // the sync's own work: a settled clash leaves a copy
            return (await w.call('GET', '/v1/state')).json.history.sync as { state: string; message: string };
          };
          git(w.other, 'pull', '-q', '--rebase', 'origin', 'main');
          writeFileSync(path.join(w.other, file), 'changed in another clone');
          git(w.other, 'commit', '-q', '-a', '-m', 'theirs');
          git(w.other, 'push', '-q', 'origin', 'HEAD:main');
          writeFileSync(path.join(w.repo, file), 'changed by hand');
          const changed = await synced();
          assert.equal(changed.state, 'error');
          assert.match(changed.message, /: 1 file the server does not serve/);
          git(w.repo, 'commit', '-q', '-a', '-m', 'by hand');
          const clash = await synced();
          assert.equal(clash.state, 'ok', clash.message);
          assert.match(clash.message, /1 file the server does not serve clashed/);
        });
      });
    }
  }
});

/** A clone whose library is `library/`, or its top for a list, with one page, opened by the path `repo`. */
async function plain(t: Parameters<typeof tempHoard>[0], mode: Mode, seed: (lib: string) => void = () => {}, by = (repo: string) => repo) {
  const h = tempHoard(t, mode === 'a list' ? '' : 'library');
  const lib = path.join(h.repo, h.library);
  write(lib, 'lore/Tide.html', OPEN);
  seed(lib);
  // else git for Windows, which finds a file where it holds a link, takes the file for the link's target
  git(h.repo, 'config', 'core.symlinks', 'true');
  git(h.repo, 'add', '-A');
  git(h.repo, 'commit', '-q', '-m', 'seed');
  const l = await openWithHistory(t, { ...h, repo: by(h.repo) }, mode === 'a list' ? { folders: listFolders(['lore']) } : {});
  return { ...l, h, lib };
}

for (const mode of ['one library folder', 'a list'] as const) {
  test(`${mode}: a clone reached through a link is served from its real place, also when that link is led elsewhere later`, async (t) => {
    let alias = '';
    const { tree, history, lib, h } = await plain(t, mode, undefined, (repo) => { alias = `${repo}-by-link`; symlinkSync(repo, alias, 'junction'); return alias; });
    const { version } = await tree.read('lore/Tide.html');
    rmSync(alias);
    write(path.join(h.root, 'elsewhere', h.library), 'lore/Tide.html', TRUTH);
    symlinkSync(path.join(h.root, 'elsewhere'), alias, 'junction');
    await tree.put('lore/Tide.html', Buffer.from(CHANGED), { ifMatch: version });
    assert.equal((await tree.read('lore/Tide.html')).bytes.toString(), CHANGED);
    assert.equal(readFileSync(path.join(lib, 'lore/Tide.html'), 'utf8'), CHANGED);
    await history.commit('book-close');
    assert.equal(git(h.repo, 'show', `HEAD:${path.posix.join(h.library, 'lore/Tide.html')}`), CHANGED);
  });

  test(`${mode}: what a page's path led to while it was a link is not told as the page's former words`, async (t) => {
    const { history, h, lib } = await plain(t, mode, (dir) => symlinkSync(`../../${HID}.html`, path.join(dir, 'lore/Was.html')));
    const linked = git(h.repo, 'rev-parse', 'HEAD').trim();
    rmSync(path.join(lib, 'lore/Was.html'));
    write(lib, 'lore/Was.html', 'now words');
    git(h.repo, 'commit', '-q', '-a', '-m', 'a page in its place');
    assert.equal(await history.show(linked, 'lore/Was.html'), null);
    assert.equal(await history.show('HEAD', 'lore/Was.html'), 'now words', 'the twin: a page of one line is shown');
  });
}

/** Opens the tree alone on a clone that serves lore, with what a pull does while it works: `swap` puts a link to the outside in the place of `p`. */
async function swapping(t: Parameters<typeof tempHoard>[0], options: (swap: (p: string) => void, lib: string) => Partial<TreeOptions>) {
  const h = tempHoard(t, '');
  const outside = path.join(h.root, 'outside');
  write(outside, 'Tide.html', TRUTH);
  write(h.repo, 'lore/Tide.html', OPEN);
  const swap = (p: string) => {
    renameSync(path.join(h.repo, p), path.join(h.root, 'was'));
    symlinkSync(p.endsWith('.html') ? path.join(outside, 'Tide.html') : outside, path.join(h.repo, p), 'junction');
  };
  const tree = await openTree({ repo: h.repo, library: '', folders: listFolders(['lore']), state: h.state, log: captureLog().log, ...options(swap, h.repo) });
  t.after(() => tree.close());
  return { tree, h, outside, version: tree.version('lore/Tide.html')! };
}

for (const [holding, words] of [['other words', TRUTH], ['the very same words', OPEN]] as const) {
  test(`a file whose place a link to ${holding} takes while it is read is refused as not served, not told, nor said to be gone or changed`, async (t) => {
    let armed = false;
    const { tree, outside } = await swapping(t, (swap) => ({ readFile: async (file) => { if (armed) { armed = false; swap('lore/Tide.html'); } return readFile(file); } }));
    write(outside, 'Tide.html', words);
    assert.equal((await tree.read('lore/Tide.html')).bytes.toString(), OPEN);
    armed = true;
    await refused(tree.read('lore/Tide.html'), 'not_served', 403);
    assert.equal(armed, false);
  });
}

test('a link that goes round in a circle is refused before it is looked at', async (t) => {
  const { tree, h } = await swapping(t, () => ({}));
  const file = path.join(h.repo, 'lore/Tide.html');
  rmSync(file);
  symlinkSync(file, file);
  await refused(tree.read('lore/Tide.html'), 'not_served', 403);
});

test('a folder that a link takes the place of just before a move is moved into nowhere', async (t) => {
  let armed = false;
  const { tree, h, outside, version } = await swapping(t, (swap) => ({
    // the move has made lore/new and is about to rename the file into it
    syncDir: async () => { if (armed) { armed = false; swap('lore/new'); } },
  }));
  armed = true;
  await refused(tree.move('lore/Tide.html', 'lore/new/Brought.html', version), 'not_served', 403);
  assert.deepEqual([armed, readdirSync(outside), readFileSync(path.join(h.repo, 'lore/Tide.html'), 'utf8')], [false, ['Tide.html'], OPEN]);
});

/** The ways Windows also spells the folder `dir`: its drive in the other case, all of it in capitals, and by its short names where the disk makes them. */
const spellings: Record<string, (dir: string) => string> = {
  'the drive letter in the other case': (dir) => (/^[a-z]/.test(dir) ? dir[0]!.toUpperCase() : dir[0]!.toLowerCase()) + dir.slice(1),
  'capitals throughout': (dir) => dir.toUpperCase(),
  'short names': (dir) => execFileSync('powershell.exe', ['-NoProfile', '-Command', `(New-Object -ComObject Scripting.FileSystemObject).GetFolder('${dir}').ShortPath`], { encoding: 'utf8' }).trim(),
};
for (const [how, spell] of Object.entries(spellings)) {
  for (const mode of ['one library folder', 'a list'] as const) {
    test(`${mode}: a clone the server is given by ${how} is served, committed and told of as by its own name, and no link in it is followed`, { skip: process.platform !== 'win32' && 'only Windows takes the two for one folder' }, async (t) => {
      const outside = tempDir(t, 'neo-reach-outside-');
      write(outside, `${NAME}.html`, TRUTH);
      let given = '';
      const { tree, history, lib, h } = await plain(t, mode, undefined, (repo) => { given = spell(repo); return given; });
      assert.ok(existsSync(given), given);
      symlinkSync(outside, path.join(lib, 'lore/DirLink'), 'junction');
      const { version } = await tree.read('lore/Tide.html');
      await tree.put('lore/Tide.html', Buffer.from(CHANGED), { ifMatch: version });
      await history.commit('book-close');
      assert.equal(git(h.repo, 'show', `HEAD:${path.posix.join(h.library, 'lore/Tide.html')}`), CHANGED);
      assert.equal(servesFile(history.repo, path.join(lib, 'lore/Tide.html')), true);
      assert.equal(servesFile(history.repo, path.join(lib, `lore/DirLink/${NAME}.html`)), false);
      await refused(tree.read(`lore/DirLink/${NAME}.html`), 'not_served', 403);
      assert.equal(git(h.repo, 'ls-files', '--', path.posix.join(h.library, 'lore/DirLink')), '');
    });
  }
}

test('a library folder that a link has taken the place of is answered as moved, and no page is told as gone', async (t) => {
  const { tree, h, lib } = await plain(t, 'one library folder');
  const { version } = await tree.read('lore/Tide.html');
  renameSync(lib, `${lib}-away`);
  write(h.root, 'elsewhere/lore/Tide.html', TRUTH);
  symlinkSync(path.join(h.root, 'elsewhere'), lib, 'junction');
  await refused(tree.read('lore/Tide.html'), 'library_moved', 503);
  await refused(tree.put('lore/New.html', Buffer.from('x'), { ifNoneMatch: '*' }), 'library_moved', 503);
  await refused(tree.remove('lore/Tide.html', version), 'library_moved', 503);
  await assert.rejects(tree.rescan(['lore/Tide.html']));
  assert.equal(tree.version('lore/Tide.html'), version);
  assert.deepEqual(readdirSync(path.join(h.root, 'elsewhere', 'lore')), ['Tide.html']);
  rmSync(lib);
  renameSync(`${lib}-away`, lib);
  assert.equal((await tree.read('lore/Tide.html')).version, version, 'put back, it is served again');
});
