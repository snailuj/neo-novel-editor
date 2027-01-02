// Entry point: `node server/main.ts --repo <hoard clone> --state <folder> --host <tailnet address> --librarian "Name <email>"`.
import { realpath } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import { parseConfig } from './config.ts';
import { servesFile } from './folders.ts';
import { openHoardTools } from './hoard.ts';
import { createServer } from './http.ts';
import { createLogger } from './log.ts';
import { openLibrary } from './library.ts';
import { openOps } from './ops.ts';
import { openPrinting } from './printing.ts';
import { openSignIn } from './sign-in.ts';
import { openWaiting } from './waiting.ts';
import { openWeb } from './web.ts';

const log = createLogger();

async function main(): Promise<void> {
  const config = await parseConfig(process.argv.slice(2), process.env);
  const library = await openLibrary({
    repo: config.repo, library: config.library, folders: config.folders, state: config.state, log,
    author: config.author, librarian: config.librarian, idleSeconds: config.idleSeconds, syncSeconds: config.syncSeconds, uv: { command: config.uv },
  });
  const { tree } = library;
  const repo = await realpath(config.repo);
  const hoard = await openHoardTools({ repo, state: config.state, log, serves: (name) => servesFile(library.history.repo, path.join(repo, name)), uv: { command: config.uv } });
  const ops = await openOps(library, {
    log, state: config.state,
    // the meaning model's vectors live in the state folder, outside the clone
    embed: { device: config.embedDevice, cache: path.join(config.state, 'neo-ripple') },
  });
  const web = await openWeb(config.web, log);
  const waiting = config.scribeStore ? await openWaiting({ store: config.scribeStore, state: config.state, log }) : undefined;
  const printing = await openPrinting({ state: config.state, log, setting: config.browser });
  // always: there is no setting that serves the library to anyone who asks
  const signIn = await openSignIn({ state: config.state, log, checkAfterMinutes: config.checkAfterMinutes, checkEveryHours: config.checkEveryHours });
  const server = createServer(tree, { signIn, log, hoard, ops, gate: library.history.gate, history: library.history, web, waiting, printing, guard: { hostName: hostname(), bindHost: config.host, allowHosts: config.allowHosts } });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, resolve);
  });
  const address = server.address();
  log('info', 'listening', { address, repo: config.repo, library: config.library, folders: config.folders?.names(), state: config.state, seq: tree.currentSeq(), idleSeconds: config.idleSeconds, syncSeconds: config.syncSeconds });

  let closing = false;
  const close = (signal: string) => {
    if (closing) return;
    closing = true;
    log('info', 'closing', { signal });
    server.close();
    server.closeIdleConnections();
    printing.close().then(() => hoard.close()).then(() => ops.settled()).then(() => ops.close()).then(() => library.close()).then(() => process.exit(0), (e: unknown) => {
      log('error', 'close.failed', { stack: e instanceof Error ? e.stack : String(e) });
      process.exit(1);
    });
  };
  process.on('SIGINT', () => close('SIGINT'));
  process.on('SIGTERM', () => close('SIGTERM'));
}

main().catch((e: unknown) => {
  log('error', 'startup.failed', { message: e instanceof Error ? e.message : String(e) });
  process.exit(1);
});
