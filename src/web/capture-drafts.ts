// Words typed and not saved yet, one draft per tab for the box and for each list's "Add an item".
// A phone throws tabs away without telling them, so what a tab left behind is found by the tabs
// that come after it: taken up where there is nothing else, offered where there is.
import { newId, type Store } from './capture-store.ts';

/** `place`: '' for the box, or the list an item is for. `list`: how the box's switch stood. `from`: the drafts this is a copy of, by name, and their words, while they may still be there. */
export interface Draft { place: string; text: string; list: boolean; at: number; from?: [string, string][] }

export interface Drafts {
  keep(place: string, text: string, list: boolean): void;
  /** What belongs in this tab's box for a place: its own words, or else the newest left by a tab that is gone. */
  take(place: string): Draft | null;
  /** How many other drafts for a place were left by tabs that are gone. */
  others(place: string): number;
  /** The next of those, in place of this tab's own words, which are put aside with the rest. null: there is none, or no room to put them. */
  open(place: string): Draft | null;
  /** Finds out which tabs are open. Until then a draft of another tab is left alone. */
  look(): Promise<void>;
  /** Whether some words are held by this page alone, because the phone would not store them. */
  loose(): boolean;
}

/** `before`: the id this tab had until it was reloaded. `home`: where a list is now, by any name it had. `here`: the ids of the other open tabs. */
export interface DraftsOptions { store: Store; tab: string; before: string | null; home(place: string): string; here(): Promise<Set<string>>; now(): number }

interface Kept { name: string; tab: string; draft: Draft }

const DRAFT = 'draft';
const nameOf = (tab: string, place: string) => `${DRAFT}.${tab}.${place}`;

export function createDrafts({ store, tab, before, home, here, now }: DraftsOptions): Drafts {
  /** Words the phone would not store. */
  const held = new Map<string, Draft>();
  let gone = new Set<string>();
  /** The tab this one was before its reload, until it is known to be gone: a browser can also copy a tab, id and all. */
  let was = before;
  /** Those of its drafts this tab has taken up, and the words they held: a tab that was only copied may have typed on. */
  const taken = new Map<string, string>();
  /** What this tab put aside, to come round again after the rest. */
  const aside: string[] = [];

  function all(): Kept[] {
    return [...new Set([...store.names(DRAFT), ...held.keys()])].flatMap((name) => {
      const draft = held.get(name) ?? store.get<Draft>(name);
      // an earlier build kept one draft for the whole phone, under the bare name
      return draft === null ? [] : [{ name, tab: name.split('.')[1] ?? '', draft: { ...draft, place: draft.place ?? '', at: draft.at ?? 0 } }];
    });
  }

  const at = (place: string) => all().filter((k) => home(k.draft.place) === home(place));
  const mine = (place: string) => at(place).find((k) => k.tab === tab);

  function left(place: string): Kept[] {
    const own = mine(place)?.draft.text;
    return at(place).filter((k) => gone.has(k.tab) && k.draft.text !== '' && k.draft.text !== own)
      .sort((a, b) => aside.indexOf(a.tab) - aside.indexOf(b.tab) || b.draft.at - a.draft.at)
      .filter((k, i, sorted) => sorted.findIndex((other) => other.draft.text === k.draft.text) === i);
  }

  function remove(name: string): void {
    store.remove(name);
    held.delete(name);
  }

  function keep(place: string, text: string, list: boolean): void {
    const name = nameOf(tab, home(place));
    const draft: Draft = { place: home(place), text, list, at: now(), ...(taken.size > 0 ? { from: [...taken] } : {}) };
    const old = mine(place);
    if (old && old.name !== name) remove(old.name);
    if (text === '') {
      remove(name);
      if (list) store.spare(name, draft);
    } else if (store.set(name, draft)) held.delete(name);
    else held.set(name, draft);
  }

  /** Drops what tabs that are gone left for a place and this tab has too, or that holds no words. */
  function tidy(place: string): void {
    const own = mine(place);
    if (!own || held.has(own.name)) return;
    for (const k of at(place)) if (gone.has(k.tab) && ['', own.draft.text].includes(k.draft.text)) remove(k.name);
  }

  function takeUp({ draft }: Kept, place: string): Draft {
    keep(place, draft.text, draft.list);
    tidy(place);
    return draft;
  }

  /** A tab reloaded before it knew who was open leaves both its copy and what it copied. */
  function copied({ name, draft }: Kept): void {
    for (const [source, text] of [...draft.from ?? [], [name, draft.text] as const]) taken.set(source, text);
  }

  /** The old tab's drafts are this one's; a copied tab keeps its own. */
  function inherit(there: Set<string>): void {
    const free = all().filter((k) => k.tab !== tab && !there.has(k.tab));
    for (const k of free) {
      if (k.tab !== was || taken.has(k.name) || mine(k.draft.place)) continue;
      const { from: _, ...draft } = k.draft;
      if (store.set(nameOf(tab, draft.place), draft)) copied(k);
    }
    for (const { name, draft } of free) if (taken.get(name) === draft.text) remove(name);
    was = null;
    taken.clear();
  }

  return {
    keep,
    take(place) {
      const own = mine(place)?.draft;
      if (own?.text) return own;
      const old = at(place).find((k) => k.tab === was && !taken.has(k.name));
      if (old) {
        copied(old);
        keep(place, old.draft.text, old.draft.list);
        return old.draft;
      }
      const [next] = left(place);
      if (next) return takeUp(next, place);
      const bare = own ? undefined : at(place).filter((k) => gone.has(k.tab)).sort((a, b) => b.draft.at - a.draft.at)[0];
      return bare ? takeUp(bare, place) : own ?? null;
    },
    others: (place) => left(place).length,
    open(place) {
      const [next] = left(place);
      if (!next) return null;
      const own = mine(place);
      if (own?.draft.text) {
        const label = newId();
        if (!store.set(nameOf(label, own.draft.place), own.draft)) return null;
        gone.add(label);
        aside.push(label);
        remove(own.name);
      }
      return takeUp(next, place);
    },
    async look() {
      if (all().every((k) => k.tab === tab)) { inherit(new Set()); return; }
      const there = await here();
      inherit(there);
      gone = new Set(all().map((k) => k.tab).filter((id) => id !== tab && !there.has(id)));
      for (const { draft } of all()) tidy(draft.place);
    },
    loose: () => held.size > 0,
  };
}
