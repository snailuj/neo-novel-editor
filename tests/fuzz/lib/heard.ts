// Which of the others' changes of each chapter a device has heard of. Every write, delete or
// undo by one of them has a number, and a copy knows the last one of each that is in it. The
// server learns what a device knew when it takes that device's send of the chapter; a device
// learns what the server knows once its own file is the server's. A change on a page no save has
// put on the disk is in nobody's copy.
export type Copies = 'server' | (string & {});
type Turns = ReadonlyMap<string, number>;

export interface Hearing {
  /** The last change each of them made of each chapter. */
  last: Map<string, Map<string, number>>;
  /** What each copy knows, by chapter and copy. */
  known: Map<string, Map<Copies, Map<string, number>>>;
  /** The devices, and the text of a chapter in a copy: null with no file. */
  devices: readonly string[];
  text(copy: Copies, p: string): string | null;
}

export const newHearing = (): Hearing => ({ last: new Map(), known: new Map(), devices: [], text: () => null });

const within = <K, V>(map: Map<string, Map<K, V>>, p: string): Map<K, V> => {
  const found = map.get(p) ?? new Map<K, V>();
  map.set(p, found);
  return found;
};

/** What the copy knows, and these. */
function withTurns(h: Hearing, p: string, copy: Copies, turns: Turns): Map<string, number> {
  const mine = new Map(h.known.get(p)?.get(copy));
  for (const [who, n] of turns) mine.set(who, Math.max(mine.get(who) ?? 0, n));
  return mine;
}
/** The copy knows these too from now on. */
function learns(h: Hearing, p: string, copy: Copies, turns: Turns): void {
  within(h.known, p).set(copy, withTurns(h, p, copy, turns));
}

/** What `who` has done to the chapter so far is in its own copy. */
export function landed(h: Hearing, p: string, who: string): void {
  const n = h.last.get(p)?.get(who);
  if (n) learns(h, p, who, new Map([[who, n]]));
}

/** `who` changes the chapter, the `n`th change of all. */
export function turned(h: Hearing, p: string, who: string, n: number): void {
  within(h.last, p).set(who, n);
}

/** The device sends the chapter. Returns what to call once the server has it: it knows what the device knew as it sent. */
export function sending(h: Hearing, p: string, device: string): () => void {
  hears(h, p);
  const knew = new Map(h.known.get(p)?.get(device));
  return () => learns(h, p, 'server', knew);
}

/** What a device whose file of the chapter is the server's has by that, which is what the server has; null with a change of its own there still to send: then the two are alike by chance. */
function fromServer(h: Hearing, p: string, device: string): Turns | null {
  const known = h.known.get(p);
  const server = known?.get('server');
  if (!server || (known!.get(device)?.get(device) ?? 0) > (server.get(device) ?? 0)) return null;
  return h.text(device, p) === h.text('server', p) ? server : null;
}
/** Each device whose file of the chapter is the server's has heard what the server has. */
export function hears(h: Hearing, p: string): void {
  for (const device of h.devices) { const turns = fromServer(h, p, device); if (turns) learns(h, p, device, turns); }
}

/** A tick is over that left the device nothing of the chapter to send, and its file is the server's: whatever it did there came to nothing, or is heard of. */
export function rests(h: Hearing, device: string, owes: ReadonlySet<string>): void {
  for (const [p, known] of h.known) {
    const mine = known.get(device);
    if (mine && !owes.has(p) && h.text(device, p) === h.text('server', p)) learns(h, p, 'server', mine);
  }
}

/** Every copy is the same: each has all that landed in one. */
export function allHeard(h: Hearing): void {
  for (const [p, last] of h.last) {
    const known = h.known.get(p);
    const landed = new Map([...last.keys()].map((who) => [who, known?.get(who)?.get(who) ?? 0]));
    for (const copy of ['server', ...h.devices]) learns(h, p, copy, landed);
  }
}

/** What a device knows of a chapter at this moment. */
export type Knew = Turns;
export function knows(h: Hearing, p: string, device: string): Knew {
  hears(h, p);
  return new Map(h.known.get(p)?.get(device));
}
/** The same, and nobody's knowledge is any other for the asking: what a device has at a moment nothing else asks about. */
export const knowsIfAsked = (h: Hearing, p: string, device: string): Knew => withTurns(h, p, device, fromServer(h, p, device) ?? new Map());
/** Whether it had heard of the `n`th change, which `who` made. */
export const hadHeard = (knew: Knew, who: string, n: number): boolean => n <= (knew.get(who) ?? 0);
