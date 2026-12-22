// A device's librarian channels wired as the app wires them: main.js sends the plugin's write
// channels through the ops queue (routePluginCall), whose local handlers are the plugin's own
// marks handlers writing to the local copy, and the sync sends the queue after its files.
import type { ChannelHost } from '../../../src/hoard/host.ts';
import { startMarks } from '../../../src/hoard/marks/main.ts';
import type { Sync } from '../../../src/store/sync/engine.ts';
import { createOpsQueue } from '../../../src/store/sync/ops.ts';
import type { Log } from '../../../src/store/types.ts';

export interface LibrarianOps {
  call(channel: string, payload: unknown): Promise<unknown>;
  pending(): number;
}

export function librarianOps(root: string, sync: Sync, log: Log, now?: () => number): LibrarianOps {
  const handlers = new Map<string, (payload: unknown) => unknown>();
  const host: ChannelHost = {
    handle: (channel, fn) => { handlers.set(channel, fn); },
    // the stores' own tracing; a refusal reaches the caller as a throw
    log: () => {},
    paths: { library: () => root },
  };
  startMarks(host, { head: async () => null, wrote: () => {} });
  const queue = createOpsQueue({ root, sync, remote: () => sync.remote(), log, now });
  sync.setAfterPush((r) => queue.flush(r));
  return {
    async call(channel, payload) {
      const local = handlers.get(channel);
      if (!local) throw new Error(`no handler for ${channel}`);
      return queue.call(channel, payload, local);
    },
    pending: () => queue.pending(),
  };
}
