// Two changes to one note, brought together: what the writer typed, and what another device
// or the librarian wrote to the file meanwhile. Each is taken as the one stretch of the
// file it changed; when the stretches do not meet, both are kept. Pure.

interface Span { from: number; to: number; insert: string }

/** The one stretch where two texts differ, or null when they do not. */
export function difference(was: string, now: string): Span | null {
  if (was === now) return null;
  const most = Math.min(was.length, now.length);
  let from = 0;
  while (from < most && was[from] === now[from]) from++;
  let tail = 0;
  while (tail < most - from && was[was.length - 1 - tail] === now[now.length - 1 - tail]) tail++;
  return { from, to: was.length - tail, insert: now.slice(from, now.length - tail) };
}

/** Both changes made to `base`, or null when they touch the same place. */
export function merge(base: string, mine: string, theirs: string): string | null {
  const a = difference(base, mine);
  const b = difference(base, theirs);
  if (!a || mine === theirs) return theirs;
  if (!b) return mine;
  const [first, second] = a.from <= b.from ? [a, b] : [b, a];
  // two that touch are the same place: there is no telling which words come first
  if (first.to >= second.from) return null;
  return base.slice(0, first.from) + first.insert + base.slice(first.to, second.from) + second.insert + base.slice(second.to);
}
