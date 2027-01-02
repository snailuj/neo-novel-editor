// The routes under `/v1/sign-in`: the way in. They ask for no session, and each has its own rule.
import type { IncomingHttpHeaders } from 'node:http';
import { ApiError } from '../errors.ts';
import type { Reply } from '../http.ts';
import type { Log } from '../log.ts';
import type { Codes } from './codes.ts';
import { newDevice, type Device, type Files, type Kind } from './files.ts';
import type { Ceremonies, Ceremony, Sessions } from './memory.ts';
import { checkOptions, partyOf, registrationOptions, verifyAdd, verifyCheck, type Party } from './webauthn.ts';
import { DEVICE_COOKIE, SESSION_COOKIE, type Identify, type Who } from './who.ts';

export interface Asked {
  method: string;
  pathname: string;
  headers: IncomingHttpHeaders;
  /** Reads the body. */
  json: () => Promise<unknown>;
}

export interface Context {
  files: Files; codes: Codes; sessions: Sessions; ceremonies: Ceremonies; identify: Identify; log: Log; idleLimitMs: number; now: () => number;
  /** The names the server was given with --allow-host. */
  allowHosts: readonly string[];
}

export type Route = (c: Context, asked: Asked) => Promise<Reply>;

export const COOKIE = 'Path=/; Secure; HttpOnly; SameSite=Strict';
const DEVICE_SECONDS = 400 * 24 * 60 * 60;
const NAME_LENGTH = 60;

const badCode = () => new ApiError('bad_code', 403, 'that code adds nothing: make a new one with `npm run devices -- add`');
export const checkFailed = () => new ApiError('check_failed', 403, 'the passkey check failed; try again');
export const notSignedIn = (added: boolean) => new ApiError(added ? 'sign_in' : 'not_added', 401, added ? 'sign in first' : 'this device is not added: on the computer, run `npm run devices -- add`');

function statusOf({ device, session }: Who, idleLimitMs: number): object {
  const left = session === 'app' ? {} : session;
  return {
    added: device !== null, signedIn: session !== null, kind: device?.kind ?? null,
    ...(device ? { name: device.name } : {}), ...left, idleLimitMs,
  };
}

/** Both cookies, and the status they give: what an add and a check answer with. */
function signedIn({ sessions, idleLimitMs }: Context, device: Device, deviceToken: string): Reply {
  const token = sessions.start(device.id);
  const session = sessions.left(device.id, token);
  return {
    status: 200, json: statusOf({ device, session, token }, idleLimitMs),
    headers: { 'Set-Cookie': [`${DEVICE_COOKIE}=${deviceToken}; Max-Age=${DEVICE_SECONDS}; ${COOKIE}`, `${SESSION_COOKIE}=${token}; ${COOKIE}`] },
  };
}

/** The `{ code, name }` a device is added with. The name is printed in a terminal, so it is a plain line. */
async function wanted(json: Asked['json']): Promise<{ code: string; name: string }> {
  const { code, name } = ((await json()) ?? {}) as { code?: unknown; name?: unknown };
  const plain = typeof name === 'string' ? name.trim() : '';
  if (typeof code !== 'string' || plain === '' || plain.length > NAME_LENGTH || /\p{Cc}/u.test(plain)) {
    throw new ApiError('bad_json', 400, `the body must be { "code": string, "name": string }, the name a line of 1 to ${NAME_LENGTH} characters`);
  }
  return { code, name: plain };
}

async function matched(c: Context, given: string, kind: Kind): Promise<string> {
  const hash = await c.codes.match(given, kind);
  if (hash === null) throw badCode();
  return hash;
}

const addOptions: Route = async (c, { headers, json }) => {
  const party = partyOf(headers.host);
  const { code, name } = await wanted(json);
  const codeHash = await matched(c, code, 'passkey');
  const options = await registrationOptions(party, name);
  return { status: 200, json: { ceremony: c.ceremonies.open({ purpose: 'add', challenge: options.challenge, codeHash, name }), options } };
};

/** What a ceremony sends back, with the ceremony taken for `purpose`. */
export async function answered<P extends Ceremony['purpose']>(c: Context, json: Asked['json'], purpose: P) {
  const { ceremony, response } = ((await json()) ?? {}) as { ceremony?: unknown; response?: unknown };
  const held = c.ceremonies.take(ceremony);
  if (held?.purpose !== purpose) throw checkFailed();
  return { held: held as Extract<Ceremony, { purpose: P }>, response };
}

/** A passkey answer that does not verify is one answer to the device; why is for the log. */
async function verified<T>(c: Context, verify: () => Promise<T>): Promise<T> {
  try {
    return await verify();
  } catch (e) {
    c.log('warn', 'signin.check_failed', { why: (e as Error).message });
    throw checkFailed();
  }
}

/** Holds an answer to the device's passkey, and stores its new count; it throws `check_failed`. */
export async function passed(c: Context, party: Party, challenge: string, response: unknown, device: Device): Promise<void> {
  const counter = await verified(c, async () => verifyCheck(party, challenge, response, device, (await c.files.used(device.id))?.counter ?? 0));
  await c.files.writeUsed(device.id, { counter, checkedAt: new Date(c.now()).toISOString() });
}

const add: Route = async (c, { headers, json }) => {
  const party = partyOf(headers.host);
  const { held, response } = await answered(c, json, 'add');
  const { counter, ...passkey } = await verified(c, () => verifyAdd(party, held.challenge, response));
  const addedBy = await c.codes.maker(held.codeHash);
  // spent here and not at the options, so a passkey that fails leaves the code to try again
  if (!await c.codes.spend(held.codeHash)) throw badCode();
  const { device, token } = newDevice('passkey', held.name, new Date(c.now()));
  const added = { ...device, rpId: party.rpId, ...passkey, ...(addedBy ? { addedBy } : {}) };
  await c.files.addDevice(added);
  await c.files.writeUsed(added.id, { counter, checkedAt: new Date(c.now()).toISOString() });
  c.log('info', 'signin.added', { id: added.id, kind: added.kind });
  return signedIn(c, added, token);
};

const checkStart: Route = async (c, { headers }) => {
  const party = partyOf(headers.host);
  const { device } = await c.identify(headers);
  if (device?.rpId !== party.rpId) throw notSignedIn(false);
  const options = await checkOptions(party, device);
  return { status: 200, json: { ceremony: c.ceremonies.open({ purpose: 'check', challenge: options.challenge, deviceId: device.id }), options } };
};

/** The token of the device cookie, which the request was identified by. */
const deviceCookie = (headers: IncomingHttpHeaders) => new RegExp(`(?:^|;)\\s*${DEVICE_COOKIE}=([^;]*)`).exec(headers.cookie ?? '')![1]!.trim();

const check: Route = async (c, { headers, json }) => {
  const party = partyOf(headers.host);
  const { held, response } = await answered(c, json, 'check');
  const { device } = await c.identify(headers);
  if (device?.id !== held.deviceId || device.rpId !== party.rpId) throw checkFailed();
  await passed(c, party, held.challenge, response, device);
  c.log('info', 'signin.checked', { id: device.id });
  return signedIn(c, device, deviceCookie(headers));
};

const used: Route = async (c, { headers }) => {
  const { device, session, token } = await c.identify(headers);
  if (!device || !session) throw notSignedIn(device !== null);
  if (session !== 'app') c.sessions.used(device.id, token);
  return { status: 204 };
};

const out: Route = async (c, { headers }) => {
  const { device, session } = await c.identify(headers);
  if (device && session && session !== 'app') {
    c.sessions.end(device.id);
    c.log('info', 'signin.out', { id: device.id });
  }
  return { status: 204 };
};

const addApp: Route = async (c, { json }) => {
  const { code, name } = await wanted(json);
  if (!await c.codes.spend(await matched(c, code, 'app'))) throw badCode();
  const { device, token } = newDevice('app', name, new Date(c.now()));
  await c.files.addDevice(device);
  c.log('info', 'signin.added', { id: device.id, kind: device.kind });
  return { status: 200, json: { token } };
};

const status: Route = async (c, { headers }) => ({ status: 200, json: statusOf(await c.identify(headers), c.idleLimitMs) });

/** By `METHOD path`; whatever is not here goes by the sign-in rule like any other request. */
export const ROUTES: Record<string, Route> = {
  'GET /v1/sign-in': status,
  'POST /v1/sign-in/add/options': addOptions,
  'POST /v1/sign-in/add': add,
  'POST /v1/sign-in/check/options': checkStart,
  'POST /v1/sign-in/check': check,
  'POST /v1/sign-in/used': used,
  'POST /v1/sign-in/out': out,
  'POST /v1/sign-in/app': addApp,
};
