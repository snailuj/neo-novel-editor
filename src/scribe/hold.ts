// Claude out of reach is no photo's fault and stops them all alike, so they share one
// wait: after each try in vain the next is twice as long in coming. Held only in memory,
// so a restart tries at once.
import type { Log } from '../../server/log.ts';
import type { Unavailable } from './claude.ts';

const FIRST = 5 * 60_000;
const MOST = 6 * 60 * 60_000;

export class Hold {
  readonly #log: Log;
  readonly #now: () => number;
  /** 0 while claude can be reached. */
  #delay = 0;
  #until = 0;
  #since = 0;
  /** Why claude could not be reached at the last try, as the person is told it. */
  plain = '';
  /** The photo last tried in vain. Another is tried first, in case the fault is its own. */
  blamed: string | null = null;

  constructor(log: Log, now: () => number) {
    this.#log = log;
    this.#now = now;
  }

  /** Whether it is too soon to try again. */
  get held(): boolean { return this.#now() < this.#until; }

  failed(fault: Unavailable, sha256: string): void {
    const first = this.#delay === 0;
    if (first) this.#since = this.#now();
    this.#delay = first ? FIRST : Math.min(this.#delay * 2, MOST);
    const why = { reason: fault.plain, detail: fault.message, nextTryMs: this.#delay };
    if (first) this.#log('warn', 'claude.waiting', { ...why, then: 'photos wait and are tried again later; recordings go on' });
    // or a long wait looks like a program that has stopped
    else this.#log('info', 'claude.still-waiting', { ...why, waitedMs: this.#now() - this.#since });
    this.#until = this.#now() + this.#delay;
    this.plain = fault.plain;
    this.blamed = sha256;
  }

  answered(): void {
    if (this.#delay === 0) return;
    this.#log('info', 'claude.back', { then: 'claude answers again and the waiting is over', waitedMs: this.#now() - this.#since });
    this.#delay = 0;
    this.#until = 0;
  }
}
