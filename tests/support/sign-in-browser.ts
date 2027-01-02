// A phone's browser as the server's tests need one: it asks under a name, with that name's origin,
// keeps the cookies it is given, and holds a software passkey (passkey.ts).
import { openCodes } from '../../server/sign-in/codes.ts';
import { openFiles, type Kind } from '../../server/sign-in/files.ts';
import type { Client, Reply } from '../unit/server/support.ts';
import { authenticator, type Authenticator, type Twist } from './passkey.ts';

export const NAME = 'host.example.ts.net';
export const ORIGIN = `https://${NAME}`;
export const DEVICE = '__Host-neo-device';
export const SESSION = '__Host-neo-session';

export interface Asked { json?: unknown; body?: string; headers?: Record<string, string> }

export function browser(client: Client, host = NAME, origin = `https://${host}`) {
  const jar = new Map<string, string>();
  /** Every cookie line the server sent, newest last. */
  const set: string[] = [];
  const cookie = () => [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
  async function call(method: string, url: string, { json, body, headers }: Asked = {}): Promise<Reply> {
    const reply = await client.call(method, url, {
      body: json === undefined ? body : JSON.stringify(json),
      headers: { Host: host, Origin: origin, ...(jar.size > 0 ? { Cookie: cookie() } : {}), ...headers },
    });
    for (const line of [reply.headers['set-cookie'] ?? []].flat()) {
      set.push(line);
      const [name, value] = line.split(';')[0]!.split('=');
      jar.set(name!, value!);
    }
    return reply;
  }
  return {
    jar, set, host, origin, call,
    post: (url: string, json?: unknown, headers?: Record<string, string>) => call('POST', url, { json, headers }),
    status: async () => (await call('GET', '/v1/sign-in')).json,
  };
}

export type Browser = ReturnType<typeof browser>;

/** A code as `npm run devices -- add` prints one, on the clock the server under test has. */
export async function codeFor(state: string, kind: Kind = 'passkey', now: () => number = Date.now) {
  return openCodes(await openFiles(state, () => {}), now).make(kind);
}

export async function addOptions(b: Browser, code: string, name = 'Test phone') {
  return b.post('/v1/sign-in/add/options', { code, name });
}

/** Adds the browser with `code`, as the page does; `twist` spoils the passkey's answer. */
export async function addPasskey(b: Browser, code: string, { name = 'Test phone', key = authenticator(), twist }: { name?: string; key?: Authenticator; twist?: Twist } = {}) {
  const asked = await addOptions(b, code, name);
  if (asked.status !== 200) return { reply: asked, key };
  const { ceremony, options } = asked.json;
  return { reply: await b.post('/v1/sign-in/add', { ceremony, response: key.register(options, b.origin, twist) }), key };
}

export async function check(b: Browser, key: Authenticator, twist?: Twist) {
  const asked = await b.post('/v1/sign-in/check/options');
  if (asked.status !== 200) return asked;
  const { ceremony, options } = asked.json;
  return b.post('/v1/sign-in/check', { ceremony, response: key.assert(options, b.origin, twist) });
}
