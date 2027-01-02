// Runs after pocket-bridge.js and before the app: the calls on window.neo that touch the library go
// to the server instead of the phone's folder. Spelling, language and menus stay Pocket's.
import { createRemote } from '../store/sync/remote.ts';
import { appHeld } from './app-held.ts';
import { installBack } from './back.ts';
import { startDevices } from './devices.ts';
import { extraCalls, type Zip } from './extras.ts';
import { createServerFiles } from './files.ts';
import { untilSent, whatWaits, type Where } from './kept-here.ts';
import { pageState, puttingBack, unsavedPages } from './page.ts';
import { pluginCalls } from './plugin.ts';
import { SENDING_MS } from './sign-in-lock.ts';
import { createWebStore } from './store.ts';
import type { NetState, Say } from './status.ts';
import { keepTyping } from './typing.ts';
import { createStatusLine, download, untilRead } from './ui.ts';
import { createUnsent } from './unsent.ts';
import { createWrites } from './writes.ts';

declare const JSZip: new () => Zip;
declare const flushAllSaves: () => void;
declare const keepUnsavedWords: () => unknown;
declare const stopReadAloud: (leaveCaret: boolean) => void;

const RETRY_MS = 15_000;
const LOOK_MS = 3_000;
/** What words that wait are given to go before this device is removed. */
const BEFORE_REMOVAL_MS = 10_000;
/** What another tab is given to say that it is there. */
const ANSWER_MS = 250;

const win = window as unknown as {
  neo: Record<string, unknown>;
  NeoI18n?: { t: Say; getLocale(): string };
  toast?(message: string, ms?: number): void;
  pocketBack?(): boolean;
  NeoNotes: { onlyPage(): boolean; back(): void };
  /** The plugin's window half: what was typed in a note, and the section over the list of notes (src/hoard/renderer.ts). */
  hoard?: {
    paneMarks: { flush(): Promise<void>; offline(is: boolean): void; stored(offline: boolean): boolean };
    sections: { close(): boolean };
    panel: { close(): boolean };
  };
  /** The small menu, whoever opened it (app/core.js); `close` is there while one is up. */
  popMenu?: { close?: (() => void) | null };
  NeoSplit?: { isOpen(): boolean; close(): void };
};
const t: Say = (text, vars) => (win.NeoI18n ? win.NeoI18n.t(text, vars) : text);

/** A browser may refuse a page any storage at all; then words wait in the page only. */
function browserStorage(): Storage | null {
  try {
    window.localStorage.getItem('neo-device');
    return window.localStorage;
  } catch (err) {
    console.warn('this browser lets the page keep nothing', err);
    return null;
  }
}

// no crypto.randomUUID over plain http
const random = () => crypto.getRandomValues(new Uint32Array(2)).reduce((out, n) => out + n.toString(36), '');

function deviceName(storage: Storage | null): string {
  const held = storage?.getItem('neo-device');
  if (held) return held;
  const name = `browser-${random().slice(0, 6)}`;
  try {
    storage?.setItem('neo-device', name);
  } catch (err) {
    console.warn('the device name lasts until the page is left', err);
  }
  return name;
}

/** From a note that has the screen to itself to what it was opened from; false when none has. */
function toList(): boolean {
  if (!win.NeoNotes.onlyPage()) return false;
  win.NeoNotes.back();
  return true;
}

/** Closes what is open over a note or in it: the panel, or a property's field, which keeps what was typed. */
function closeInNote(): boolean {
  if (win.hoard?.panel.close()) return true;
  const field = document.activeElement;
  if (!(field instanceof HTMLInputElement) || !field.matches('.hoard-prop-input')) return false;
  field.blur();
  return true;
}

/** Closes the first thing that is open, as Back does; false when there is nothing to close. */
function closeOne(): boolean {
  const shown = (id: string) => { const el = document.getElementById(id); return el && !el.hidden ? el : null; };
  if (shown('web-down') || shown('firstrun')) return false; // neither is something to be closed
  const menu = shown('pocket-menu');
  if (menu) { menu.hidden = true; return true; }
  if (win.popMenu?.close) { win.popMenu.close(); return true; }
  // a note, and the page beside the book, lie under the panes, and over the book
  if (!document.querySelector('#nav-pane.open, #side-pane.open, .modal-backdrop:not([hidden])')) {
    if (closeInNote()) return true;
    if (win.NeoSplit?.isOpen()) { win.NeoSplit.close(); return true; }
  }
  if (win.pocketBack?.()) return true;
  return toList() || win.hoard?.sections.close() === true;
}

/** What was typed in the note shown, sent now. The editor keeps what does not go, and says so. */
function saveNote(): void {
  win.hoard?.paneMarks.flush().catch((err) => console.error('the note was not saved', err));
}

/** When a check goes by, what is asked of the server waits for it; a save's words wait by themselves, as for a connection. */
const signIn = window.neoSignIn;
/** Words that waited under the cover have not waited for the server. */
let openedAt = 0;
const storage = browserStorage();
const session = random();
const unsent = createUnsent(storage, { session });
const device = deviceName(storage);
const files = createServerFiles({
  url: location.origin,
  device,
  fetch: signIn.fetch,
  onOnline: (now) => {
    line.render();
    win.hoard?.paneMarks.offline(!now);
    if (now) saveNote();
  },
});
/** Whether the Notes screen has a note on it, and what its words wait in. */
function noteShown(): NetState['note'] {
  if (!document.querySelector('#notes-page .hoard-note-editor')?.checkVisibility()) return '';
  return window.matchMedia('(pointer: coarse)').matches ? 'phone' : 'browser';
}
const line = createStatusLine({
  t,
  storage,
  state: () => {
    const { since, unstored, refused } = writes.waits();
    const note = noteShown();
    const offline = !files.online || navigator.onLine === false;
    const isKept = win.hoard?.paneMarks.stored(offline) ?? (note === '' || !!storage);
    return { offline, waitingSince: since === null ? null : Math.max(since, openedAt), unstored: unstored || !isKept, refused, unreadable: unsent.unreadable(), note };
  },
});
const writes = createWrites({ files, unsent, session, notify: (notice) => line.notify(notice), changed: line.render, here: () => t('this browser'), page: pageState(appHeld), putBack: puttingBack(appHeld) });
const store = createWebStore({ files, writes, t, notify: (notice) => line.notify(notice), pageBase: (bookId, name) => appHeld()?.sidecarBase[`${bookId}/${name}`] });
const extras = extraCalls({
  t,
  say: (message) => win.toast?.(message, 8000),
  save: download,
  zip: () => new JSZip(),
  post: (path, init) => fetch(path, init),
});

const remote = createRemote({ url: location.origin, device, timeoutMs: 15_000, fetch: signIn.fetch });
/** Tells the line at the top, and has the page look out for the server's return. */
const unanswered = (err: unknown): never => { files.answers(); throw err; };
/** An answer is the server's return, which the line at the top is to say no later than the note does. */
const answered = <T>(answer: T): T => { if (!files.online) files.answers(); return answer; };
const plugin = pluginCalls({
  op: (channel, payload, key) => remote.op(channel, payload, key).then(answered, unanswered),
  job: (id) => remote.job(id).then(answered, unanswered),
  t,
  newKey: () => `${device}-${random()}`,
  wait: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
  // with noopener the answer is null whether or not it opened, so the tab is cut loose by hand
  openAddress: (href) => {
    if (href.startsWith('mailto:')) { location.href = href; return true; } // the phone's mail app takes it, and the page stays
    const tab = window.open('about:blank', '_blank');
    if (!tab) return false;
    tab.opener = null;
    tab.location.href = href;
    return true;
  },
});

window.addEventListener('storage', (event) => {
  unsent.heard(event);
  if (!event.key || event.key.startsWith('neo-notice:')) line.redraw();
});
unsent.beat();
// so that words left by a tab that is gone are sent at once, and those of one that is there are not
const called = unsent.rollCall(() => new Promise((resolve) => { setTimeout(resolve, ANSWER_MS); }));

let started = false;
async function readLibrary(): Promise<unknown> {
  if (started) return store.readLibrary();
  await called;
  const library = await untilRead(t, () => store.readLibrary(), () => unsent.list().some((entry) => entry.kind !== 'gone'));
  started = true;
  return library;
}

// tellsUnsent: the line at the top says where unsent words are, so the app raises no notice of its own
Object.assign(win.neo, store, extras, plugin, { readLibrary, tellsUnsent: true });

function send(): void {
  if (signIn.now.at !== 'open') return;
  writes.resend().catch((err) => console.error('waiting words were not sent', err));
}
/** The page is going out of sight, and on a phone may never come back. What was typed in a note is the plugin's to keep. */
function leaving(): void {
  if (!appHeld()) return;
  flushAllSaves();
  keepUnsavedWords();
  for (const words of unsavedPages(appHeld())) unsent.add(words);
}

/** What is typed is stored, in a note as well as in a book. `sends`: and the note's is on its way. */
function storeTyped(sends: boolean): void {
  leaving();
  if (sends) saveNote();
  win.hoard?.paneMarks.stored(true);
}
/** Where words wait for the server: this page's own, and those the browser keeps of the other pages'. */
function waits(): Where[] {
  return [...new Set<Where>([
    ...(unsent.hasUnstored() ? ['books' as const] : []),
    ...(win.hoard?.paneMarks.stored(false) === false ? ['notes' as const] : []),
    ...(storage ? whatWaits(storage) : []),
  ])];
}
/** All that waits is sent, also under the cover of a lock. Where words still wait after `ms`. */
function sendAll(ms: number): Promise<Where[]> {
  storeTyped(true);
  writes.resend().catch((err) => console.error('waiting words were not sent', err));
  return untilSent({ waits, ms });
}

/** The bar a phone draws round the page takes the ground of the page theme chosen in the app. */
function followTheme(): void {
  const bar = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!bar) { console.warn('the page has no theme colour to set'); return; }
  const paint = () => { bar.content = getComputedStyle(document.body).backgroundColor; };
  new MutationObserver(paint).observe(document.body, { attributes: true, attributeFilter: ['class'] });
}

signIn.onLeave(() => { if (appHeld()?.book) stopReadAloud(false); });
signIn.onLeave(() => { storeTyped(true); });
signIn.onLock(() => sendAll(SENDING_MS));
// a chapter's save that was turned away would else wait for the app's next round of saving, up to 20 seconds off
signIn.onOpen(() => { openedAt = Date.now(); send(); if (appHeld()) flushAllSaves(); });
startDevices({
  t, locale: () => win.NeoI18n?.getLocale() ?? 'en', signIn, storage, tell: (news) => line.tell(news),
  send: () => sendAll(BEFORE_REMOVAL_MS), waits: () => { storeTyped(false); return waits(); },
});
followTheme();
installBack(window, closeOne);
document.getElementById('notes-all')?.addEventListener('click', toList);
// a page picked in the Pages tab opens behind the pane, which steps aside as it does for a chapter (app/nav.js)
document.getElementById('nav-pane')?.addEventListener('click', ({ currentTarget, target }) => {
  const pane = currentTarget as HTMLElement;
  if ((target as Element).closest('.hoard-tree-name[data-key$=".html"]') && pane.dataset.pinned !== '1') pane.classList.remove('open');
});
window.addEventListener('online', () => { send(); saveNote(); });
window.addEventListener('offline', () => line.render());
window.addEventListener('pagehide', () => { leaving(); unsent.rest(); });
window.addEventListener('pageshow', () => unsent.beat());
// between two keys, where the browser can tell: a long chapter takes a slow phone about 10 ms
const inAGap = (act: () => void) => { if (window.requestIdleCallback) window.requestIdleCallback(act, { timeout: 500 }); else act(); };
document.addEventListener('input', keepTyping({ held: appHeld, writes, later: (act, ms) => { setTimeout(inAGap, ms, act); } }));
document.addEventListener('visibilitychange', () => (document.visibilityState === 'hidden' ? leaving() : send()));
window.addEventListener('beforeunload', (event) => { if (unsent.hasUnstored()) event.preventDefault(); });
setInterval(() => {
  unsent.beat();
  unsent.look();
  if (unsent.list().length) send();
  // with nothing it will take, only asking tells that the server is back
  if (!files.online) files.refresh().catch((err) => console.debug('the server does not answer yet', err));
}, RETRY_MS);
setInterval(() => line.render(), LOOK_MS);
