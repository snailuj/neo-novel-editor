// For any test that starts a server with sign-in on: a device added through the server's own
// module, as `npm run devices` and a phone would have added it. There is no switch that turns
// sign-in off. Playwright specs import this file too.
import { newDevice, openFiles } from '../../server/sign-in/files.ts';
import { authenticator, type Authenticator } from './passkey.ts';

/**
 * A desktop app: every request carries its token, and it is never asked to check. For a page in
 * Playwright, give the headers to the context: `browser.newContext({ extraHTTPHeaders: headers })`.
 */
export async function appDevice(state: string, name = 'Test app') {
  const { device, token } = newDevice('app', name, new Date());
  await (await openFiles(state, () => {})).addDevice(device);
  const headers = { Authorization: `Bearer ${token}` };
  return {
    id: device.id, headers,
    /** `fetch` as this app, for what a test asks of the server itself. */
    fetch: (url: string, init: RequestInit = {}) => globalThis.fetch(url, { ...init, headers: { ...headers, ...init.headers as Record<string, string> | undefined } }),
  };
}

/**
 * A phone already added at `rpId`, not yet signed in: its device cookie and its passkey. A check
 * needs both. Passkeys need a name, so serve the page at `localhost`, not at 127.0.0.1.
 */
export async function passkeyDevice(state: string, { rpId = 'localhost', name = 'Test phone', key = authenticator() }: { rpId?: string; name?: string; key?: Authenticator } = {}) {
  const { device, token } = newDevice('passkey', name, new Date());
  await (await openFiles(state, () => {})).addDevice({ ...device, rpId, credentialId: key.id, publicKey: key.publicKey, transports: ['internal'] });
  return {
    id: device.id, token, key,
    cookie: `__Host-neo-device=${token}`,
    /** For Playwright: `context.addCookies([deviceCookie])`, and `key.virtual(rpId)` for the virtual authenticator. */
    deviceCookie: { name: '__Host-neo-device', value: token, domain: rpId, path: '/', secure: true, httpOnly: true, sameSite: 'Strict' as const },
  };
}
