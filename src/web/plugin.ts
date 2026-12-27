// The plugin's window half in the browser's page: what window.neo tells it of the plugin's files, and
// its calls to a main half, which here is the server (POST /v1/ops/<channel>, server/ops.ts).
import manifest from '../hoard/plugin.json' with { type: 'json' };
import { webAddress } from '../hoard/web-link.ts';
import { SyncOffline, type JobAnswer, type OpResult } from '../store/sync/remote.ts';
import type { Say } from './status.ts';

export interface PluginDeps {
  /** One send of an op. Throws SyncOffline where the server gave no answer of its own. */
  op(channel: string, payload: unknown, key: string): Promise<OpResult>;
  /** One look at work the server goes on with. Throws SyncOffline as `op` does. */
  job(id: string): Promise<JobAnswer>;
  t: Say;
  newKey(): string;
  wait(ms: number): Promise<void>;
  /** Opens an address in another tab; false when the browser would not. */
  openAddress(href: string): boolean;
}

/** Between the sends of a call that had no answer. */
const AGAIN_MS = [1_000, 3_000];
/** Between two looks at work the server goes on with. */
const LOOK_MS = [500, 1_000, 2_000, 3_000];
/** The server's own word that the same call may go through in a moment. */
const PASSING = new Set(['busy', 'rebase_in_progress']);
/** Built in beside the page by tools/web-www.mjs. */
const FOLDER = `plugins/${manifest.id}`;
/** Asked for again in the same words after no answer, each is the one asked for before, which the server may have made. A change of a page is not: the page may have been changed back since, and the server refuses one that no longer fits. */
const ONCE = new Set(['marks.add', 'marks.reply']);
/** They open a window or a folder on the computer NEO runs on, or the server or this page does not do them yet. */
const DESKTOP_ONLY = ['git.keep-history', 'wiki.import', 'ripple.folder', 'search.query'];

export function pluginCalls({ op, job, t, newKey, wait, openAddress }: PluginDeps) {
  /** The answer, or null while there is a reason to ask again. */
  async function once(channel: string, payload: unknown, key: string): Promise<OpResult | null> {
    try {
      const answer = await op(channel, payload, key);
      return !answer.ok && PASSING.has(answer.code) ? null : answer;
    } catch (err) {
      if (!(err instanceof SyncOffline)) throw err;
      console.debug(`${channel}: ${err.message}`);
      return null;
    }
  }

  /** Asked for until it ends: a phone out of reach, or asleep, finds what came of it when it is back. */
  async function ended(id: string): Promise<unknown> {
    for (let n = 0; ; n++) {
      await wait(LOOK_MS[Math.min(n, LOOK_MS.length - 1)]);
      const look = await job(id).catch((err: unknown): JobAnswer => {
        if (!(err instanceof SyncOffline)) throw err;
        console.debug(`${id}: ${err.message}`);
        return { state: 'running' };
      });
      if (look.state === 'done') return look.result ?? null;
      if (look.state !== 'running') throw new Error(look.error?.message ?? look.state);
    }
  }

  /** The key of each call in ONCE that had no answer, by what it asked. */
  const unheard = new Map<string, string>();

  /** Every send carries one key, so the server makes a change once however many of them it had. */
  async function ask(channel: string, payload: unknown): Promise<unknown> {
    const same = ONCE.has(channel) ? `${channel} ${JSON.stringify(payload)}` : null;
    const key = (same !== null && unheard.get(same)) || newKey();
    if (same !== null) unheard.set(same, key);
    let answer = await once(channel, payload, key);
    for (const ms of AGAIN_MS) {
      if (answer) break;
      await wait(ms);
      answer = await once(channel, payload, key);
    }
    if (!answer) throw new Error(t('the server does not answer'));
    if (same !== null) unheard.delete(same);
    if (!answer.ok) throw new Error(answer.message ?? answer.code);
    return answer.job ? ended(answer.job) : answer.result;
  }

  const onComputer = () => { throw new Error(t('that is done in Neohoard on your computer')); };
  const here = new Map<string, (payload: unknown) => unknown>([
    // a browser keeps each server's words apart already, by its address
    ['vault', () => 'server'],
    ['link.open', (payload) => {
      const href = webAddress(String((payload as { href?: unknown } | null)?.href));
      if (!href) throw new Error(t('it is not a web or email address'));
      if (!openAddress(href)) throw new Error(t('this browser stopped it from opening'));
      return { opened: true };
    }],
    ...DESKTOP_ONLY.map((channel): [string, () => never] => [channel, onComputer]),
  ]);

  return {
    plugins: [{ ...manifest, rendererUrl: `${FOLDER}/${manifest.renderer}`, styleUrl: `${FOLDER}/${manifest.style}` }],
    pluginInvoke: async (_id: string, channel: string, payload?: unknown): Promise<unknown> => {
      const answer = here.get(channel);
      return answer ? answer(payload) : ask(channel, payload);
    },
  };
}
