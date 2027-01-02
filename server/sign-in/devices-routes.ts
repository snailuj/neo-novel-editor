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
import { answered, checkFailed, COOKIE, notSignedIn, passed, type Asked, type Context, type Route } from './routes.ts';
import { checkOptions, partyOf } from './webauthn.ts';
import { DEVICE_COOKIE, SESSION_COOKIE } from './who.ts';

const noDevice = () => new ApiError('no_device', 404, 'no such device is added');
/** Both cookies, taken back. */
const SIGNED_OUT = { 'Set-Cookie': [DEVICE_COOKIE, SESSION_COOKIE].map((name) => `${name}=; Max-Age=0; ${COOKIE}`) };

/** The device that asks. */
async function asker(c: Context, headers: IncomingHttpHeaders): Promise<Device> {
  const { device, session } = await c.identify(headers);
  if (session === 'app') throw new ApiError('no_passkey', 403, 'only a browser with a passkey looks after devices; on the computer, run `npm run devices`');
  if (!device || !session) throw notSignedIn(device !== null);
  return device;
}

/** A ceremony for a change: every one but the way in. */
type Change = Exclude<Ceremony, { purpose: 'add' | 'check' }>;
/** What a change is for, before it has a challenge and a device. */
type For = { purpose: 'code' } | { purpose: 'remove'; target: string };

/** The options of a check for one change, by this device's own passkey. */
async function toProve(c: Context, headers: IncomingHttpHeaders, device: Device, change: For): Promise<Reply> {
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

/** Whether a device of this id is added; an unreadable file is not one to remove from here. */
const isAdded = async (c: Context, id: unknown): Promise<boolean> => (await c.files.devices()).devices.some((d) => d.id === id);

/** The https address a new device opens: the one asked by, or else a name the server was given. */
function addressFor(host: string | undefined, allowHosts: readonly string[]): string | null {
  const { rpId, origin } = partyOf(host);
  if (rpId !== 'localhost') return origin;
  const name = allowHosts.find((n) => n !== 'localhost' && !isIPv4(n));
  return name === undefined ? null : `https://${name}`;
}

/** What the screen is told of a device: never a hash, a key or a passkey's id. */
const shown = ({ id, name, kind, addedAt, addedBy }: Device, me: string) =>
  ({ id, name, kind, addedAt, ...(addedBy ? { addedFrom: addedBy.name, addedFromId: addedBy.id } : {}), this: id === me });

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

const removeStart: Route = async (c, { headers, json }) => {
  const body = await json(); // first, as in `proven`
  const device = await asker(c, headers);
  const { id } = (body ?? {}) as { id?: unknown };
  if (!await isAdded(c, id)) throw noDevice();
  return toProve(c, headers, device, { purpose: 'remove', target: id as string });
};

const remove: Route = async (c, asked) => {
  // which one goes was fixed at the options
  const { device, held: { target } } = await proven(c, asked, 'remove');
  if (!await isAdded(c, target)) throw noDevice();
  await c.files.removeDevice(target);
  c.sessions.end(target);
  c.log('info', 'signin.removed', { id: target, by: device.id });
  return { status: 200, json: { removed: target }, ...(target === device.id ? { headers: SIGNED_OUT } : {}) };
};

/** By `METHOD path`, beside the way in (routes.ts). */
export const DEVICE_ROUTES: Record<string, Route> = {
  'GET /v1/sign-in/devices': list,
  'POST /v1/sign-in/devices/code/options': codeStart,
  'POST /v1/sign-in/devices/code': code,
  'POST /v1/sign-in/devices/remove/options': removeStart,
  'POST /v1/sign-in/devices/remove': remove,
};
