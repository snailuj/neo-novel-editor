// The page is built once for the whole run; every test's server serves that folder.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildPage } from '../support/browser-profile.mjs';

export default async function setup() {
  const folder = await mkdtemp(path.join(tmpdir(), 'neo-page-'));
  process.env.NEO_WEB_BUILD = buildPage(path.join(folder, 'www'));
  return () => rm(folder, { recursive: true, force: true });
}
