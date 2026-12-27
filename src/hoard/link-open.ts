// The main half of opening a link that leaves NEO. The window asks by channel, so what it
// asks for is checked here and not taken on trust.
import { validateHoardLinkOpenV1 } from '../generated/validators.cjs';
import { checked } from './checked.ts';
import { webAddress } from './web-link.ts';

export async function openWebLink(payload: unknown, open: (url: string) => Promise<void>): Promise<{ opened: true }> {
  const url = webAddress(checked('link.open', validateHoardLinkOpenV1, payload).href);
  if (!url) throw new TypeError('link.open: only web and email addresses are opened');
  await open(url);
  return { opened: true };
}
