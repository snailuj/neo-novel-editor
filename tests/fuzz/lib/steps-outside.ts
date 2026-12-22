// The composite step about a librarian op on its way while another program writes on the same
// device: the sidecar the op holds, or some other file. The op goes straight from the call, or
// from the queue on a tick; the write lands while it is held at the server, or while the queue
// fetches the server's copy to release the file.
import { PATHS } from './content.ts';
import { anyDevice, applyEdit, detail, duringCall, say, type Run } from './run.ts';
import { rest, settle } from './settle.ts';
import { CHAPTERS, markOnItsWay, markOutside, type Chapter } from './steps-ops.ts';
import { endStuck } from './steps-git.ts';
import type { Device } from './world.ts';

export interface OpOutside {
  d?: Device;
  chapter?: Chapter;
  queued?: boolean;
  /** The call held: the op itself, or (queued only) the get that follows it. */
  on?: 'op' | 'get';
  phase?: 'before' | 'after';
  target?: 'sidecar' | 'other';
  path?: string;
  /** Called during the hold, before and after the outside write. */
  probe?(d: Device): void;
}

/** A mark on `chapter`, sent at once or queued offline and sent by a tick, held at `on`. */
async function heldOp(run: Run, d: Device, chapter: Chapter, o: Required<Pick<OpOutside, 'queued' | 'on' | 'phase'>>, meanwhile: () => void): Promise<boolean> {
  const work = await markOnItsWay(run, d, chapter, o.queued);
  return duringCall(run, d, o, work, meanwhile);
}

function outsideWrite(run: Run, d: Device, chapter: Chapter, target: 'sidecar' | 'other', path: string): void {
  if (target === 'sidecar') detail(run, `outside: mark ${markOutside(run, d, chapter)}`);
  else applyEdit(run, d, path);
}

const way = (run: Run, o: OpOutside) => {
  const queued = o.queued ?? run.rng.chance(0.6);
  return { queued, on: o.on ?? (queued ? run.rng.pick(['op', 'get'] as const) : 'op'), phase: o.phase ?? run.rng.pick(['before', 'after'] as const) };
};

export async function stepOpOutside(run: Run, o: OpOutside = {}): Promise<void> {
  const d = o.d ?? anyDevice(run);
  const chapter = o.chapter ?? run.rng.pick(CHAPTERS);
  const how = way(run, o);
  const target = o.target ?? run.rng.weighted({ sidecar: 65, other: 35 });
  const path = o.path ?? run.rng.pick(PATHS);
  await endStuck(run);
  say(run, `${d.name}'s ${how.queued ? 'queued ' : ''}mark op is held ${how.phase} its ${how.on} while the ${target === 'sidecar' ? 'sidecar' : path} is written from outside NEO`);
  await rest(run);
  const held = await heldOp(run, d, chapter, how, () => {
    o.probe?.(d);
    outsideWrite(run, d, chapter, target, path);
    o.probe?.(d);
  });
  if (held) run.events.opOutsides += 1;
  await settle(run);
}
