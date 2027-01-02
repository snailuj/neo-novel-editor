// `npm run devices`: on the computer itself, the codes that add a device, the devices added and
// their removal. Being able to write in the state folder is what allows it.
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { CODE_MINUTES, openCodes } from './codes.ts';
import { openFiles, type Files } from './files.ts';

const USAGE = `npm run devices -- <command> --state <folder>
  add           a code that adds a phone or a browser with a passkey
  add --app     a code that adds the desktop app
  list          the devices added
  remove <name or id>`;

type Say = (line: string) => void;

const time = (iso: string | undefined) => (iso === undefined ? 'never' : `${iso.slice(0, 16).replace('T', ' ')} UTC`);

async function add(files: Files, app: boolean, say: Say): Promise<number> {
  const code = await openCodes(files).make(app ? 'app' : 'passkey');
  say(code);
  say(`Type it ${app ? 'in the desktop app' : 'on the new device'} within ${CODE_MINUTES} minutes. It adds one device.`);
  return 0;
}

async function list(files: Files, say: Say): Promise<number> {
  const { devices, unreadable } = await files.devices();
  for (const d of devices.sort((a, b) => a.addedAt.localeCompare(b.addedAt))) {
    // an app is never checked
    const checked = await files.used(d.id).then((u) => time(u?.checkedAt), () => 'cannot be read');
    const from = d.addedBy ? `  added from ${d.addedBy.name}` : '';
    say(`${d.id}  ${d.name}  ${d.kind}  added ${time(d.addedAt)}  last check ${checked}${from}`);
  }
  for (const id of unreadable) say(`${id}  its file cannot be read, so it signs in nowhere`);
  if (devices.length + unreadable.length === 0) say('No device is added.');
  return 0;
}

async function remove(files: Files, which: string | undefined, say: Say): Promise<number> {
  if (which === undefined) {
    say('Say which: remove <name or id>.');
    return 1;
  }
  const { devices, unreadable } = await files.devices();
  const byId = [...devices.map((d) => d.id), ...unreadable].filter((id) => id === which);
  const ids = byId.length > 0 ? byId : devices.filter((d) => d.name === which).map((d) => d.id);
  if (ids.length !== 1) {
    say(ids.length === 0 ? `No device is called ${JSON.stringify(which)}.` : `${ids.length} devices are called ${JSON.stringify(which)}. Remove one by its id: ${ids.join(', ')}`);
    return 1;
  }
  await files.removeDevice(ids[0]!);
  say(`Removed ${ids[0]}. It is signed out.`);
  return 0;
}

/** The exit code. `say` writes a line to the terminal. */
export async function runDevices(argv: readonly string[], env: Record<string, string | undefined>, say: Say): Promise<number> {
  const { values, positionals } = parseArgs({ args: [...argv], options: { state: { type: 'string' }, app: { type: 'boolean' } }, allowPositionals: true });
  const [command, which] = positionals;
  const commands: Record<string, (files: Files) => Promise<number>> = {
    add: (files) => add(files, values.app === true, say),
    list: (files) => list(files, say),
    remove: (files) => remove(files, which, say),
  };
  const run = Object.hasOwn(commands, command ?? '') ? commands[command!] : undefined;
  if (!run) {
    say(USAGE);
    return 1;
  }
  const given = values.state || env.NEO_SERVER_STATE;
  if (!given) {
    say('Give the server\'s state folder with --state or NEO_SERVER_STATE.');
    return 1;
  }
  const state = path.resolve(given);
  // not made here: a mistyped folder would take a code the server never sees
  if (!(await stat(state).then((s) => s.isDirectory(), () => false))) {
    say(`There is no state folder at ${state}. Start the server once with it, or check the path.`);
    return 1;
  }
  return run(await openFiles(state, () => {}));
}
