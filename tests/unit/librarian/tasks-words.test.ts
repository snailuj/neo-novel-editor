// Rule: a word a person wrote as code at the end of a line reads as a tail by the format, and
// still no command takes it away; only lines that are tasks are moved, copied or filed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BOX, TICKED, backlog, doneNote, li, parent, tasksVault } from './tasks-support.ts';

test('a note line that ends in a code word, alike in both notes, is left in both', (t) => {
  const note = '<li>Run <code>parse</code></li>';
  const tasks = backlog({ New: parent('Mend the reader', 'aaaa1', [note]) });
  const done = doneNote({ Done: parent('Mend the writer', 'done:2027-03-01 cccc1', [note], TICKED) });
  const v = tasksVault(t, tasks, done);
  assert.equal(v.run('list').code, 0);
  assert.deepEqual([v.tasks(), v.done()], [tasks, done]);
});

test('two tasks ending in the same code word both keep it', (t) => {
  const was = backlog({ New: [li('Fix the <code>parse</code>'), li('Test the <code>parse</code>')] });
  const v = tasksVault(t, was);
  assert.equal(v.run('add', 'Buy twine').code, 0);
  // by the format the code word is the tail, so it is no word to name the task by
  assert.equal(v.run('done', 'test').code, 0);
  assert.equal(v.tasks().split('parse</code>').length - 1, 2, v.tasks());
});

test('every ID made holds a digit, so it is never taken for a word', (t) => {
  const v = tasksVault(t, backlog({ New: Array.from({ length: 300 }, (_, i) => li(`Errand number ${i}`)) }));
  assert.equal(v.run('add', 'Buy twine').code, 0);
  const ids = [...v.tasks().matchAll(/(\w{5})<\/code>/g)].map((m) => m[1]!);
  assert.equal(new Set(ids).size, 301);
  assert.deepEqual(ids.filter((id) => !/\d/.test(id)), []);
});

test('a ticked task under a plain bullet is a main task, and is filed', (t) => {
  const v = tasksVault(t, backlog({ Hands: parent('', '', [li('Oil the gate', 'done:2027-03-01 aaaa1', TICKED)]).map((l) => l.replace(`${BOX} `, 'Garden')) }));
  assert.equal(v.run('file').out, 'aaaa1 filed: Oil the gate\n');
  assert.equal(v.tasks(), backlog({ Hands: ['<li>Garden</li>'] }));
  assert.match(v.done(), /aaaa1/);
});

test('adding the words of a task on a line that cannot be read says so, and adds nothing', (t) => {
  const was = backlog({ New: [`${li('Buy twine')}${li('Buy rope', 'aaaa2')}`] });
  const v = tasksVault(t, was);
  const got = v.run('add', 'Buy twine');
  assert.equal(got.code, 1, got.out);
  assert.match(got.out, /"Buy twine".*cannot be read/);
  assert.equal(v.run('add', 'Buy rope').code, 0);
  assert.equal(v.tasks(), was);
});
