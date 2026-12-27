// What is typed as a link's name, read without asking which notes there are.

/** A note's name without the bracketed world or kind that ends it: "Lantern Guild (Tidewake)" is "Lantern Guild". */
export const plainName = (title: string): string => title.replace(/\s+\([^()]*\)\s*$/, "") || title;

export interface Address {
  href: string;
  /** Host and path, which is what a writer reads an address by. */
  shown: string;
}

/** A web or mail address typed as a name, or null. */
export function addressOf(text: string): Address | null {
  const typed = text.trim();
  if (/^mailto:[^\s@]+@[^\s@]+$/i.test(typed)) return { href: typed, shown: typed.slice("mailto:".length) };
  if (!/^(?:https?:\/\/[^\s/]|www\.[^\s.]+\.)\S*$/i.test(typed)) return null;
  const href = /^www\./i.test(typed) ? `https://${typed}` : typed;
  return { href, shown: href.replace(/^https?:\/\/(?:www\.)?/i, "").replace(/[?#].*$/, "").replace(/\/$/, "") };
}
