// A phone for the capture tests: its storage, its connection to the real server, and its desk.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createRemote } from '../../../src/store/sync/remote.ts';
import { compose } from '../../../src/web/capture-page.ts';
import { createDesk, type Desk, type Notice } from '../../../src/web/capture-desk.ts';
import { createStore } from '../../../src/web/capture-store.ts';
import { startServer, tempHoard, type Client } from '../server/support.ts';

interface Cleanup { after(fn: () => void): void }

/** localStorage, with room for `room` characters. */
export class PhoneStorage implements Storage {
  [name: string]: unknown;
  readonly kept = new Map<string, string>();
  room = Infinity;
  get length(): number { return this.kept.size; }
  key(i: number): string | null { return [...this.kept.keys()][i] ?? null; }
  getItem(k: string): string | null { return this.kept.get(k) ?? null; }
  setItem(k: string, v: string): void {
    const others = [...this.kept].reduce((n, [key, value]) => n + (key === k ? 0 : key.length + value.length), 0);
    if (others + k.length + v.length > this.room) throw new DOMException('full', 'QuotaExceededError');
    this.kept.set(k, v);
  }
  removeItem(k: string): void { this.kept.delete(k); }
  clear(): void { this.kept.clear(); }
}

/** `up`; `down`: nothing is sent; `lost`: the server acts and the answer never arrives. */
export type Line = 'up' | 'down' | 'lost';
export interface Phone { storage: PhoneStorage; line: Line; next: Line[]; asked: string[]; lines: string[]; notices: Notice[]; desk: Desk; changed?(): void; reload(): Desk; save(text: string, asList?: boolean): string }

export const DAY = new Date(2026, 11, 24, 22, 47);

export function phone(url: string, t: Cleanup, options: { answer?: (method: string, address: string) => Response | null } = {}): Phone {
  const self = { storage: new PhoneStorage(), line: 'up', next: [], asked: [], lines: [], notices: [] } as unknown as Phone;
  const flaky: typeof fetch = async (input, init) => {
    const now = self.next.shift() ?? self.line;
    const address = decodeURIComponent(String(input).slice(url.length));
    self.asked.push(`${init?.method} ${address}`);
    if (now === 'down') throw new TypeError('Failed to fetch');
    const made = options.answer?.(String(init?.method), address);
    if (made) return made;
    const res = await fetch(input, init);
    const body = await res.arrayBuffer();
    if (now === 'lost') throw new TypeError('Failed to fetch');
    return new Response(body, { status: res.status, headers: res.headers });
  };
  const log = (message: string) => { self.lines.push(message); };
  self.reload = () => {
    self.desk?.close();
    self.desk = createDesk({ remote: createRemote({ url, device: 'phone', fetch: flaky }), store: createStore(self.storage, log), log, now: () => DAY, notice: (n) => { self.notices.push(n); }, changed: () => { self.changed?.(); } });
    return self.desk;
  };
  self.save = (text, asList = false) => self.desk.keep(compose(text, asList, DAY)!)!;
  self.reload();
  t.after(() => self.desk.close());
  return self;
}

/** A tap on the item at `index`, on a page drawn just now. */
export function tap(desk: Desk, key: string, index: number, on: boolean): void {
  const items = desk.open(key)!.page!.items;
  desk.tick(key, { text: items[index].text, nth: items.slice(0, index).filter((i) => i.text === items[index].text).length }, on);
}

export interface Shop { client: Client; url: string; repo: string; inbox(): string[]; text(name: string): string }

/** The real server on a temporary library, and what its inbox holds on disk. */
export async function shop(t: Cleanup): Promise<Shop> {
  const hoard = tempHoard(t);
  const { client } = await startServer(t, hoard);
  const dir = path.join(hoard.repo, 'library', 'inbox');
  return {
    client, url: client.url, repo: hoard.repo,
    inbox: () => { try { return readdirSync(dir).sort(); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; } },
    text: (name) => readFileSync(path.join(dir, name), 'utf8'),
  };
}
