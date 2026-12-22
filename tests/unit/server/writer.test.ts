// Rules: every change the tree writer makes is a tree change, so it raises the seq, is listed
// by changes and is told to onChange with the device of the op that made it; and the writer
// refuses a path outside the library instead of writing it; and a write that names the bytes it
// was based on is refused, writing nothing, when the file holds anything else by then.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { openTree } from '../../../server/tree.ts';
import { asDevice, treeWriter } from '../../../server/writer.ts';
import { StaleWrite } from '../../../src/hoard/writer.ts';
import { captureLog, tempHoard } from './hoard.ts';

async function opened(t: Parameters<typeof tempHoard>[0]) {
  const h = tempHoard(t);
  const devices: (string | undefined)[] = [];
  const tree = await openTree({ repo: h.repo, library: h.library, state: h.state, log: captureLog().log, onChange: (d) => devices.push(d) });
  const dir = path.join(h.repo, h.library);
  return { tree, dir, devices, writer: treeWriter(dir, tree), at: (rel: string) => path.join(dir, ...rel.split('/')) };
}

test('a write, an overwrite, a move and a remove each raise the seq and reach the disk', async (t) => {
  const { tree, writer, at } = await opened(t);
  const seq0 = tree.currentSeq();
  await writer.write(at('.neo/marks/wiki/A.html.json'), '{"v":1}');
  await writer.write(at('.neo/marks/wiki/A.html.json'), '{"v":2}');
  await writer.move(at('.neo/marks/wiki/A.html.json'), at('.neo/marks/wiki/B.html.json'));
  assert.equal(readFileSync(at('.neo/marks/wiki/B.html.json'), 'utf8'), '{"v":2}');
  await writer.remove(at('.neo/marks/wiki/B.html.json'));
  assert.equal(existsSync(at('.neo/marks/wiki/B.html.json')), false);
  assert.equal(tree.currentSeq(), seq0 + 4);
  assert.deepEqual(tree.changes(seq0, 50).changes, [
    { path: '.neo/marks/wiki/A.html.json', version: null },
    { path: '.neo/marks/wiki/B.html.json', version: null },
  ]);
});

test('removing a file that is not there changes nothing', async (t) => {
  const { tree, writer, at } = await opened(t);
  const seq0 = tree.currentSeq();
  await writer.remove(at('.neo/pages/rename.json'));
  assert.equal(tree.currentSeq(), seq0);
});

test('each change names the device of the op that made it, and the server when none did', async (t) => {
  const { writer, at, devices } = await opened(t);
  await asDevice('laptop', () => writer.write(at('wiki/A.html'), 'a'));
  await writer.write(at('wiki/B.html'), 'b');
  assert.deepEqual(devices, ['laptop', 'server']);
});

test('a path outside the library is refused and nothing is written', async (t) => {
  const { tree, writer, dir } = await opened(t);
  const seq0 = tree.currentSeq();
  await assert.rejects(writer.write(path.join(dir, '..', 'outside.txt'), 'x'), /not inside the library/);
  assert.equal(existsSync(path.join(dir, '..', 'outside.txt')), false);
  assert.equal(tree.currentSeq(), seq0);
});

test('a write based on bytes that are no longer the file\'s is refused as stale, and the newer file stays', async (t) => {
  const { tree, writer, at } = await opened(t);
  await writer.write(at('wiki/A.html'), 'v1');
  await tree.put('wiki/A.html', Buffer.from('v2 from a device'), { ifMatch: tree.version('wiki/A.html')! });
  const seq = tree.currentSeq();
  await assert.rejects(writer.write(at('wiki/A.html'), 'v1 edited', 'v1'), StaleWrite);
  assert.equal(readFileSync(at('wiki/A.html'), 'utf8'), 'v2 from a device');
  assert.equal(tree.currentSeq(), seq);
  await writer.write(at('wiki/A.html'), 'v2 edited', 'v2 from a device');
  assert.equal(readFileSync(at('wiki/A.html'), 'utf8'), 'v2 edited');
});

test('a write based on no file is refused as stale once a device has made the file', async (t) => {
  const { tree, writer, at } = await opened(t);
  await tree.put('wiki/New.html', Buffer.from('made by a device'), { ifNoneMatch: '*' });
  await assert.rejects(writer.write(at('wiki/New.html'), 'mine', null), StaleWrite);
  assert.equal(readFileSync(at('wiki/New.html'), 'utf8'), 'made by a device');
});
