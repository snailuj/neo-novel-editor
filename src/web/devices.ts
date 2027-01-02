import { createDialog } from './devices-dialog.ts';
import { startEntries } from './devices-entry.ts';
import { createSeen, SEEN_KEY } from './devices-seen.ts';
import { createDevices, type Device } from './devices-state.ts';
import { newsLine } from './devices-words.ts';
import { clearKept, type Where } from './kept-here.ts';
import type { SignIn } from './sign-in.ts';
import { createAsk } from './sign-in-ask.ts';
import { createPasskeys } from './sign-in-passkeys.ts';
import type { Say } from './status.ts';

// The Devices screen on the app's page (devices-state.ts), for a browser added with a passkey: a computer's own key has
// no check to pass, so it has none of this.

/** A line that stays at the top until it is dealt with. */
export interface News { text: string; actions: { words: string; act(): void }[] }

export interface DevicesPage {
  t: Say;
  locale(): string;
  signIn: SignIn;
  storage: Storage | null;
  /** In place of the lines told before. */
  tell(news: News[]): void;
  /** Stores what is typed, sends all that waits, and says where words still do. */
  send(): Promise<Where[]>;
  /** Stores what is typed, and says where words wait now. */
  waits(): Where[];
}

/** Takes out what this browser keeps, and the page with it: what it shows and holds is the library's too. */
function clear(storage: Storage | null): void {
  try {
    const left = storage ? clearKept(storage) : [];
    if (left.length) console.warn('devices: words that are not at the library stay in this browser', left);
    clearKept(sessionStorage);
  } catch (err) { console.error('devices: what this browser keeps was not cleared', err); }
  location.reload();
}

export function startDevices({ t, locale, signIn, storage, tell, send, waits }: DevicesPage): void {
  const ask = createAsk(signIn.fetch);
  const askAnyway = createAsk((input, init) => fetch(input, init));
  const passkeys = createPasskeys();
  const seen = createSeen(storage);
  let listed: Device[] = [];
  let isReady = false;

  const ui = createDevices({
    ask: (route, body) => ask(`/devices${route}`, body),
    press: passkeys.check, send, waits,
    isOff: async () => (await askAnyway(''))?.body.added === false,
    gone() {
      signIn.gone();
      clear(storage);
    },
    saw(devices) {
      seen.saw(devices);
      tellNews();
    },
    changed: (now, was) => { dialog.draw(now, was); },
  });
  const dialog = createDialog({ t, locale, ui: () => ui });
  const open = () => { ui.open(); };

  function tellNews(): void {
    tell(seen.news(listed).map((device) => ({
      text: newsLine(t, device),
      actions: [{ words: t('See devices'), act: open }, { words: t('Dismiss'), act: () => { seen.saw([device]); tellNews(); } }],
    })));
  }

  async function opened(): Promise<void> {
    if (signIn.kind !== 'passkey') return;
    if (!isReady) startEntries({ t, open, lock: signIn.lock });
    isReady = true;
    dialog.uncovered();
    ui.uncovered();
    const answer = await ask('/devices');
    if (answer?.status !== 200) return;
    listed = answer.body.devices as Device[];
    tellNews();
  }
  signIn.onLeave(ui.covered);
  signIn.onOpen(opened);
  if (signIn.now.at === 'open') opened();
  // dismissed in another tab
  window.addEventListener('storage', ({ key }) => { if (key === SEEN_KEY) tellNews(); });
}
