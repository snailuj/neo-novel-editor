// The routes under `/v1/sign-in/devices`: the devices added, from a signed-in browser. Each takes a
// live session of a passkey device; an app cannot pass a fresh check, so it has none of them.
import type { IncomingHttpHeaders } from 'node:http';
import { ApiError } from '../errors.ts';
import type { Device } from './files.ts';
import { notSignedIn, type Context, type Route } from './routes.ts';

/** The device that asks. */
async function asker(c: Context, headers: IncomingHttpHeaders): Promise<Device> {
  const { device, session } = await c.identify(headers);
  if (session === 'app') throw new ApiError('no_passkey', 403, 'only a browser with a passkey looks after devices; on the computer, run `npm run devices`');
  if (!device || !session) throw notSignedIn(device !== null);
  return device;
}

/** What the screen is told of a device: never a hash, a key or a passkey's id. */
const shown = ({ id, name, kind, addedAt, addedBy }: Device, me: string) =>
  ({ id, name, kind, addedAt, ...(addedBy ? { addedFrom: addedBy.name } : {}), this: id === me });

const list: Route = async (c, { headers }) => {
  const me = await asker(c, headers);
  const { devices, unreadable } = await c.files.devices();
  devices.sort((a, b) => a.addedAt.localeCompare(b.addedAt));
  return { status: 200, json: { devices: devices.map((d) => shown(d, me.id)), unreadable: unreadable.length } };
};

/** By `METHOD path`, beside the way in (routes.ts). */
export const DEVICE_ROUTES: Record<string, Route> = {
  'GET /v1/sign-in/devices': list,
};
