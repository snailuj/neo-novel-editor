import { checkServer, type ServerCheck } from './remote.ts';

// The desktop app's key to a server that lets in only devices it knows: a token, given once for a code from
// `npm run devices -- add --app`, and sent with every request to the address that gave it and to no other.

/** Where it is kept: a file of its own, in the system's encryption. */
export interface Vault {
  /** false also where the system would only scramble it with a key anyone has. */
  encrypts(): boolean;
  encrypt(text: string): Uint8Array;
  decrypt(bytes: Uint8Array): string;
  read(): unknown;
  write(value: unknown): void;
}
export interface AppTokens {
  /** The token for the server at this address, or null. */
  get(url: string): string | null;
  /** Whether it is kept for the next start; if not, it serves until the app is closed. */
  set(url: string, token: string): boolean;
}
interface Held { server: string; token: string }

const originOf = (url: string): string | null => (URL.canParse(url) ? new URL(url).origin : null);

export function createAppTokens(vault: Vault, log: (line: string) => void): AppTokens {
  function kept(): Held | null {
    const value = (vault.read() as { value?: unknown } | null)?.value;
    if (typeof value !== 'string' || !vault.encrypts()) return null;
    try {
      const held = JSON.parse(vault.decrypt(Buffer.from(value, 'base64'))) as Partial<Held> | null;
      return typeof held?.server === 'string' && typeof held.token === 'string' ? held as Held : null;
    } catch {
      log('sign-in: the kept key cannot be read, so a new code is needed'); // and not why: the error may quote it
      return null;
    }
  }
  let held = kept();
  return {
    get: (url) => (held && held.server === originOf(url) ? held.token : null),
    set(url, token) {
      held = { server: originOf(url)!, token };
      if (!vault.encrypts()) {
        log('sign-in: this system encrypts nothing for the app, so the key is not written');
        return false;
      }
      vault.write({ value: Buffer.from(vault.encrypt(JSON.stringify(held))).toString('base64') });
      return true;
    },
  };
}

export type Connected = { ok: true; server: string; kept: boolean } | { ok: false; reason: Exclude<ServerCheck, { ok: true }>['reason'] | 'bad_code'; server?: string };

const CODE_MS = 10_000;
async function tokenFor(server: string, code: string, name: string): Promise<{ token: string } | { reason: 'bad_code' | 'unreachable' }> {
  try {
    const res = await fetch(`${server}/v1/sign-in/app`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Neo-Device': name }, signal: AbortSignal.timeout(CODE_MS),
      body: JSON.stringify({ code: code.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^(.{5})(?=.)/, '$1-'), name }),
    });
    const body = await res.json() as { token?: unknown } | null;
    if (res.ok && typeof body?.token === 'string') return { token: body.token };
    return { reason: res.status === 403 ? 'bad_code' : 'unreachable' };
  } catch { return { reason: 'unreachable' }; }
}

/** Whether the server at `url` takes this computer; with a `code` it is asked to where it does not yet. */
export async function connectServer({ url, code, device, tokens }: { url: unknown; code?: string; device: string; tokens: AppTokens }): Promise<Connected> {
  const address = String(url);
  const known = await checkServer(url, device, { token: tokens.get(address) });
  if (known.ok) return { ...known, kept: true };
  if (known.reason !== 'not_added') return known;
  const server = originOf(address)!;
  if (!code) return { ok: false, reason: 'not_added', server };
  const got = await tokenFor(server, code, device);
  if ('reason' in got) return { ok: false, reason: got.reason, server };
  return { ok: true, server, kept: tokens.set(server, got.token) };
}
