// Addresses that leave NEO. A note can hold a link to anything, and a note can come from
// anywhere, so only a web page or an email address is handed to the person's computer: a
// file, a script or a page written into the link itself never is. The main half checks this
// again (link-open.ts), since it is what opens. Pure.

const SCHEMES: ReadonlySet<string> = new Set(['http:', 'https:', 'mailto:']);

/** The address as it may be opened, or null when NEO does not open it. */
export function webAddress(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null; // not an address of any scheme
  }
  return SCHEMES.has(url.protocol) ? url.href : null;
}

/** A link that is not to a note: opened in the person's browser or mail program, or refused in words. */
export async function openOutside(neo: Pick<NeoApiV5, 'invoke'>, href: string, say: (text: string) => void): Promise<void> {
  if (!webAddress(href)) {
    say(`NEO opens links to your own notes and to web and email addresses only. This one goes to ${href}`);
    return;
  }
  try {
    await neo.invoke('link.open', { href });
  } catch (err) {
    console.warn('hoard: a link did not open', err);
    say(`The link could not be opened: ${err instanceof Error ? err.message : String(err)}. Try it again.`);
  }
}
