// How many times in any hour, so that what needs no check cannot fill the disk or the log.
import { TurnedAway } from './refused.ts';

const HOUR = 60 * 60_000;
export const MOST_AN_HOUR = 200;

export function openRate(now: () => number) {
  /** The times of the places taken under each key, oldest first. */
  const taken = new Map<string, number[]>();
  return {
    /**
     * Takes a place, ahead of the work, so that requests sent all at once are counted too; throws the
     * 429 when the hour's are gone. The result gives the place back, for work that came to nothing.
     */
    take(key: string): () => void {
      const at = now();
      const times = taken.get(key) ?? [];
      taken.set(key, times);
      while (times.length > 0 && at - times[0]! >= HOUR) times.shift();
      if (times.length >= MOST_AN_HOUR) {
        const seconds = Math.ceil((times[0]! + HOUR - at) / 1000);
        throw new TurnedAway('too_many', 429, 'too many without a sign-in; sign in, or try again later', { 'Retry-After': String(seconds) });
      }
      times.push(at);
      return () => {
        const place = times.lastIndexOf(at);
        if (place >= 0) times.splice(place, 1);
      };
    },
  };
}
