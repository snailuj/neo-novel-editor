// A made-up vault with a history of its own, for the specs of what changed lately: each note is
// committed by the writer or the librarian as many days ago as it says, though every file is new.
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { note, vaultProfile } from './notes-vault.mjs';
import { withoutHooks } from './without-hooks.mjs';

const EMAIL = { writer: 'wren@example.invalid', librarian: 'librarian@neo-hoard.invalid' };
const DAY = 86_400_000;

/** Newest first, as the front page lists them: a note, how many days ago it last changed, and by whom. */
export const DATED = [
  ['lore/Coast/Tide tables.html', 1], ['writing/Low Water/The chain goes up.html', 2], ['inbox/Low tide, Thursday.html', 3],
  ['lore/Coast/Bell signals.html', 4, 'librarian'], ['projects/Ferry timetable.html', 5], ['sources/How tide clocks work.html', 6],
  ['lore/Town/Chandlers’ Row.html', 7], ['inbox/Names for the ferry.html', 8], ['lore/Coast/Harbour.html', 9, 'librarian'],
  ['writing/Fog on the slipway.html', 10], ['lore/Kraken bones.html', 11], ['lore/Coast/Gull Rock.html', 400],
];
export const titleOf = (id) => path.basename(id, '.html');

/** The note committed at `when`, a time, as `by`. */
export async function commitNote(library, id, when, by = 'writer', body = `<p>The harbour, ${when}.</p>`, email = EMAIL[by]) {
  const file = path.join(library, id);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, note(titleOf(id), body));
  const date = new Date(when).toISOString();
  const git = (...args) => execFileSync('git', ['-c', 'user.name=x', '-c', `user.email=${email}`, ...args], { cwd: library, env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
  git('add', '--', id);
  git('commit', '-q', '-m', 'A change', '--', id);
}

/** A profile whose library holds `dated` and keeps a history. */
export async function datedProfile(dated = DATED) {
  const made = await vaultProfile({});
  execFileSync('git', ['init', '-q', '-b', 'main', made.library]);
  withoutHooks(made.library);
  // the writer's own, for what the app commits as they work
  for (const [key, value] of [['user.name', 'Wren'], ['user.email', EMAIL.writer]]) execFileSync('git', ['-C', made.library, 'config', key, value]);
  await dated.toReversed().reduce((before, [id, days, by]) => before.then(() => commitNote(made.library, id, Date.now() - days * DAY, by)), Promise.resolve());
  return made;
}
