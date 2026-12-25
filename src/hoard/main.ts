// hoard's main half, which plugins-main.js starts once NEO's window is up. It answers the
// window half's health check (ping), and keeps the library's history in git: every
// landed write feeds the checkpoints, the window asks for one on a chapter switch or a
// book closing, and quitting waits for the pages being saved and makes one last commit. It keeps the writer's marks in
// sidecars under .neo/, which the history commits with the chapters, imports hoard's
// Markdown pages as page files, searches the library's files, and reads each
// chapter the writer leaves for wiki pages it names (companion/), and carries changes
// through the wiki for a judge outside NEO, on the writer's word (ripple/). The library's
// repository is looked at after activate returns, so NEO's start never waits on git.
// Every commit runs the pre-commit gate (git/gate.ts) over what it stages.
import { app, BrowserWindow, dialog, utilityProcess } from 'electron';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { HoardPingV1 } from '../generated/ipc/hoard-ping-v1.js';
import {
  validateHoardGitBlameV1, validateHoardGitCheckpointV1, validateHoardMarksAddV1, validateHoardMarksListV1,
  validateHoardMarksReplyV1, validateHoardMarksStateV1, validateHoardPingV1, validateHoardSearchQueryV1,
} from '../generated/validators.cjs';
import { checked } from './checked.ts';
import { startCompanion } from './companion/main.ts';
import { textconvCommand } from './git/blame.ts';
import { startGate } from './git/gate-main.ts';
import { GitLayer, resolveSettings } from './git/layer.ts';
import { LibrarianPairs } from './git/pair.ts';
import { createGit } from './git/runner.ts';
import { ATTRIBUTES } from './git/start.ts';
import { MarkStore, targeted } from './marks/store.ts';
import { startPages } from './pages/main.ts';
import { signalPageChanges } from './pages/signals.ts';
import type { PageStore } from './pages/store.ts';
import { startReview } from './review/main.ts';
import { startRipple } from './ripple/main.ts';
import { SearchClient, type WorkerProcess } from './search/client.ts';
import { startWiki } from './wiki/start.ts';

function ping(payload: unknown): HoardPingV1 {
  return checked('ping', validateHoardPingV1, payload);
}

// git's child processes cannot read inside app.asar; the build unpacks the textconv.
function unpacked(file: string): string {
  return file.replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
}

function settingsOf(host: NeoMainHost): unknown {
  try {
    return host.settings.get();
  } catch (err) {
    host.log('warn', 'hoard could not read its settings, so the git defaults apply', String(err));
    return {};
  }
}

function startHistory(host: NeoMainHost): GitLayer {
  const own = path.join(host.paths.userData, 'hoard');
  const hooksPath = path.join(own, 'git-hooks');
  mkdirSync(hooksPath, { recursive: true });
  const attributesFile = path.join(own, 'gitattributes');
  writeFileSync(attributesFile, `${ATTRIBUTES}\n`);
  const settings = resolveSettings(settingsOf(host), (message) => host.log('warn', message));
  const log = host.log.bind(host);
  const layer = new GitLayer({
    git: createGit({ git: settings.gitPath ?? undefined, hooksPath, log }),
    library: host.paths.library(),
    settings,
    attributesFile,
    textconv: textconvCommand(process.execPath, unpacked(path.join(host.paths.plugin, 'textconv.cjs')), {
      ELECTRON_RUN_AS_NODE: '1',
    }),
    log,
  });

  host.onAfterWrite((event) => layer.wrote(event.name));
  host.handle('git.checkpoint', (payload) => {
    layer.request(checked('git.checkpoint', validateHoardGitCheckpointV1, payload).reason);
    return null;
  });
  host.handle('git.blame', (payload) => layer.blame(targeted(checked('git.blame', validateHoardGitBlameV1, payload))));
  host.handle('git.status', () => layer.status());
  host.handle('git.keep-history', () => keepHistory(host, layer));
  return layer;
}

const CLOSE_WITHIN = 5_000;

// Before NEO quits, the page saves the closing window sent land, and then one last commit is
// made. Each has at most five seconds: whatever the commit misses is on disk and committed
// at the next start, and a note's words are kept by the window until its save answers.
function finishBeforeQuit(host: NeoMainHost, layer: GitLayer, pages: PageStore): void {
  const landed = async () => {
    const late = new Promise<void>((resolve) => { setTimeout(resolve, CLOSE_WITHIN); });
    await Promise.race([pages.settled(), late]);
    if (pages.busy) host.log('error', 'pages: a save was still running when NEO quit');
  };
  let closed = false;
  app.on('will-quit', (event) => {
    if (closed || (!pages.busy && layer.status().state !== 'tracked')) return;
    event.preventDefault();
    landed().then(() => layer.close(CLOSE_WITHIN)).finally(() => {
      closed = true;
      app.quit();
    });
  });
}

// Marks the writer makes in the window. The window sends ids and words; the store adds
// the time, the commit and who made it, which from this channel is always the author.
function startMarks(host: NeoMainHost, layer: GitLayer): MarkStore {
  const store = new MarkStore({
    library: () => host.paths.library(),
    head: () => layer.head(),
    wrote: (name) => layer.wrote(name),
    log: host.log.bind(host),
  });
  host.handle('marks.list', (payload) => {
    const { page, bookId } = checked('marks.list', validateHoardMarksListV1, payload);
    return page !== undefined ? store.list(page) : store.listBook(bookId as string);
  });
  host.handle('marks.add', (payload) => store.add(targeted(checked('marks.add', validateHoardMarksAddV1, payload)), 'author'));
  host.handle('marks.reply', (payload) => store.reply(targeted(checked('marks.reply', validateHoardMarksReplyV1, payload)), 'author'));
  host.handle('marks.state', (payload) => store.setState(targeted(checked('marks.state', validateHoardMarksStateV1, payload)), 'author'));
  return store;
}

// Search: the library's files are read in a worker process, started on the first
// search; the window searches the open book itself and asks here for the rest.
function startSearch(host: NeoMainHost): void {
  const client = new SearchClient({
    start: () => utilityProcess.fork(path.join(host.paths.plugin, 'search-worker.cjs'), [], { serviceName: 'NEO search' }) as unknown as WorkerProcess,
    library: () => host.paths.library(),
    log: host.log.bind(host),
  });
  host.handle('search.query', (payload) => client.search(checked('search.query', validateHoardSearchQueryV1, payload)));
  app.on('will-quit', () => client.stop());
}

// The writer chose Keep Library History from the Plugins menu, so the answer is theirs
// to read: a message box, never while they type.
async function keepHistory(host: NeoMainHost, layer: GitLayer) {
  const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const show = (type: 'info' | 'warning', message: string, detail: string) =>
    (parent ? dialog.showMessageBox(parent, { type, message, detail }) : dialog.showMessageBox({ type, message, detail }));
  try {
    const before = layer.status().state;
    const started = await layer.keepHistory();
    await show(
      'info',
      before === 'tracked' ? 'This library\'s history is already kept in git.' : 'NEO now keeps this library\'s history in git.',
      `Each pause in your writing is committed in ${host.paths.library()}.`,
    );
    return { started: started.started, commit: started.committed?.commit ?? null };
  } catch (err) {
    await show('warning', 'NEO could not keep this library\'s history.', err instanceof Error ? err.message : String(err));
    throw err;
  }
}

export function activate(host: NeoMainHost): void {
  host.handle('ping', ping);
  const layer = startHistory(host);
  const gate = startGate(host, layer);
  const pairs = new LibrarianPairs({ layer, library: () => host.paths.library(), log: host.log.bind(host) });
  const marks = startMarks(host, layer);
  // The page store starts after git opens; an import that writes pages before then has no index to refresh.
  const pageHolder: { store?: { list(): Promise<unknown>; announce: PageStore['announce'] } } = {};
  startWiki(host, layer, { pageMarks: marks, pageImported: (change) => pageHolder.store?.announce(change), pagesWrote: async () => pageHolder.store?.list().catch((err: unknown) => host.log('warn', 'pages: the trees did not list after an import', String(err))) });
  startSearch(host);
  const opened = layer.open().catch((err: unknown) => host.log('error', 'git.open failed', String(err)));
  const { store: pages } = startPages(host, layer, opened);
  pageHolder.store = pages;
  finishBeforeQuit(host, layer, pages);
  // Every stored-page save, whoever makes it, is announced here and nowhere else.
  signalPageChanges(pages, gate, pairs, host.log.bind(host));
  startReview(host, marks, { layer, pages });
  startCompanion(host, layer, marks, pages);
  startRipple(host, layer, pages, marks);
}
