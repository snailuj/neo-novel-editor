import fs from 'node:fs';
import path from 'node:path';
import { writeFileDurable } from './durable.ts';

// Neohoard kept its settings in upstream NEO's folder until it had an identity of its own.
// The first time it opens with its own folder, it copies them over, so the writer finds
// their library, their server and their page as they left them. NEO's folder is only read.
//
// This runs before Electron is ready, because Chromium reads `Local State` and
// `Local Storage` then and holds them open from there on.

const NEO = 'NEO';
const NEOHOARD = 'Neohoard';

// What the writer chose or typed. The rest of the folder is Chromium's caches and files the
// app makes again. `KEY` holds the key that opens secrets.json on Windows. On a Mac, and on
// Linux with a keyring, the system keeps that key under the app's name, so there the writer
// probably has to type their API key in again. `Local Storage` also holds words of notes not
// saved yet, under the name `hoard/vaults.json` gives their library: neither is any use alone.
const KEY = 'Local State';
const WRITERS = ['settings.json', 'secrets.json', 'secrets.json.bak', 'Local Storage', 'hoard/vaults.json', 'Unsaved'];
const KEPT = [...WRITERS, KEY];

// Says what happened, and tells a copy that was cut short from a folder in use
const RECORD = 'settings-from-NEO.json';

type State = 'copying' | 'copied' | 'declined';

export type SettingsFromNeo =
  | { outcome: 'not needed' }
  | { outcome: 'copied'; from: string; items: string[] }
  | { outcome: 'failed'; from: string; error: Error };

// Only a missing file is "not there": a folder that can't be read is an error, never a
// reason to start afresh.
function isThere(file: string): boolean {
  try { fs.lstatSync(file); return true; } catch (err) {
    if (['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '')) return false;
    throw err;
  }
}

const thereIn = (dir: string, names: string[]) => names.filter((name) => isThere(path.join(dir, name)));

// Only for a folder whose record says "copying": all it holds of KEPT came from NEO
function clear(userData: string, names: string[]): void {
  for (const name of names) fs.rmSync(path.join(userData, name), { recursive: true, force: true });
}

function record(userData: string, state: State, more: object): void {
  writeFileDurable(path.join(userData, RECORD), JSON.stringify({ state, at: new Date().toISOString(), ...more }, null, 2) + '\n');
}

// null: none, or not one of ours. A record is written whole or not at all.
function recorded(userData: string): State | null {
  const file = path.join(userData, RECORD);
  if (!isThere(file)) return null;
  const text = fs.readFileSync(file, 'utf8');
  try { return (JSON.parse(text) as { state?: State }).state ?? null; } catch { return null; }
}

function copy(from: string, to: string): void {
  if (fs.statSync(from).isDirectory()) {
    fs.mkdirSync(to, { recursive: true });
    // LOCK is a running NEO's hold on Local Storage. Chromium makes its own.
    for (const name of fs.readdirSync(from)) if (name !== 'LOCK') copy(path.join(from, name), path.join(to, name));
    return;
  }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  const fd = fs.openSync(to, 'r+');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function copyAll(from: string, userData: string, items: string[]): void {
  fs.mkdirSync(userData, { recursive: true });
  record(userData, 'copying', { from });
  // From here until the record says otherwise, all of KEPT here is this copy's own (or an
  // earlier one's, cut short), and safe to remove.
  try {
    clear(userData, KEPT);
    for (const name of items) copy(path.join(from, name), path.join(userData, name));
    record(userData, 'copied', { from, items });
  } catch (err) {
    // what can't be cleared now, the next launch clears before it copies
    try { clear(userData, KEPT); record(userData, 'copying', { from, error: String(err) }); } catch { /* the first error is the one to tell */ }
    throw err;
  }
}

/**
 * Copies NEO's settings into `userData` if Neohoard has never been used here. All of them or
 * none: after a failure the next launch starts the copy again. Does nothing for any folder
 * not called Neohoard (a trial's or a test's). Call it with the single-instance lock held.
 */
export function bringSettingsFromNeo(userData: string): SettingsFromNeo {
  if (path.basename(userData) !== NEOHOARD) return { outcome: 'not needed' };
  const from = path.join(path.dirname(userData), NEO);
  try {
    const state = recorded(userData);
    const unfinished = state === 'copying';
    // KEY alone doesn't make a folder used: on Windows Chromium writes one as the app quits,
    // even when this failed before it could leave a record. With no secrets it opens nothing.
    if (!unfinished && (state !== null || thereIn(userData, WRITERS).length)) return { outcome: 'not needed' };
    const items = thereIn(from, KEPT);
    if (!items.length) {
      if (unfinished) throw new Error(`${from} no longer has any settings in it`);
      return { outcome: 'not needed' };
    }
    copyAll(from, userData, items);
    return { outcome: 'copied', from, items };
  } catch (err) {
    return { outcome: 'failed', from, error: err instanceof Error ? err : new Error(String(err)) };
  }
}

/**
 * The writer chose to open without NEO's settings, and is not asked again. If this throws,
 * don't open: the next launch would take the folder for an unfinished copy and clear it.
 */
export function declineSettingsFromNeo(userData: string): void {
  // What a failed copy couldn't clear. KEY stays, because Chromium is using it by now.
  if (recorded(userData) === 'copying') clear(userData, WRITERS);
  record(userData, 'declined', { from: path.join(path.dirname(userData), NEO) });
}
