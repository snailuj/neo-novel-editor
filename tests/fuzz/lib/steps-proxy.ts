// The composite step about refusals from between device and server: a write or an op is applied
// and its reply lost, then the next one to three tries meet a proxy's refusal before one goes
// through. A mark must land once and a file must arrive.
import { isBookJson } from './books.ts';
import { PATHS } from './content.ts';
import { BODIES, STATUSES, type Answer, type Link } from './faults.ts';
import { anyDevice, changeOn, crash, fileOf, readText, runTick, say, viaStore, type Run } from './run.ts';
import { rest, settle } from './settle.ts';
import { stepMark, type MarkStep } from './steps-ops.ts';
import { endStuck } from './steps-git.ts';
import type { Device } from './world.ts';

export interface RefusedStep {
  kind?: 'op' | 'put' | 'remove';
  d?: Device;
  /** The file put or removed. */
  path?: string;
  chapter?: MarkStep['chapter'];
  status?: Answer['status'];
  /** How many tries are refused. */
  tries?: number;
}

/** The first send, applied and its reply lost. */
async function lostSend(run: Run, d: Device, o: RefusedStep, path: string): Promise<void> {
  const fault: Link['fault'] = { kind: 'drop-after', after: 0, on: o.kind! };
  if (o.kind === 'op') return stepMark(run, { d, chapter: o.chapter, fault });
  if (o.kind === 'remove' && readText(fileOf(d, path)) === null) {
    await viaStore(run, d, path);
    await rest(run);
  }
  if (o.kind === 'put') await viaStore(run, d, path);
  else {
    say(run, `${d.name} deletes ${path}`);
    await changeOn(run, d, path, () => ({ name: 'delete file', after: null }));
  }
  say(run, `${d.name} tick, the reply to its ${o.kind} lost`);
  d.link.fault = { ...fault, cut: true };
  await runTick(run, d, run.rng.chance(0.5));
}

export async function stepRefused(run: Run, o: RefusedStep = {}): Promise<void> {
  const d = o.d ?? anyDevice(run);
  const kind = o.kind ?? run.rng.weighted({ op: 55, put: 35, remove: 10 });
  const path = o.path ?? run.rng.pick(kind === 'remove' ? PATHS.filter((p) => !isBookJson(p)) : PATHS);
  const status = o.status ?? run.rng.pick(STATUSES);
  const tries = o.tries ?? 1 + run.rng.int(3);
  await endStuck(run);
  say(run, `${d.name}'s ${kind} is applied, its reply lost, and ${tries} more tries meet a ${status} from between it and the server`);
  await rest(run);
  await lostSend(run, d, { ...o, kind }, path);
  for (let n = 0; n < tries; n += 1) {
    if (run.rng.chance(0.15)) { say(run, `${d.name} crashes and restarts`); crash(run, d); }
    say(run, `${d.name} tick, refused ${status}`);
    d.link.fault = { kind: 'proxy', after: 0, on: kind, answer: { status, body: run.rng.pick(BODIES) }, cut: true };
    await runTick(run, d, run.rng.chance(0.5));
  }
  run.events.refusedRetries += 1;
  await settle(run);
}
