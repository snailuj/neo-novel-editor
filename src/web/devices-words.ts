import type { Device, Now, Problem } from './devices-state.ts';
import type { Where } from './kept-here.ts';
import type { Say } from './status.ts';

// What is read in each view of the Devices screen (devices-state.ts).

export interface Words {
  heading: string;
  lines: string[];
  /** Under the lines, more quietly. */
  foot: string;
  wrong: string;
  /** What was just done. */
  done: string;
  /** The gold button, and the one that leaves the view. '' for none. */
  main: string;
  leave: string;
}

/** `locale`: of the app's words. English here has its day first, as the sketch of this screen does. */
function dayOf(iso: string, locale: string, now: Date): string {
  const at = new Date(iso);
  return at.toLocaleDateString(locale === 'en' ? 'en-GB' : locale, { day: 'numeric', month: 'long', year: at.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}

export function aboutDevice(t: Say, device: Device, locale: string, now = new Date()): string {
  const day = dayOf(device.addedAt, locale, now);
  const added = device.addedFrom ? t('Added {day} from {name}', { day, name: device.addedFrom }) : t('Added {day}', { day });
  return device.this ? `${t('This device')}. ${added}` : added;
}

export const newsLine = (t: Say, { name, addedFrom }: Device): string => (addedFrom
  ? t('A device was added: {name}, from {from}.', { name, from: addedFrom }) : t('A device was added: {name}.', { name }));

function wrongWords(t: Say, { at, problem }: Now): string {
  const words: Partial<Record<Problem, () => string>> = {
    stopped: () => (at === 'sure' ? t('Nothing was removed. Press the button to try again.') : t('No code was made. Press the button to try again.')),
    refused: () => t('That did not pass the check, so nothing has changed. Press the button to try again.'),
    'no-answer': () => `${t('Neohoard cannot reach your server.')} ${t('Check that the computer with your library is on and that this phone is on the same private network, then try again.')}`,
    locked: () => t('Neohoard locked before that was done, so nothing has changed. Press the button to try again.'),
    'put-away': () => t('Neohoard locked, so the code was put away. Add a device again for a new one.'),
    'no-lock': () => t('This device has no screen lock to check. Set one up in its settings, then try again.'),
  };
  return problem ? (words[problem]?.() ?? t('Something went wrong on the server. Wait a moment, then try again.')) : '';
}

function doneWords(t: Say, { done }: Now): string {
  if (!done) return '';
  const { name } = done;
  if (done.what === 'added') return t('{name} was added.', { name });
  return done.what === 'removed' ? t('{name} is removed and signed out.', { name }) : t('{name} was removed already.', { name });
}

/** Whether nothing but the computer could let a device in without this one. */
const isLast = ({ devices }: Now) => devices.filter(({ kind }) => kind === 'passkey').length === 1;

function askWords(t: Say, now: Now): Pick<Words, 'heading' | 'lines' | 'main'> {
  const { devices } = now;
  const target = now.target!;
  const { name } = target;
  if (target.this) {
    return {
      heading: t('Remove this device?'), main: t('Remove this device'),
      lines: [
        t('Neohoard will lock here at once. To open it here again, you will need a new code.'),
        ...(isLast(now) ? [t('This is your last device with a passkey. Without it, only the computer with your library can let any device back in.')] : []),
        t('Everything you wrote here is saved on your computer first.'),
      ],
    };
  }
  const from = devices.filter((device) => device.addedFromId === target.id).map((device) => device.name);
  return {
    heading: t('Remove {name}?', { name }), main: t('Remove {name}', { name }),
    lines: [
      t('It will be signed out at once. To open Neohoard there again, you will need a new code.'),
      ...(from.length ? [t('Added from it: {names}. If you do not know a device here, remove that as well.', { names: from.join(', ') })] : []),
    ],
  };
}

const busyWords = (t: Say, { busy }: Now) => (busy === 'sending' ? t('Sending what you wrote…') : busy ? t('Waiting for your check…') : '');

export function viewWords(t: Say, now: Now): Words {
  const plain: Words = { heading: t('Devices'), lines: [], foot: '', wrong: wrongWords(t, now), done: doneWords(t, now), main: '', leave: t('Close') };
  const main = (words: string) => busyWords(t, now) || words;
  switch (now.at) {
    case 'loading': return { ...plain, lines: [t('Looking for your devices…')] };
    case 'unread': return { ...plain, lines: [t('Your devices could not be listed.')], main: t('Try again') };
    case 'list': return {
      ...plain, main: main(t('Add a device')),
      foot: now.unreadable ? t('Devices that cannot be read: {n}. Look at them on the computer with your library.', { n: String(now.unreadable) }) : '',
    };
    case 'code': return { ...plain, heading: t('Add a device'), foot: t('It adds one device and works for {n} minutes.', { n: String(now.code!.minutes) }), leave: t('Done') };
    case 'spent': return { ...plain, heading: t('Add a device'), lines: [t('That code is over, and no device was added with it.')], main: main(t('Make a new code')), leave: t('Back to your devices') };
    case 'sure': {
      const words = askWords(t, now);
      return { ...plain, ...words, main: main(words.main), leave: t('Keep it') };
    }
    case 'waits': return {
      ...plain, heading: t('This device was not removed'), lines: [t('Some of what you wrote here has not reached your computer yet:')],
      main: main(t('Try again')), leave: t('Keep it'),
      foot: t('If you do not need those words, remove this device from another one.'),
    };
    case 'closed': return plain;
  }
}

/** Where words wait, and what to do there. `page`: where that is, if not on this one. */
export function waitWords(t: Say, where: Where): { text: string; page?: { address: string; name: string } } {
  switch (where) {
    case 'books': return { text: t('Words in your books. They are sent by themselves while Neohoard is open and connected.') };
    case 'notes': return { text: t('Words in your notes. Go to Notes, which names each note that is not saved.') };
    case 'quick': return { text: t('Words in Quick note. Save them there, or clear them.'), page: { address: '/capture', name: t('Open Quick note') } };
    case 'tray': return { text: t('Texts you changed in Waiting texts. Keep them there, or undo your changes.'), page: { address: '/waiting', name: t('Open Waiting texts') } };
    case 'unreadable': return { text: t('Words from another version of Neohoard, which this version cannot read.') };
  }
}
