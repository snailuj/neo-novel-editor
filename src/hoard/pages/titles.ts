// Which page a [[link]] names. A target resolves by title, folded by key() as the link
// grammar folds it (case, a folder path and .md set aside). The trees are
// looked in as TREES orders them, so a wiki page wins over a source of the same title. Pure.
import { key } from '../../librarian/links.ts';
import { isUnread, TREES, type Tree } from './identity.ts';

export interface Titled {
  id: string;
  tree: Tree;
  title: string;
}

export interface TitleIndex<P extends Titled> {
  /** The page a link target reaches, or undefined. */
  resolve(target: string): P | undefined;
  /** The page of `tree` already holding this title, other than `except`; undefined if free. */
  taken(tree: Tree, title: string, except?: string): P | undefined;
  /** A page of any other tree holding this title; undefined if none. */
  elsewhere(tree: Tree, title: string): P | undefined;
  /** Groups of pages in one tree whose titles fold alike; the first of each group is the one that resolves. */
  duplicates: P[][];
}

const byId = (a: Titled, b: Titled) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * A title index that create and rename keep up to date page by page, so a store need not
 * walk its trees again for each request. Each group stays sorted by id, so the first of a
 * group is the one that resolves whatever order the pages came in.
 */
export class Titles<P extends Titled> implements TitleIndex<P> {
  readonly #byTree: ReadonlyMap<Tree, Map<string, P[]>> = new Map(TREES.map((tree) => [tree, new Map<string, P[]>()]));
  readonly #ids = new Map<string, P>();

  constructor(pages: readonly P[] = []) {
    for (const page of pages) this.add(page);
  }

  has(id: string): boolean {
    return this.#ids.has(id);
  }

  /** Adds a page, or replaces the one with its id. */
  add(page: P): void {
    this.remove(page.id);
    this.#ids.set(page.id, page);
    const k = key(page.title);
    if (!k) return;
    const map = this.#byTree.get(page.tree)!;
    const group = map.get(k);
    if (!group) {
      map.set(k, [page]);
      return;
    }
    const at = group.findIndex((p) => byId(page, p) < 0);
    group.splice(at < 0 ? group.length : at, 0, page);
  }

  remove(id: string): void {
    const page = this.#ids.get(id);
    if (!page) return;
    this.#ids.delete(id);
    const map = this.#byTree.get(page.tree)!;
    const k = key(page.title);
    const group = map.get(k)?.filter((p) => p.id !== id);
    if (group?.length) map.set(k, group);
    else map.delete(k);
  }

  resolve(target: string): P | undefined {
    const k = key(target);
    for (const map of this.#byTree.values()) if (map.has(k)) return map.get(k)![0];
    return undefined;
  }

  taken(tree: Tree, title: string, except?: string): P | undefined {
    return this.#byTree.get(tree)!.get(key(title))?.find((p) => p.id !== except);
  }

  elsewhere(tree: Tree, title: string): P | undefined {
    const k = key(title);
    return [...this.#byTree].find(([other, map]) => other !== tree && map.has(k))?.[1].get(k)![0];
  }

  get duplicates(): P[][] {
    return [...this.#byTree.values()].flatMap((map) => [...map.values()]).filter((g) => g.length > 1);
  }
}

export function titleIndex<P extends Titled>(pages: readonly P[]): Titles<P> {
  return new Titles(pages);
}

/** The pages' other names by their link key: the one page that goes by each, or null where two do. A note's come before a template's. */
export function otherNames(pages: readonly { id: string; aliases: readonly string[] }[]): Map<string, { id: string; alias: string } | null> {
  const byKey = new Map<string, { id: string; alias: string } | null>();
  for (const blanks of [false, true]) {
    const taken = new Set(blanks ? byKey.keys() : []);
    for (const { id, aliases } of pages) {
      for (const alias of isUnread(id) === blanks ? aliases : []) {
        const at = key(alias);
        const held = byKey.get(at);
        if (held?.id !== id && !taken.has(at)) byKey.set(at, held === undefined ? { id, alias } : null);
      }
    }
  }
  return byKey;
}
