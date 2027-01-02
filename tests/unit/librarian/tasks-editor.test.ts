// Rule: whatever Enter in the note editor leaves in a task list, the tasks are read as the
// person meant them: each with an ID of its own, and no tail lost to an empty line.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { insertText, splitBlock } from '../../../src/note-editor/edits.ts';
import { parseModel } from '../../../src/note-editor/model.ts';
import { applyChanges } from '../../../src/note-editor/patch.ts';
import { BOX, TICKED, backlog, li, parent, tasksVault } from './tasks-support.ts';

/** The note after Enter at the | in it, then `typed` typed there. */
function enter(marked: string, typed = ''): string {
  const at = marked.indexOf('|');
  const source = marked.slice(0, at) + marked.slice(at + 1);
  const split = splitBlock(parseModel(source), at);
  const after = applyChanges(source, split.changes);
  return typed ? applyChanges(after, insertText(parseModel(after), split.cursor, split.cursor, typed).changes) : after;
}

const TAIL = 'family due:2027-03-09 aaaa1';
const ONE = backlog({ New: [li('Call the vet', TAIL)] });

/** The tasks listed, each as its words and tail, and the note once something is written to it. */
function read(t: Parameters<typeof tasksVault>[0], note: string) {
  const v = tasksVault(t, note);
  const listed = JSON.parse(v.run('list', '--json').out).tasks;
  assert.equal(v.tasks(), note, 'listing writes nothing');
  const added = v.run('add', 'Something else');
  assert.equal(added.code, 0, added.out + added.err);
  const written = JSON.parse(v.run('list', '--json').out).tasks.filter((x: { words: string }) => x.words !== 'Something else');
  assert.deepEqual(written.map((x: { id: string }) => x.id), listed.map((x: { id: string }) => x.id), 'the IDs listed are the IDs written');
  assert.equal(new Set(listed.map((x: { id: string }) => x.id)).size, listed.length, 'no ID twice');
  const tasks = listed.map((x: { words: string; due: string | null; roles: string[] }) => [x.words, x.due, x.roles.join()]);
  return { tasks, v, ids: listed.map((x: { id: string }) => x.id) };
}

test('Enter at the end of a task starts a second one, which gets its own ID', (t) => {
  const note = enter(ONE.replace('</code></li>', '</code>|</li>'), 'Buy hay');
  assert.match(note, new RegExp(`aaaa1</code></li>\\n${BOX} Buy hay</li>|<li>${BOX} Buy hay</li>`));
  const got = read(t, note);
  assert.deepEqual(got.tasks, [['Call the vet', '2027-03-09', 'family'], ['Buy hay', null, '']]);
  assert.equal(got.ids[0], 'aaaa1');
});

test('the empty line Enter leaves is no task, before or after', (t) => {
  for (const at of [`${BOX} |Call`, '</code>|</li>']) {
    const note = enter(ONE.replace(at.replace('|', ''), at));
    assert.ok(note.includes(`<li>${BOX} </li>`), note);
    const got = read(t, note);
    assert.deepEqual(got.tasks, [['Call the vet', '2027-03-09', 'family']]);
    assert.ok(got.v.tasks().includes(`<li>${BOX} </li>`), 'left as it is');
  }
});

test('a tail Enter split off goes back to its words', (t) => {
  for (const box of [BOX, TICKED]) {
    const note = enter(ONE.replace(BOX, box).replace('vet <code>', 'vet |<code>'));
    assert.match(note, new RegExp(`Call the vet </li>\\n<li>${BOX} <code>`), note);
    const v = tasksVault(t, note);
    assert.equal(v.run('set', 'aaaa1', '--planned', 'today').code, 0);
    assert.equal(v.tasks(), ONE.replace(BOX, box).replace('due:', 'planned:2027-03-05 due:'));
  }
});

test('a tail split off a parent goes back, and what hung under it stays under it', (t) => {
  const was = backlog({ New: parent('Build the shed', 'bbbb1', [li('Pour the slab', 'bbbb2')]) });
  const note = enter(was.replace('shed <code>', 'shed |<code>'));
  assert.match(note, new RegExp(`shed </li>\\n<li>${BOX} <code>bbbb1</code>\\n<ul>`), note);
  const v = tasksVault(t, note);
  assert.equal(v.run('set', 'bbbb1', '--due', 'today').code, 0);
  assert.equal(v.tasks(), was.replace('<code>bbbb1', '<code>due:2027-03-05 bbbb1'));
});

test('Enter between the words leaves the ID with the words that kept it, and the others get one', (t) => {
  const got = read(t, enter(ONE.replace('Call the', 'Call| the')));
  assert.deepEqual(got.tasks, [['Call', null, ''], ['the vet', '2027-03-09', 'family']]);
  assert.equal(got.ids[1], 'aaaa1');
});

test('a second open task with an ID already used gets a fresh one', (t) => {
  const note = backlog({
    New: [li('Feed the hens', 'due:2027-03-09 aaaa1'), li('Feed the ducks', 'due:2027-03-09 aaaa1'), li('New jam', 'cccc1')],
    Hands: [li('Old jam', 'done:2027-03-01 cccc1', TICKED), li('Older jam', 'done:2027-02-01 cccc1', TICKED)],
  });
  const got = read(t, note);
  assert.deepEqual(got.tasks.map((x: string[]) => x[0]), ['Feed the hens', 'Feed the ducks', 'New jam']);
  assert.equal(got.ids[0], 'aaaa1');
  assert.notEqual(got.ids[1], 'aaaa1');
  assert.notEqual(got.ids[2], 'cccc1');
  // the ticked ones are history, and the first of them keeps the ID
  assert.match(got.v.tasks(), /Old jam <code>done:2027-03-01 cccc1</);
});

test('a task split inside an item written as a paragraph is still read, and can be ticked', (t) => {
  const note = enter(backlog({ New: [`<li><p>${BOX} Alert bracelet</p></li>`] }).replace('Alert bracelet', 'Alert| bracelet'));
  assert.match(note, /<li><p><input type="checkbox"> Alert<\/p>\n<p> bracelet<\/p><\/li>/, note);
  const v = tasksVault(t, note);
  assert.equal(v.run('done', 'alert bracelet').code, 0);
  assert.match(v.tasks(), /<li><p><input type="checkbox" checked> Alert<\/p>\n<p> bracelet <code>done:2027-03-05 \w{5}<\/code><\/p><\/li>/);
});

test('a new tail goes inside the paragraph of an item written as one', (t) => {
  const v = tasksVault(t, backlog({ New: [
    `<li><p>${BOX} Feed the hens </p></li>`, `<li><p>${BOX} Mend the run</p>`, '</li>',
    `<li><p>${BOX} Build the coop</p>`, '<ul>', `<li>${BOX} Buy wire<p></p></li>`, '</ul></li>',
  ] }));
  assert.equal(v.run('add', 'Something else').code, 0);
  const written = v.tasks().replace(/<code>\w{5}<\/code>/g, '<code>ID</code>');
  for (const line of [
    `<li><p>${BOX} Feed the hens <code>ID</code> </p></li>`,
    `<li><p>${BOX} Mend the run <code>ID</code></p>\n</li>`,
    `<li><p>${BOX} Build the coop <code>ID</code></p>\n<ul>`,
    // its paragraph is not what it opens with, so the words are the item's own
    `<li>${BOX} Buy wire<p></p> <code>ID</code></li>`,
  ]) assert.ok(written.includes(line), `${line}\n${written}`);
});

test('a tail split off an item written as a paragraph goes back inside it', (t) => {
  const v = tasksVault(t, backlog({ New: [`<li><p>${BOX} Call the vet </p></li>`, `<li>${BOX} <code>aaaa1</code></li>`] }));
  assert.equal(v.run('set', 'aaaa1', '--due', 'today').code, 0);
  assert.equal(v.tasks(), backlog({ New: [`<li><p>${BOX} Call the vet <code>due:2027-03-05 aaaa1</code></p></li>`] }));
});
