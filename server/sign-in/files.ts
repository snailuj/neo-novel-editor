// What sign-in keeps, in `<state>/sign-in/`, shared by the server and `npm run devices`, which are
// two processes. A device's file is written once and never again, so that no late write of the
// server's can undo a removal: what changes at a check goes in use/. Whatever cannot be read
// refuses, and no file holds a token or a code, only its hash.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { makeSyncDir, whileLocked, writeFileDurable } from '../durable.ts';
import type { Log } from '../log.ts';

export type Kind = 'passkey' | 'app';

/** The device whose browser made a code, and so the one a device added with it came from. */
export interface Maker { id: string; name: string }
export interface Device {
  id: string; name: string; kind: Kind; tokenHash: string; addedAt: string;
  /** Of a passkey device: where the passkey works, its id and its public key. */
  rpId?: string; credentialId?: string; publicKey?: string; transports?: string[];
  /** Absent where the code was made on the computer. */
  addedBy?: Maker;
}
export interface Used { counter: number; checkedAt: string }
/** `by`: absent for a code made on the computer. */
export interface Code { hash: string; kind: Kind; expiresAt: number; by?: Maker }

export interface Files {
  /** The devices added, and the ids of files that cannot be read. It throws when the folder cannot be. */
  devices(): Promise<{ devices: Device[]; unreadable: string[] }>;
  addDevice(device: Device): Promise<void>;
  removeDevice(id: string): Promise<void>;
  /** Null for a device never checked; it throws when the file cannot be read. */
  used(id: string): Promise<Used | null>;
  writeUsed(id: string, used: Used): Promise<void>;
  /** The one live code, or null; it throws when the file cannot be read. */
  code(): Promise<Code | null>;
  writeCode(code: Code): Promise<void>;
  /** Whether this call took the code away: of two at once, one gets true. */
  dropCode(): Promise<boolean>;
}

export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** Compares two hashes in a time that does not tell where they differ. */
export function sameHash(a: string, b: string): boolean {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
}

export const newToken = () => randomBytes(32).toString('base64url');

/** A device to be added, and the token only its holder will have. */
export function newDevice(kind: Kind, name: string, now: Date): { device: Device; token: string } {
  const token = newToken();
  return { token, device: { id: randomBytes(8).toString('hex'), name, kind, tokenHash: sha256(token), addedAt: now.toISOString() } };
}

const isText = (x: unknown): x is string => typeof x === 'string' && x !== '';

/** None at all, or a whole one. */
const isMaker = (x: unknown): x is Maker | undefined =>
  x === undefined || (isText((x as Maker | null)?.id) && isText((x as Maker).name));

function isDevice(x: unknown, id: string): x is Device {
  const d = x as Partial<Device> | null;
  if (d === null || typeof d !== 'object' || d.id !== id || (d.kind !== 'passkey' && d.kind !== 'app')) return false;
  if (![d.name, d.addedAt].every(isText) || !isMaker(d.addedBy) || !/^[0-9a-f]{64}$/.test(String(d.tokenHash))) return false;
  return d.kind === 'app' || [d.rpId, d.credentialId, d.publicKey].every(isText);
}

const isUsed = (x: unknown): x is Used => Number.isSafeInteger((x as Used | null)?.counter) && isText((x as Used).checkedAt);

function isCode(x: unknown): x is Code {
  const c = x as Partial<Code> | null;
  return c !== null && typeof c === 'object' && isText(c.hash) && (c.kind === 'passkey' || c.kind === 'app')
    && Number.isFinite(c.expiresAt) && isMaker(c.by);
}

const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';

/** The parsed file, null when there is none; it throws when it is there and cannot be read as `is` says. */
async function readKept<T>(file: string, is: (x: unknown) => x is T): Promise<T | null> {
  let text;
  try {
    text = await whileLocked(() => readFile(file, 'utf8'));
  } catch (e) {
    if (missing(e)) return null;
    throw e;
  }
  const parsed: unknown = JSON.parse(text);
  if (!is(parsed)) throw new Error(`${path.basename(file)} is not what the server wrote`);
  return parsed;
}

/** Takes the file away; false when there was none. */
async function drop(file: string): Promise<boolean> {
  try {
    await whileLocked(() => unlink(file));
    return true;
  } catch (e) {
    if (missing(e)) return false;
    throw e;
  }
}

async function ownFolder(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700); // one made before, or under a wider umask
}

export async function openFiles(state: string, log: Log): Promise<Files> {
  const top = path.join(state, 'sign-in');
  const [devicesDir, useDir] = [path.join(top, 'devices'), path.join(top, 'use')];
  for (const dir of [top, devicesDir, useDir]) await ownFolder(dir);
  const sync = makeSyncDir(log);
  const codeFile = path.join(top, 'code.json');
  const deviceFile = (id: string) => path.join(devicesDir, `${id}.json`);
  const useFile = (id: string) => path.join(useDir, `${id}.json`);
  /** Durable, and the owner's alone: the folder keeps others out until the mode is set. */
  const write = async (file: string, value: unknown) => {
    await writeFileDurable(file, JSON.stringify(value), sync);
    await chmod(file, 0o600);
  };
  /** Each is said once, not at every request. */
  const warned = new Set<string>();

  return {
    async devices() {
      const names = (await readdir(devicesDir)).filter((n) => n.endsWith('.json')).sort();
      const devices: Device[] = [];
      const unreadable: string[] = [];
      for (const name of names) {
        const id = name.slice(0, -'.json'.length);
        try {
          const device = await readKept(deviceFile(id), (x): x is Device => isDevice(x, id));
          if (device) devices.push(device); // null: removed while the folder was read
        } catch (e) {
          unreadable.push(id);
          if (!warned.has(id)) log('warn', 'signin.device_unreadable', { id, message: (e as Error).message });
          warned.add(id);
        }
      }
      return { devices, unreadable };
    },
    addDevice: (device) => write(deviceFile(device.id), device),
    async removeDevice(id) {
      await drop(deviceFile(id));
      await drop(useFile(id));
    },
    used: (id) => readKept(useFile(id), isUsed),
    writeUsed: (id, used) => write(useFile(id), used),
    code: () => readKept(codeFile, isCode),
    writeCode: (code) => write(codeFile, code),
    dropCode: () => drop(codeFile),
  };
}
