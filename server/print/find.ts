// Finds a browser of the Chromium family on this computer, to make PDFs with. Edge comes first on
// Windows, because every Windows 11 computer has it. The writer may name another
// (docs/guides/pdf-browser.md).
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

export interface FoundBrowser { name: string; path: string }
type Env = Record<string, string | undefined>;

const EDGE = 'Microsoft Edge';
const CHROME = 'Google Chrome';

function windowsPlaces(env: Env): FoundBrowser[] {
  const { join } = path.win32;
  // a service may be started without these names set
  const x64 = env.ProgramW6432 ?? env.ProgramFiles ?? 'C:\\Program Files';
  const x86 = env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
  const own = env.LOCALAPPDATA ? [env.LOCALAPPDATA] : [];
  return [
    ...[x86, x64, ...own].map((dir) => ({ name: EDGE, path: join(dir, 'Microsoft', 'Edge', 'Application', 'msedge.exe') })),
    ...[x64, x86, ...own].map((dir) => ({ name: CHROME, path: join(dir, 'Google', 'Chrome', 'Application', 'chrome.exe') })),
  ];
}

function macPlaces(home: string): FoundBrowser[] {
  const { join } = path.posix;
  return [CHROME, EDGE, 'Chromium'].flatMap((name) => ['/Applications', join(home, 'Applications')]
    .map((dir) => ({ name, path: join(dir, `${name}.app`, 'Contents', 'MacOS', name) })));
}

const LINUX: [command: string, name: string][] = [
  ['google-chrome-stable', CHROME], ['google-chrome', CHROME], ['microsoft-edge-stable', EDGE], ['microsoft-edge', EDGE], ['chromium', 'Chromium'], ['chromium-browser', 'Chromium'],
];

function linuxPlaces(env: Env): FoundBrowser[] {
  // a relative folder in PATH would start whatever lies where the server was started
  const dirs = (env.PATH ?? '/usr/bin').split(':').filter((dir) => dir.startsWith('/'));
  return LINUX.flatMap(([command, name]) => dirs.map((dir) => ({ name, path: path.posix.join(dir, command) })));
}

/** Everywhere a browser is looked for, in order. */
export function browserPlaces(platform: NodeJS.Platform, env: Env, home: string): FoundBrowser[] {
  if (platform === 'win32') return windowsPlaces(env);
  return platform === 'darwin' ? macPlaces(home) : linuxPlaces(env);
}

const isFile = (file: string) => stat(file).then((s) => s.isFile(), () => false);

export interface FindOptions { setting?: string; platform?: NodeJS.Platform; env?: Env; home?: string; has?: (file: string) => Promise<boolean> }

/** The browser the writer named, and no other when one is named; else the first that is here; or null. */
export async function findBrowser({ setting, platform = process.platform, env = process.env, home = homedir(), has = isFile }: FindOptions = {}): Promise<FoundBrowser | null> {
  if (setting) return await has(setting) ? { name: path.basename(setting).replace(/\.exe$/i, ''), path: setting } : null;
  for (const place of browserPlaces(platform, env, home)) if (await has(place.path)) return place;
  return null;
}
