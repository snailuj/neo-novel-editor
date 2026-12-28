// JSON-lines logging: one object per line, `{ t, level, msg, ...data }`. The writer is
// injectable so a test reads the lines instead of stdout. A page in inbox/ is named by a short
// hash of its path: a quick note, and a text kept from the waiting tray, is called by its own
// first words. This is done to every line here, so that no caller has to remember it.
import { createHash } from 'node:crypto';

export type Level = 'error' | 'warn' | 'info' | 'debug';
export type Log = (level: Level, msg: string, data?: Record<string, unknown>) => void;

/** Up to the last page ending ahead of another such path, or else to the end of the line. */
const IN_INBOX = /inbox(?:[\\/]|%2F)((?:(?!inbox(?:[\\/]|%2F)).)*\.(?:html?|md)\b|(?:(?!inbox(?:[\\/]|%2F)).)+)/gi;

function fromUrl(name: string): string {
  try { return decodeURIComponent(name); } catch { return name; }
}

const hidden = (text: string) => text.replace(IN_INBOX, (_, name: string) => {
  const path = `inbox/${fromUrl(name).replaceAll('\\', '/').normalize('NFC')}`;
  return `inbox/#${createHash('sha256').update(path).digest('hex').slice(0, 12)}`;
});

function hiding(_: string, value: unknown): unknown {
  if (typeof value === 'string') return hidden(value);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, held]) => [hidden(key), held]));
}

export function createLogger(write: (line: string) => void = (line) => { process.stdout.write(line); }): Log {
  return (level, msg, data) => {
    write(`${JSON.stringify({ t: new Date().toISOString(), level, msg, ...data }, hiding)}\n`);
  };
}
