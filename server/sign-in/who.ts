// Who a request is from, by what it carries: an app's token, or a phone's device cookie and
// perhaps its session. The device files are read each time, so a removal counts at once.
import type { IncomingHttpHeaders } from 'node:http';
import type { Log } from '../log.ts';
import { sameHash, sha256, type Device, type Files, type Kind } from './files.ts';
import type { Left, Sessions } from './memory.ts';

export const DEVICE_COOKIE = '__Host-neo-device';
export const SESSION_COOKIE = '__Host-neo-session';

export interface Who {
  /** The device whose token the request carries, if the server knows it. */
  device: Device | null;
  /** 'app': full access with no check. Else what is left of a phone's session, or null without one. */
  session: 'app' | Left | null;
  /** The session cookie as sent. */
  token: string;
}

function cookie(headers: IncomingHttpHeaders, name: string): string {
  const pair = (headers.cookie ?? '').split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  return pair?.slice(name.length + 1) ?? '';
}

const bearer = (headers: IncomingHttpHeaders) => /^Bearer (\S+)$/.exec(headers.authorization ?? '')?.[1] ?? '';

export function identifier(files: Files, sessions: Sessions, log: Log) {
  /** The device of this kind that `token` is of. A token of one kind is nothing when sent as the other. */
  function holder(devices: readonly Device[], token: string, kind: Kind): Device | undefined {
    if (token === '') return undefined;
    const hash = sha256(token);
    return devices.find((d) => d.kind === kind && sameHash(d.tokenHash, hash));
  }

  return async function identify(headers: IncomingHttpHeaders): Promise<Who> {
    const token = cookie(headers, SESSION_COOKIE);
    const devices = await files.devices().then((found) => found.devices, (e: unknown) => {
      // what cannot be read lets nobody in
      log('error', 'signin.unreadable', { message: (e as Error).message });
      return [];
    });
    const app = holder(devices, bearer(headers), 'app');
    if (app) return { device: app, session: 'app', token };
    const device = holder(devices, cookie(headers, DEVICE_COOKIE), 'passkey') ?? null;
    return { device, session: device && sessions.left(device.id, token), token };
  };
}

export type Identify = ReturnType<typeof identifier>;
