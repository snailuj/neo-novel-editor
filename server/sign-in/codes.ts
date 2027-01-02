// The one-time codes that add a device: one live at a time, for one kind, ten minutes. The computer
// makes them; the server looks and spends. A wrong try changes nothing, or any machine that reaches
// the server could end a code under the person typing it; 50 random bits are not guessed in the time.
// A browser that has passed a check makes them too; such a code lasts only while its maker is added.
import { randomInt } from 'node:crypto';
import { sameHash, sha256, type Code, type Files, type Kind, type Maker } from './files.ts';

/** No I, L, O, 0 or 1. */
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const LENGTH = 10;
export const CODE_MINUTES = 10;

export interface Codes {
  /** A new code as it is shown, `XXXXX-XXXXX`; it ends the one before. `by`: the device whose browser asked. */
  make(kind: Kind, by?: Maker): Promise<string>;
  /** The hash to spend when `given` is the live code of this kind, else null. */
  match(given: string, kind: Kind): Promise<string | null>;
  /** Whether this call used the code up: true once, and only while it is still the live one. */
  spend(hash: string): Promise<boolean>;
  /** Who made the live code of this hash; none for the computer's. */
  maker(hash: string): Promise<Maker | undefined>;
}

/** As a person may type it: any case, with or without the dash or spaces. */
const typed = (given: string) => given.replace(/[\s-]/g, '').toUpperCase();

export function openCodes(files: Files, now: () => number = Date.now): Codes {
  /** Whether the device is still added; one that cannot be read is not. */
  const added = (id: string) => files.devices().then(({ devices }) => devices.some((d) => d.id === id), () => false);

  /** The live code; one that cannot be read, is over, or whose maker is gone is none. */
  async function live(): Promise<Code | null> {
    const code = await files.code().catch(() => null);
    if (code === null || now() >= code.expiresAt) return null;
    return code.by === undefined || await added(code.by.id) ? code : null;
  }

  /** The hashes used up. Only the server spends, so its own word is enough; the disk's is not, for Windows can tell two deletes at once that both took the file away. */
  const spent = new Set<string>();

  return {
    async make(kind, by) {
      const letters = Array.from({ length: LENGTH }, () => LETTERS[randomInt(LETTERS.length)]).join('');
      await files.writeCode({ hash: sha256(letters), kind, expiresAt: now() + CODE_MINUTES * 60_000, ...(by ? { by } : {}) });
      return `${letters.slice(0, LENGTH / 2)}-${letters.slice(LENGTH / 2)}`;
    },
    async match(given, kind) {
      const code = await live();
      return code !== null && code.kind === kind && sameHash(code.hash, sha256(typed(given))) ? code.hash : null;
    },
    async spend(hash) {
      const code = await live();
      if (code === null || !sameHash(code.hash, hash) || spent.has(hash)) return false;
      spent.add(hash); // with no wait since the look above, so of two at once the second finds it
      try {
        return await files.dropCode();
      } catch (e) {
        spent.delete(hash); // nobody was added
        throw e;
      }
    },
    async maker(hash) {
      const code = await live();
      return code !== null && sameHash(code.hash, hash) ? code.by : undefined;
    },
  };
}
