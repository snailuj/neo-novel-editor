// The composite steps about file sends: two devices changing the same block.
import { editUnit, PATHS, unitCount, type ClashHow } from './content.ts';
import { change, detail, fileOf, readText, runTick, say, viaStore, type Run } from './run.ts';
import { rest, settle } from './settle.ts';

const HOWS: [ClashHow, ClashHow][] = [
  ['append', 'append'], ['append', 'append'], ['append', 'append'], ['append', 'delete'], ['delete', 'append'],
];

/**
 * Both devices, holding the same copy, go offline and each changes the same block (line, key)
 * of the same file; then one sends, and a settle follows.
 */
export async function stepClash(run: Run, path: string = run.rng.pick(PATHS), hows = run.rng.pick(HOWS)): Promise<void> {
  const { A, B } = run.world.devices;
  say(run, `same-block clash on ${path}`);
  await rest(run);
  if (readText(fileOf(A, path)) === null) {
    await viaStore(run, A, path);
    await rest(run);
  }
  A.link.online = false;
  B.link.online = false;
  const units = unitCount(path, readText(fileOf(A, path)) ?? '');
  const at = run.rng.int(units || 1);
  const made: string[] = [];
  for (const [d, how] of [[A, hows[0]], [B, hows[1]]] as const) {
    await d.sync.write([''], () => {
      made.push(`${d.name}: ${change(run, fileOf(d, path), path, d.name, (before, mint) => editUnit(run.rng, path, before ?? '', at, how, mint))}`);
    });
  }
  detail(run, made.join(', '));
  run.events.clashSteps += 1;
  const first = run.rng.pick([A, B]);
  first.link.online = true;
  await runTick(run, first, true);
  await settle(run);
}
