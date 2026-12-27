// Entry point: `node server/main.ts --repo <hoard clone> --state <folder> --host <tailnet address> --librarian "Name <email>"`.
import { hostname } from 'node:os';
import path from 'node:path';
import { parseConfig } from './config.ts';
import { openHoardTools } from './hoard.ts';
import { createServer } from './http.ts';
import { createLogger } from './log.ts';
import { openLibrary } from './library.ts';
import { openOps } from './ops.ts';
import { openWaiting } from './waiting.ts';
import { openWeb } from './web.ts';

const log = createLogger();

async function main(): Promise<void> {
  const config = await parseConfig(process.argv.slice(2), process.env);
  const library = await openLibrary({
    repo: config.repo, library: config.library, state: config.state, log,
    author: config.author, librarian: config.librarian, idleSeconds: config.idleSeconds, syncSeconds: config.syncSeconds, uv: { command: config.uv },
  });
  const { tree } = library;
  const hoard = await openHoardTools({ repo: config.repo, state: config.state, log, uv: { command: config.uv } });
  const ops = await openOps(library, {
    log, state: config.state, ...(config.oldVault ? { oldVault: config.oldVault } : {}),
    // the meaning model's vectors live in the state folder, outside the clone
    embed: { device: config.embedDevice, cache: path.join(config.state, 'neo-ripple') },
  });
  const web = await openWeb(config.web, log);
  const waiting = config.scribeStore ? await openWaiting({ store: config.scribeStore, state: config.state, log }) : undefined;
  const server = createServer(tree, { log, hoard, ops, gate: library.history.gate, history: library.history, web, waiting, guard: { hostName: hostname(), bindHost: config.host, allowHosts: config.allowHosts } });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, resolve);
  });
  const address = server.address();
  log('info', 'listening', { address, repo: config.repo, library: config.library, state: config.state, seq: tree.currentSeq(), idleSeconds: config.idleSeconds, syncSeconds: config.syncSeconds });

  let closing = false;
  const close = (signal: string) => {
    if (closing) return;
    closing = true;
    log('info', 'closing', { signal });
    server.close();
    server.closeIdleConnections();
    hoard.close().then(() => ops.settled()).then(() => ops.close()).then(() => library.close()).then(() => process.exit(0), (e: unknown) => {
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
