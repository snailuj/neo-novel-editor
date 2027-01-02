// The routes under `/v1/sign-in/devices`: the devices added, from a signed-in browser. Each takes a
// live session of a passkey device; an app cannot pass a fresh check, so it has none of them.
// Rule Each-Change-Has-Its-Own-Check: a change is two calls. The first opens a ceremony, which holds
// what it is for and whose it is; the second is the answer of that device's passkey, and makes it.
import type { IncomingHttpHeaders } from 'node:http';
import { isIPv4 } from 'node:net';
import { ApiError } from '../errors.ts';
import type { Reply } from '../http.ts';
import { CODE_MINUTES } from './codes.ts';
import type { Device } from './files.ts';
import type { Ceremony } from './memory.ts';
import { answered, checkFailed, notSignedIn, passed, type Asked, type Context, type Route } from './routes.ts';
import { checkOptions, partyOf } from './webauthn.ts';

/** The device that asks. */
async function asker(c: Context, headers: IncomingHttpHeaders): Promise<Device> {
  const { device, session } = await c.identify(headers);
  if (session === 'app') throw new ApiError('no_passkey', 403, 'only a browser with a passkey looks after devices; on the computer, run `npm run devices`');
  if (!device || !session) throw notSignedIn(device !== null);
  return device;
}

/** A ceremony for a change: every one but the way in. */
type Change = Exclude<Ceremony, { purpose: 'add' | 'check' }>;

/** The options of a check for one change, by this device's own passkey. */
async function toProve(c: Context, headers: IncomingHttpHeaders, device: Device, change: { purpose: 'code' }): Promise<Reply> {
  const party = partyOf(headers.host);
  if (device.rpId !== party.rpId) throw notSignedIn(false);
  const options = await checkOptions(party, device);
  return { status: 200, json: { ceremony: c.ceremonies.open({ ...change, challenge: options.challenge, deviceId: device.id }), options } };
}

/** The last call of a change: gives the device and what its ceremony held, once the answer passes. */
async function proven<P extends Change['purpose']>(c: Context, { headers, json }: Asked, purpose: P) {
  // the body first, so that one sent slowly does not outlast the session or the device
  const body = await json();
  const device = await asker(c, headers);
  const { held, response } = await answered(c, async () => body, purpose);
  const party = partyOf(headers.host);
  const change = held as Change;
  if (change.deviceId !== device.id || device.rpId !== party.rpId) throw checkFailed();
  await passed(c, party, change.challenge, response, device);
  return { device, held };
}

/** The https address a new device opens: the one asked by, or else a name the server was given. */
function addressFor(host: string | undefined, allowHosts: readonly string[]): string | null {
  const { rpId, origin } = partyOf(host);
  if (rpId !== 'localhost') return origin;
  const name = allowHosts.find((n) => n !== 'localhost' && !isIPv4(n));
  return name === undefined ? null : `https://${name}`;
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

const codeStart: Route = async (c, { headers }) => toProve(c, headers, await asker(c, headers), { purpose: 'code' });

const code: Route = async (c, asked) => {
  const { device } = await proven(c, asked, 'code');
  const made = await c.codes.make('passkey', { id: device.id, name: device.name });
  c.log('info', 'signin.code_made', { id: device.id });
  return { status: 200, json: { code: made, minutes: CODE_MINUTES, address: addressFor(asked.headers.host, c.allowHosts) } };
};

/** By `METHOD path`, beside the way in (routes.ts). */
export const DEVICE_ROUTES: Record<string, Route> = {
  'GET /v1/sign-in/devices': list,
  'POST /v1/sign-in/devices/code/options': codeStart,
  'POST /v1/sign-in/devices/code': code,
};
