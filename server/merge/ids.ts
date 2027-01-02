import { mergeLists } from '../../src/hoard/sequence.ts';

/**
 * Lists of unique ids. An id either side added is in, one either side removed is out, so nothing
 * either side added is ever dropped by a merge. Where both sides moved ids and the moves
 * are not clearly apart, the server's order stands, and `orderDropped` says so when the
 * offline order was another. An added id follows the id it followed
 * on its own side, the server's before the offline side's at one place.
 */
export function mergeIds(base: string[], server: string[], offline: string[]): { ids: string[]; orderDropped: boolean } {
  const [b, s, o] = [base, server, offline].map((ids) => new Set(ids));
  const stays = (id: string) => b.has(id) && s.has(id) && o.has(id);
  const kept = server.filter(stays);
  const theirs = offline.filter(stays);
  const both = mergeLists(base.filter(stays), kept, theirs, (id) => id);
  const out = both ?? [...kept];
  const orderDropped = both === null && theirs.some((id, i) => id !== kept[i]);
  const placed = new Set(out);
  const place = (ids: string[], skip: ReadonlySet<string>) => {
    let at = 0;
    for (const id of ids) {
      if (placed.has(id)) { at = out.indexOf(id) + 1; continue; }
      if (b.has(id)) continue; // removed by the other side
      while (at < out.length && skip.has(out[at])) at += 1;
      out.splice(at, 0, id);
      placed.add(id);
      at += 1;
    }
  };
  place(server, new Set());
  place(offline, new Set(server.filter((id) => !b.has(id))));
  return { ids: out, orderDropped };
}
