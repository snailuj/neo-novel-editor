// A page renamed by hand in its case alone (wiki/a.html to wiki/A.html), then cycles: what the
// clients see, what git holds, and what happens to an edit from a second clone, which still
// has the old name where git did not notice the rename.
// node case-rename.ts <checkout>
import { execFileSync } from 'node:child_process';
import { renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { git, NEW, World } from './common.ts';

const [OLD, NEW_NAME] = ['wiki/a.html', 'wiki/A.html'];
const w = new World();
await w.open();
const [client, watcher] = w.clients as [typeof w.clients[0], typeof w.clients[0]];
const failures: string[] = [];
const seen: Record<string, unknown> = {};
const names = (repo: string) => git(repo, 'ls-files', 'library/wiki').split('\n').filter((p: string) => /\/a\.html$/i.test(p)).map((p: string) => p.slice('library/'.length));
const live = () => [...watcher.mirror.keys()].filter((p) => p.toLowerCase() === OLD).sort();
const get = async (p: string) => { const r = await client.api.get(p); return `${r.status} ${r.status === 200 ? r.body : r.json.code}`; };
const look = async (when: string) => {
  await w.follow(watcher);
  seen[when] = { onDisk: w.files().filter((p) => p.toLowerCase() === OLD), clientsAreTold: live(), gitHolds: names(w.hoard.repo) };
};
const cycle = async () => { const s = await w.library.sync.runOnce(); if (s.state !== 'ok') failures.push(`a cycle ended ${s.state}: ${s.message}`); };
const settled = async (when: string, name: string, text: string) => {
  const [told, wrong, body] = [live(), await w.differs(watcher), await get(name)];
  if (told.length !== 1 || wrong) failures.push(`${when}, clients are told of ${told.join(' and ') || 'no page'}. ${wrong}`);
  if (body !== `200 ${text}`) failures.push(`${when}, ${name} reads ${body}, not ${text}`);
};

const made = await client.api.put(OLD, 'one', NEW);
await cycle();
await look('before the rename');
renameSync(w.at(OLD), w.at(NEW_NAME));
seen['the old name, read before any cycle'] = await get(OLD);
await cycle();
await look('after one cycle');
await settled('after one cycle', NEW_NAME, 'one');
seen['the old name, read after the cycle'] = await get(OLD);
const late = await client.api.put(OLD, 'late', { 'If-Match': made.json.version });
seen['a late save under the old name'] = `${late.status} ${late.json.code ?? ''}`;
await settled('after a late save under the old name', NEW_NAME, 'one');
const saved = await client.api.put(NEW_NAME, 'two', { 'If-Match': made.json.version });
if (saved.status !== 200) failures.push(`a save under the new name was answered ${saved.status} ${saved.json.code}`);
await cycle();
await look('after a save under the new name and a cycle');
await settled('after a save under the new name and a cycle', NEW_NAME, 'two');

const other = w.hoard.other;
git(other, 'pull', '-q', '--rebase', 'origin', 'main');
const [theirName] = names(other);
seen['the name in a second clone'] = names(other);
writeFileSync(path.join(other, 'library', ...theirName.split('/')), 'three');
execFileSync('git', ['commit', '-qam', 'from the second clone'], { cwd: other });
git(other, 'push', '-q', 'origin', 'main');
await cycle();
await look('after an edit from a second clone and one cycle');
seen['clients differ from the disk then'] = (await w.differs(watcher)) || 'nowhere';
await cycle();
await look('after one more cycle');
const [final] = w.files().filter((p) => p.toLowerCase() === OLD);
await settled('after one more cycle', final!, 'three');

await w.stop();
await w.cleanUp();
console.log(JSON.stringify({ check: 'case-rename', platform: process.platform, node: process.version, seen, failures }, null, 2));
process.exit(failures.length ? 1 : 0);
