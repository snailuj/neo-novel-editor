import type { Now, Problem } from './sign-in-gate.ts';
import type { Say } from './status.ts';

// What is read where the library would be, in each state of sign-in-gate.ts.

/** `page`: the cover over a whole page. `notes`: the panel in Quick note, whose box stays in use. */
export type Kind = 'page' | 'notes';
export interface Words { heading: string; lines: string[]; wrong: string; /** '' for none. */ button: string; /** Under the button. */ foot?: string }

const UNREACHED = (t: Say) => `${t('Neohoard cannot reach your server.')} ${t('Check that the computer with your library is on and that this phone is on the same private network, then try again.')}`;

/** What went wrong, and what to do now. */
function wrongWords(t: Say, { at, problem }: Now): string {
  const adding = at === 'not-added';
  const words: Partial<Record<Problem, () => string>> = {
    stopped: () => (adding ? t('Not added. Your code still works, so you can try again.') : t('Still locked. Press Unlock to try again.')),
    refused: () => (adding ? t('This device was not added. Press the button to try again.') : t('That did not unlock it. Press Unlock to try again.')),
    'bad-code': () => t('That code did not work. Check it, or make a new one.'),
    'no-answer': () => UNREACHED(t),
    fault: () => t('Something went wrong on the server. Wait a moment, then try again.'),
    back: () => t('You are connected again. Unlock to see your latest notes and send your changes.'),
    'no-lock': () => t('This device has no screen lock to check. Set one up in its settings, then try again.'),
    known: () => t('This device was added before. Remove it on another device or on the computer, then try again.'),
  };
  return (problem && words[problem]?.()) ?? '';
}

function lockedWords(t: Say, now: Now, kind: Kind): Words {
  const own = now.at === 'checking' ? t('Waiting for your check…') : t('Unlock');
  const unlock = t('Use your fingerprint, face or screen lock.');
  if (kind === 'page') return { heading: t('Neohoard is locked'), lines: [unlock, t('What you typed is still here.')], wrong: wrongWords(t, now), button: own };
  return {
    heading: t('Your notes are locked'),
    lines: [now.alone ? t('You are offline, but this phone can still unlock the notes it keeps.') : unlock, t('You can write and save a new note without unlocking.')],
    wrong: wrongWords(t, now), button: own,
  };
}

const addWords = (t: Say, now: Now, kind: Kind): Words => ({
  heading: t('Add this device'),
  lines: [
    ...(kind === 'notes' ? [t('Until you do, the notes you save wait on this phone.')] : []),
    t('You need a code, which works for 10 minutes. On a device that already opens Neohoard, press Devices, then Add a device.'),
    t('With no such device, open a terminal in the Neohoard folder on the computer with your library, and run this command.'),
  ],
  wrong: wrongWords(t, now),
  button: now.at === 'adding' ? t('Adding this device…') : t('Add this device'),
  foot: t('This device then keeps a passkey, so from now on your fingerprint, face or screen lock opens Neohoard here.'),
});

const noneWords = (t: Say, { problem }: Now): Words => (problem === 'browser'
  ? { heading: t('This browser cannot unlock Neohoard'), lines: [t('Update it, or open Neohoard in an up-to-date Chrome, Safari, Edge or Firefox.')], wrong: '', button: '' }
  : { heading: t('This address cannot be unlocked'), lines: [t('Open Neohoard at its address that starts with https://. A plain number or an http:// address cannot check that it is you.')], wrong: '', button: '' });

export function cardWords(t: Say, now: Now, kind: Kind): Words {
  if (now.at === 'looking') return { heading: kind === 'page' ? t('Opening your library…') : t('Looking for your notes…'), lines: [], wrong: '', button: '' };
  if (now.at === 'no-passkeys') return noneWords(t, now);
  return now.at === 'not-added' || now.at === 'adding' ? addWords(t, now, kind) : lockedWords(t, now, kind);
}
