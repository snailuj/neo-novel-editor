// The composite step about the server's state folder: an open or a rename in it fails for one
// device's send and goes on failing into the idle commit that follows, and then the other
// device saves as usual. The server must still answer: a step ahead in its queue that throws
// must not leave it holding every read.
import { PATHS } from './content.ts';
import { change, detail, fileOf, runTick, say, viaStore, type Run } from './run.ts';
import { rest, settle } from './settle.ts';
import { endStuck } from './steps-git.ts';
import { orDie } from './watchdog.ts';

export interface StateStep {
  op?: 'open' | 'rename';
  under?: 'state' | 'saves';
  code?: 'ENOSPC' | 'EPERM';
  /** Which of the calls aimed at is struck: a send renames the marker, state.json and the save record. */
  after?: number;
}

/** The page the save after the failure goes to. */
const LATER = 'wiki/Harbour.html';
/** Far longer than the requests it covers take. */
const ANSWER_MS = 30_000;

function chooseFault(run: Run, o: StateStep) {
  const op = o.op ?? run.rng.pick(['open', 'rename'] as const);
  const code = o.code ?? run.rng.pick(['ENOSPC', 'EPERM'] as const);
  const under = o.under ?? run.rng.weighted({ saves: 70, state: 30 });
  const after = o.after ?? (under === 'state' ? run.rng.int(3) : 0);
  // enough tries for the send, the device's second go in the same tick and the step ahead of the
  // commit; the server tries a rename refused EPERM eight times
  const times = op === 'rename' && code === 'EPERM' ? 24 : 3;
  return { mode: 'fail', op, under, code, after, times } as const;
}

export async function stepStateDisk(run: Run, o: StateStep = {}): Promise<void> {
  const { A, B } = run.world.devices;
  const [first, second] = run.rng.chance(0.5) ? [A, B] : [B, A];
  const fault = chooseFault(run, o);
  const path = run.rng.pick(PATHS);
  await endStuck(run);
  say(run, `the server cannot ${fault.op} under ${fault.under} (${fault.code}), call ${fault.after} of ${first.name}'s send of ${path}; its idle commit runs`);
  await rest(run);
  await viaStore(run, first, path);
  run.world.armDisk(fault);
  await runTick(run, first, false);
  await run.world.idle();
  run.world.armDisk(null);
  run.events.stateFaults += 1;
  await orDie(`the server, after step ${run.steps.length}`, ANSWER_MS, async () => {
    await run.world.serverFiles();
    say(run, `${second.name} saves ${LATER} as usual`);
    second.link.online = true;
    // on the current version, so this is a save and no merge
    await runTick(run, second, true);
    await second.sync.write([''], () => {
      detail(run, change(run, fileOf(second, LATER), LATER, second.name, (before, mint) => {
        const word = mint();
        return { name: 'add a paragraph', after: `${before ?? ''}<p>${word}</p>` };
      }));
    });
    await runTick(run, second, true);
    await settle(run);
  });
  // the commit's own line about the injected failure answers no send
  run.world.tally.serverFailed = 0;
}
