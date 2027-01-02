// The quick capture page's service worker. It holds that page's files, so the page opens with no
// connection, and it answers for nothing else: not the server's API, not the writing page.
// A new build is taken in beside the old and takes over once no page is using the old one, so
// one load never gets the heading of one build and the script of another.

/** Each held path and the SHA-1 of its bytes, and the cache named for them all: set at build. */
declare const FILES: Record<string, string>;
declare const CACHE: string;

// the parts of the worker's scope used here; TypeScript's own types for it clash with the page's
interface Lasting { waitUntil(work: Promise<unknown>): void }
interface Asked { request: Request; respondWith(answer: Promise<Response>): void }
declare function addEventListener(type: 'install' | 'activate', listener: (event: Lasting) => void): void;
declare function addEventListener(type: 'fetch', listener: (event: Asked) => void): void;

async function sha1(bytes: ArrayBuffer): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-1', bytes));
  return [...hash].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Fails, leaving the old worker in charge, unless every file is the one this build was made of. */
async function takeIn(): Promise<void> {
  const cache = await caches.open(CACHE);
  await Promise.all(Object.entries(FILES).map(async ([path, expected]) => {
    const got = await fetch(path, { cache: 'reload' });
    const found = got.ok ? await sha1(await got.clone().arrayBuffer()) : String(got.status);
    if (found !== expected) throw new Error(`${path} is not the file of this build (${found})`);
    await cache.put(path, got);
  }));
}

async function dropOld(): Promise<void> {
  const old = (await caches.keys()).filter((name) => name.startsWith('capture-') && name !== CACHE);
  await Promise.all(old.map((name) => caches.delete(name)));
}

async function held(request: Request, path: string): Promise<Response> {
  const found = await (await caches.open(CACHE)).match(path, { ignoreVary: true });
  if (found) return found;
  console.warn('the browser has dropped a held file; asking the server', path);
  return fetch(request);
}

addEventListener('install', (event) => { event.waitUntil(takeIn()); });
addEventListener('activate', (event) => { event.waitUntil(dropOld()); });
addEventListener('fetch', (event) => {
  const { origin, pathname } = new URL(event.request.url);
  if (event.request.method !== 'GET' || origin !== location.origin || !Object.hasOwn(FILES, pathname)) return;
  event.respondWith(held(event.request, pathname));
});
