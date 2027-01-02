// Which devices this browser's person has been told of, so that one added elsewhere is news once: a device nobody here
// knows is how somebody else's would show.
import type { Device } from './devices-state.ts';

export const SEEN_KEY = 'neo-devices-seen';

export function createSeen(storage: Pick<Storage, 'getItem' | 'setItem'> | null) {
  function read(): string[] | null {
    try {
      const kept: unknown = JSON.parse(storage?.getItem(SEEN_KEY) ?? 'null');
      return Array.isArray(kept) ? kept.map(String) : null;
    } catch (err) {
      console.warn('devices: those seen could not be read', err);
      return null;
    }
  }
  function saw(devices: readonly Device[]): void {
    const was = read() ?? [];
    const now = [...new Set([...was, ...devices.map(({ id }) => id)])];
    if (now.length === was.length) return;
    try { storage?.setItem(SEEN_KEY, JSON.stringify(now)); } catch (err) { console.warn('devices: this browser does not keep which were seen', err); }
  }
  return {
    saw,
    /** Those to tell of. The first list this browser has, and this device itself, are only kept. */
    news(devices: readonly Device[]): Device[] {
      const was = read();
      saw(was ? devices.filter((device) => device.this) : devices);
      return was ? devices.filter((device) => !device.this && !was.includes(device.id)) : [];
    },
  };
}
