// Entry point: `node src/scribe/main.ts --drop <folder> --store <folder> --model <file>`,
// with `--claude <path>` for photos of handwriting.
// docs/guides/transcribe.md has the options.
import { setTimeout as delay } from 'node:timers/promises';
import { createLogger } from '../../server/log.ts';
import { parseConfig } from './config.ts';
import { logText } from './failure.ts';
import { photoReader } from './photo.ts';
import { audioReader } from './reader.ts';
import { watch } from './run.ts';

const log = createLogger();

const sleep = async (ms: number, signal: AbortSignal) => {
  try {
    await delay(ms, undefined, { signal });
  } catch (e) {
    // shutdown ends the wait early, which is what it is for
    if (!signal.aborted) throw e;
  }
};

async function main(): Promise<number> {
  const config = await parseConfig(process.argv.slice(2), log);
  const stop = new AbortController();
  for (const name of ['SIGINT', 'SIGTERM'] as const) {
    process.on(name, () => {
      log('info', 'closing', { signal: name });
      stop.abort();
    });
  }
  return watch(config, { now: Date.now, sleep, log, readers: [audioReader, photoReader], signal: stop.signal });
}

/** Node cannot end, not even by process.exit, while a read that never returns holds one of its threads. */
function endWithout(ms: number): void {
  setTimeout(() => {
    log('warn', 'read.abandoned');
    process.kill(process.pid, 'SIGKILL');
  }, ms).unref();
}

main().finally(() => endWithout(3000)).then(
  (code) => { process.exitCode = code; },
  (e: unknown) => {
    log('error', 'failed', { message: logText(e) });
    process.exitCode = 1;
  },
);
