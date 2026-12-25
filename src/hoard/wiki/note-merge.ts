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

/**
 * Whether `file` has the change from `base` to `sent`, whatever else changed in it since: each
 * line the change added is there, and each it took out is not. False when that cannot be told,
 * as when the same line was changed again.
 */
export function holds(base: string, sent: string, file: string): boolean {
  if (file === sent) return true;
  const was = countLines(base);
  const put = countLines(sent);
  const now = countLines(file);
  const count = (lines: Map<string, number>, line: string) => lines.get(line) ?? 0;
  const changed = [...new Set([...was.keys(), ...put.keys()])].filter((line) => count(was, line) !== count(put, line));
  return changed.length > 0 && changed.every((line) => (count(put, line) > count(was, line) ? count(now, line) >= count(put, line) : count(now, line) <= count(put, line)));
}

/** How often each line stands in a note, blank ones aside. A paragraph is a line though nothing breaks after it. */
function countLines(html: string): Map<string, number> {
  const lines = new Map<string, number>();
  for (const line of html.split(/\n|(?<=<\/(?:p|li|h[1-6])>)/)) if (line.trim()) lines.set(line, (lines.get(line) ?? 0) + 1);
  return lines;
}
