// Runs after pocket-bridge.js and before the app: the calls on window.neo that touch the library go
// to the server instead of the phone's folder. Spelling, language and menus stay Pocket's.
import { appHeld } from './app-held.ts';
import { installBack } from './back.ts';
import { extraCalls, type Zip } from './extras.ts';
import { createServerFiles } from './files.ts';
import { pageState, unsavedPages } from './page.ts';
import { createWebStore } from './store.ts';
import type { Say } from './status.ts';
import { createStatusLine, download, untilRead } from './ui.ts';
import { createUnsent } from './unsent.ts';
import { createWrites } from './writes.ts';

declare const JSZip: new () => Zip;
declare const flushAllSaves: () => void;
declare const keepUnsavedWords: () => unknown;

const RETRY_MS = 15_000;
const LOOK_MS = 3_000;

const win = window as unknown as {
  neo: Record<string, unknown>;
  NeoI18n?: { t: Say };
  toast?(message: string, ms?: number): void;
  pocketBack?(): boolean;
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

/** Closes the first thing that is open, as Back does; false when there is nothing to close. */
function closeOne(): boolean {
  const shown = (id: string) => { const el = document.getElementById(id); return el && !el.hidden ? el : null; };
  if (shown('web-down') || shown('firstrun')) return false; // neither is something to be closed
  const menu = shown('pocket-menu');
  if (menu) { menu.hidden = true; return true; }
  return win.pocketBack?.() ?? false;
}

const storage = browserStorage();
const session = random();
const unsent = createUnsent(storage, { session });
const files = createServerFiles({ url: location.origin, device: deviceName(storage), onOnline: () => line.render() });
const line = createStatusLine({
  t,
  storage,
  state: () => {
    const waiting = unsent.list();
    return { offline: !files.online || navigator.onLine === false, waitingSince: waiting[0]?.at ?? null, unstored: unsent.hasUnstored() };
  },
});
const writes = createWrites({ files, unsent, session, notify: line.notify, changed: line.render, here: () => t('this browser'), page: pageState(appHeld) });
const store = createWebStore({ files, writes, t, notify: line.notify, pageBase: (bookId, name) => appHeld()?.sidecarBase[`${bookId}/${name}`] });
const extras = extraCalls({
  t,
  say: (message) => win.toast?.(message, 8000),
  save: download,
  zip: () => new JSZip(),
  post: (path, init) => fetch(path, init),
});

let started = false;
async function readLibrary(): Promise<unknown> {
  if (started) return store.readLibrary();
  const library = await untilRead(t, () => store.readLibrary(), () => unsent.list().length > 0);
  started = true;
  return library;
}

// tellsUnsent: the line at the top says where unsent words are, so the app raises no notice of its own
Object.assign(win.neo, store, extras, { readLibrary, tellsUnsent: true });

function send(): void {
  writes.resend().catch((err) => console.error('waiting words were not sent', err));
}
/** The page is going out of sight, and on a phone may never come back. */
function leaving(): void {
  if (!appHeld()) return;
  flushAllSaves();
  keepUnsavedWords();
  for (const words of unsavedPages(appHeld())) unsent.add(words);
}

/** The bar a phone draws round the page takes the ground of the page theme chosen in the app. */
function followTheme(): void {
  const bar = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!bar) { console.warn('the page has no theme colour to set'); return; }
  const paint = () => { bar.content = getComputedStyle(document.body).backgroundColor; };
  new MutationObserver(paint).observe(document.body, { attributes: true, attributeFilter: ['class'] });
}

followTheme();
installBack(window, closeOne);
window.addEventListener('online', send);
window.addEventListener('offline', () => line.render());
window.addEventListener('pagehide', leaving);
document.addEventListener('visibilitychange', () => (document.visibilityState === 'hidden' ? leaving() : send()));
window.addEventListener('beforeunload', (event) => { if (unsent.hasUnstored()) event.preventDefault(); });
setInterval(() => {
  if (unsent.list().length) send();
  // with nothing to send, only asking tells that the server is back
  else if (!files.online) files.refresh().catch((err) => console.debug('the server does not answer yet', err));
}, RETRY_MS);
setInterval(() => line.render(), LOOK_MS);
