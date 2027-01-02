// The one-time codes that add a device: one live at a time, for one kind, ten minutes, and gone
// after five wrong tries. The computer makes them; the server looks and spends.
import { randomInt } from 'node:crypto';
import { sameHash, sha256, type Code, type Files, type Kind } from './files.ts';

/** No I, L, O, 0 or 1. */
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const LENGTH = 10;
export const CODE_MINUTES = 10;
const MAX_TRIES = 5;

export interface Codes {
  /** A new code as it is shown, `XXXXX-XXXXX`; it ends the one before. */
  make(kind: Kind): Promise<string>;
  /** The hash to spend when `given` is the live code of this kind, else null and one try fewer. */
  match(given: string, kind: Kind): Promise<string | null>;
  /** Whether this call used the code up: true once, and only while it is still the live one. */
  spend(hash: string): Promise<boolean>;
}

/** As a person may type it: any case, with or without the dash or spaces. */
const typed = (given: string) => given.replace(/[\s-]/g, '').toUpperCase();

class Replaced extends Error {}

export function openCodes(files: Files, now: () => number = Date.now): Codes {
  /** Tries are counted one at a time, or two sent together would count as one. */
  let tail: Promise<unknown> = Promise.resolve();
  const oneAtATime = <T>(job: () => Promise<T>): Promise<T> => {
    const result = tail.then(job);
    tail = result.catch(() => {});
    return result;
  };

  /** The live code; one that cannot be read or is over is none. */
  async function live(): Promise<Code | null> {
    const code = await files.code().catch(() => null);
    if (code === null) return null;
    if (now() < code.expiresAt) return code;
    await files.dropCode();
    return null;
  }

  async function countTry(code: Code): Promise<void> {
    if (code.tries + 1 >= MAX_TRIES) {
      await files.dropCode();
      return;
    }
    // the computer may make a new code meanwhile, which this count must not write over
    await files.writeCode({ ...code, tries: code.tries + 1 }, async () => {
      if ((await files.code())?.hash !== code.hash) throw new Replaced();
    }).catch((e: unknown) => { if (!(e instanceof Replaced)) throw e; });
  }

  return {
    async make(kind) {
      const letters = Array.from({ length: LENGTH }, () => LETTERS[randomInt(LETTERS.length)]).join('');
      await files.writeCode({ hash: sha256(letters), kind, expiresAt: now() + CODE_MINUTES * 60_000, tries: 0 });
      return `${letters.slice(0, LENGTH / 2)}-${letters.slice(LENGTH / 2)}`;
    },
    match: (given, kind) => oneAtATime(async () => {
      const code = await live();
      if (code === null) return null;
      if (code.kind === kind && sameHash(code.hash, sha256(typed(given)))) return code.hash;
      await countTry(code);
      return null;
    }),
    spend: (hash) => oneAtATime(async () => {
      const code = await live();
      return code !== null && sameHash(code.hash, hash) && files.dropCode();
    }),
  };
}
