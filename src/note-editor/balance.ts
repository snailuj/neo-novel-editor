// A count of what is wrong with a note's tags. The filter refuses any edit
// that would raise it, so a fault in an edit cannot reach the file.

import { INLINE, type Range } from './model.ts';

const VOID = new Set("area base br col embed hr img input link meta source track wbr".split(" "));
const RAW = new Set(["script", "style", "textarea", "title", "xmp"]);
const UNIT = /<!--[\s\S]*?(?:-->|$)|<![^>]*>|<(\/?)([a-zA-Z][^\s/>]*)((?:\s+|\/(?!>)|[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)(\/?)>|<(?=[a-zA-Z/!])/g;

export function defects(source: string): number {
  const open: string[] = [];
  let count = 0;
  const unit = new RegExp(UNIT.source, "g");
  for (let m = unit.exec(source); m; m = unit.exec(source)) {
    if (m[0] === "<") count++;
    const name = m[2]?.toLowerCase();
    if (name === undefined) continue;
    if (m[1]) {
      const at = open.lastIndexOf(name);
      if (at < 0) count++;
      else {
        count += open.length - at - 1;
        open.length = at;
      }
      continue;
    }
    if (VOID.has(name) || m[4]) continue;
    if (RAW.has(name)) {
      const close = new RegExp(`</${name}\\s*>`, "ig");
      close.lastIndex = unit.lastIndex;
      if (close.exec(source)) unit.lastIndex = close.lastIndex;
      else count++;
      continue;
    }
    open.push(name);
  }
  return count + open.length;
}

/** The tags of inline elements in some source that have no partner, or cross another pair. */
export function unpaired(source: string): Range[] {
  const open: (Range & { name: string })[] = [];
  const alone: Range[] = [];
  for (const { index, 0: tag, 1: slash, 2: name = "", 4: ended } of source.matchAll(UNIT)) {
    const own = { name: name.toLowerCase(), from: index, to: index + tag.length };
    if (!INLINE.has(own.name) || VOID.has(own.name) || ended) continue;
    const at = slash ? open.findLastIndex((e) => e.name === own.name) : 0;
    if (!slash) open.push(own);
    else if (at < 0) alone.push(own);
    else alone.push(...open.splice(at).slice(1));
  }
  return [...alone, ...open].map(({ from, to }) => ({ from, to })).sort((a, b) => a.from - b.from);
}
