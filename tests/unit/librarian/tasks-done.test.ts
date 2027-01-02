// Rule: `tasks done` ticks and dates exactly the tasks meant, or changes nothing and says
// which it could have meant; `tasks undo` opens one again, back under New once filed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BOX, TICKED, backlog, doneNote, li, parent, tasksVault } from './tasks-support.ts';

const SHED = parent('Build the shed', 'bbbb1', [
  li('Pour the slab', 'maker bbbb2'), '<li>Timber is at the yard</li>', li('Order the roof', 'done:2027-03-01 bbbb3', TICKED),
  ...parent('Hang the door', 'bbbb4', [li('Buy hinges', 'bbbb5')]),
]);
const TASKS = backlog({
  New: [li('Call the vet about Fern', 'family added:2027-03-01 due:2027-03-09 aaaa1'), li('Call the plumber', 'added:2027-03-02 aaaa2')],
  Hands: SHED,
});
const DONE = doneNote({
  Done: [li('Paint the fence', 'done:2027-03-03 cccc1', TICKED)], Retired: [li('Learn the oboe', 'retired:2027-03-03 dddd1')],
});

const VET = li('Call the vet about Fern', 'family added:2027-03-01 due:2027-03-09 aaaa1');
const VET_DONE = li('Call the vet about Fern', 'family added:2027-03-01 due:2027-03-09 done:2027-03-05 aaaa1', TICKED);

test('a task is ticked and dated by its ID, and no other byte changes', (t) => {
  const v = tasksVault(t, TASKS, DONE);
  const got = v.run('done', 'aaaa1');
  assert.deepEqual([got.code, got.out], [0, 'aaaa1 done: Call the vet about Fern\n']);
  assert.equal(v.tasks(), TASKS.replace(VET, VET_DONE));
  assert.equal(v.done(), DONE);
});

test('words name the one open task that holds them all, quoted or not', (t) => {
  for (const argv of [['VET', 'fern'], ['fern vet'], ['Fern']]) {
    const v = tasksVault(t, TASKS, DONE);
    assert.equal(v.run('done', ...argv, '--on', '2027-03-05').code, 0, argv.join(' '));
    assert.equal(v.tasks(), TASKS.replace(VET, VET_DONE), argv.join(' '));
  }
});

test('words that name two tasks, or none, change nothing', (t) => {
  const v = tasksVault(t, TASKS, DONE);
  const two = v.run('done', 'call');
  assert.equal(two.code, 1);
  assert.equal(two.out, '"call" matches 2 open tasks; nothing changed:\naaaa1 Call the vet about Fern\naaaa2 Call the plumber\n');
  for (const words of ['ve', 'vet tomorrow', 'zz9zz']) {
    const got = v.run('done', words);
    assert.deepEqual([got.code, got.out], [1, `No open task matches "${words}".\n`], words);
  }
  // plain words are one name, though each of these names a task of its own
  assert.deepEqual([v.run('done', 'fern', 'plumber').out], ['No open task matches "fern plumber".\n']);
  assert.equal(v.tasks(), TASKS);
});

test('tasks typed with no ID are listed with the ID the next command takes', (t) => {
  const was = backlog({ New: [li('Call the vet'), li('Call the plumber')] });
  const v = tasksVault(t, was);
  const got = v.run('done', 'call', '--json');
  assert.equal(got.code, 1);
  assert.equal(v.tasks(), was);
  const id = JSON.parse(got.out).matches[1].id;
  assert.equal(v.run('done', id).out, `${id} done: Call the plumber\nGave 2 tasks an ID.\n`);
});

test('a task done already is said to be, filed or not, and a retired one refused', (t) => {
  const v = tasksVault(t, TASKS, DONE);
  for (const which of ['bbbb3', 'cccc1', 'paint fence']) {
    const got = v.run('done', which);
    assert.equal(got.code, 0, which);
    assert.match(got.out, /^\w{5} already done: /);
  }
  for (const which of ['dddd1', 'oboe']) {
    const got = v.run('done', which);
    assert.deepEqual([got.code, got.out], [1, 'dddd1 is retired; `tasks undo dddd1` opens it again.\n'], which);
  }
  assert.deepEqual([v.tasks(), v.done()], [TASKS, DONE]);
  v.run('done', 'aaaa1');
  const once = v.tasks();
  v.at('2027-03-20T00:00:00Z');
  assert.deepEqual([v.run('done', 'aaaa1').code, v.tasks()], [0, once]);
});

test('several IDs are all done, or none of them', (t) => {
  const v = tasksVault(t, TASKS, DONE);
  const got = v.run('done', 'aaaa1', 'call the moon');
  assert.equal(got.code, 1);
  assert.equal(v.tasks(), TASKS);
  assert.equal(v.run('done', 'aaaa1', 'aaaa2').code, 0);
  assert.match(v.tasks(), /done:2027-03-05 aaaa1[\s\S]*done:2027-03-05 aaaa2/);
});

test('a parent with open sub-tasks is ticked only with --all, and they with it', (t) => {
  const v = tasksVault(t, TASKS, DONE);
  const got = v.run('done', 'bbbb1');
  assert.equal(got.code, 1);
  assert.equal(got.out, 'bbbb1 has 3 open sub-tasks; nothing changed. --all ticks them too:\nbbbb2 Pour the slab\nbbbb4 Hang the door\nbbbb5 Buy hinges\n');
  assert.equal(v.tasks(), TASKS);
  assert.equal(v.run('done', 'bbbb1', '--all', '--on', '2027-03-04').code, 0);
  const want = TASKS.replace(`${BOX} Build the shed <code>`, `${TICKED} Build the shed <code>done:2027-03-04 `)
    .replace(`${BOX} Pour the slab <code>maker `, `${TICKED} Pour the slab <code>maker done:2027-03-04 `)
    .replace(`${BOX} Hang the door <code>`, `${TICKED} Hang the door <code>done:2027-03-04 `)
    .replace(`${BOX} Buy hinges <code>`, `${TICKED} Buy hinges <code>done:2027-03-04 `);
  assert.equal(v.tasks(), want);
});

test('a ticked box is written however the tag stood, and the line ends stay', (t) => {
  const was = '<!doctype html>\r\n<body>\r\n<h2>New</h2>\r\n<ul>\r\n<li><p><input  type="checkbox" /> Mend <em>the</em> net <code>eeee1</code></p></li>\r\n</ul>\r\n</body>\r\n';
  const v = tasksVault(t, was);
  assert.equal(v.run('done', 'eeee1').code, 0);
  assert.equal(v.tasks(), was.replace('type="checkbox" />', 'type="checkbox" checked />').replace('<code>eeee1', '<code>done:2027-03-05 eeee1'));
  assert.equal(v.run('undo', 'eeee1').code, 0);
  assert.equal(v.tasks(), was);
});

test('a line that cannot be read is not written to', (t) => {
  const was = backlog({ New: [`${li('One', 'eeee1')}${li('Two', 'eeee2')}`, li('Three', 'eeee3')] });
  const v = tasksVault(t, was);
  const got = v.run('done', 'eeee1');
  assert.equal(got.code, 1);
  assert.match(got.out, /"One".*cannot be read/);
  assert.match(got.err, /projects\/Task Backlog\.html: \d+ line\(s\) under its headings not understood/);
  assert.equal(v.tasks(), was);
  assert.equal(v.run('done', 'eeee3').code, 0);
});

test('undo unticks a task and takes its date off', (t) => {
  const v = tasksVault(t, TASKS, DONE);
  const got = v.run('undo', 'bbbb3');
  assert.deepEqual([got.code, got.out], [0, 'bbbb3 open again: Order the roof\n']);
  assert.equal(v.tasks(), TASKS.replace(li('Order the roof', 'done:2027-03-01 bbbb3', TICKED), li('Order the roof', 'bbbb3')));
  assert.equal(v.run('undo', 'bbbb3').out, 'bbbb3 already open: Order the roof\n');
});

test('undo brings a filed or retired task back under New, with what hangs under it', (t) => {
  const filed = parent('Sow the beans', 'cccc2', [li('Soak them', 'done:2027-03-01 cccc3', TICKED)], TICKED);
  const done = doneNote({ Done: filed, Retired: [li('Learn the oboe', 'writer retired:2027-03-03 dddd1')] });
  const v = tasksVault(t, TASKS, done);
  assert.equal(v.run('undo', 'cccc2').code, 0);
  assert.equal(v.run('undo', 'dddd1').code, 0);
  const back = [...parent('Sow the beans', 'cccc2', [li('Soak them', 'done:2027-03-01 cccc3', TICKED)]), li('Learn the oboe', 'writer dddd1')];
  assert.equal(v.tasks(), TASKS.replace('aaaa2</code></li>\n', `aaaa2</code></li>\n${back.join('\n')}\n`));
  assert.equal(v.done(), doneNote());
});

test('undo of a sub-task in a filed parent brings that one back, and the parent closes up', (t) => {
  const done = doneNote({ Done: parent('Sow the beans', 'done:2027-03-02 cccc2', [li('Soak them', 'done:2027-03-01 cccc3', TICKED)], TICKED) });
  const v = tasksVault(t, backlog(), done);
  assert.equal(v.run('undo', 'cccc3').code, 0);
  assert.equal(v.tasks(), backlog({ New: [li('Soak them', 'cccc3')] }));
  assert.equal(v.done(), doneNote({ Done: [li('Sow the beans', 'done:2027-03-02 cccc2', TICKED)] }));
});

test('undo of an ID no task has says so', (t) => {
  const v = tasksVault(t, TASKS, DONE);
  const got = v.run('undo', 'zz9zz');
  assert.deepEqual([got.code, got.out], [1, 'No task has the ID zz9zz.\n']);
});

const MILK = backlog({ New: [li('Buy milk', 'aaaa1'), li('Buy milk powder', 'aaaa2')] });

test('words that are the whole of a task mean that task alone, so asking twice ticks nothing else', (t) => {
  const v = tasksVault(t, MILK);
  assert.equal(v.run('done', 'buy', 'milk').out, 'aaaa1 done: Buy milk\n');
  const after = v.tasks();
  for (const words of ['buy milk', '  BUY   Milk ']) {
    const got = v.run('done', words);
    assert.deepEqual([got.code, got.out], [0, 'aaaa1 already done: Buy milk\n'], words);
  }
  assert.equal(v.tasks(), after);
  // a part of the words still means the open task that holds it
  assert.equal(v.run('done', 'milk').out, 'aaaa2 done: Buy milk powder\n');
});

test('the whole words of a filed task name it over a longer open one, and two alike are asked about', (t) => {
  const filed = doneNote({ Done: [li('Buy milk', 'done:2027-03-03 cccc1', TICKED)] });
  const longer = backlog({ New: [li('Buy milk powder', 'aaaa2')] });
  const v = tasksVault(t, longer, filed);
  assert.equal(v.run('done', 'buy milk').out, 'cccc1 already done: Buy milk\n');
  assert.deepEqual([v.tasks(), v.done()], [longer, filed]);

  const alike = backlog({ New: [li('Buy milk', 'aaaa1'), li('buy milk', 'aaaa3'), li('Buy milk powder', 'aaaa2')] });
  const two = tasksVault(t, alike, filed).run('done', 'Buy milk');
  assert.deepEqual([two.code, two.out], [1, '"Buy milk" matches 2 open tasks; nothing changed:\naaaa1 Buy milk\naaaa3 buy milk\n']);

  // the open one of that name is meant before the one filed, whatever else holds the words
  const again = tasksVault(t, backlog({ New: [li('Buy milk powder', 'aaaa2'), li('Buy milk', 'aaaa1')] }), filed);
  assert.equal(again.run('done', 'buy milk').out, 'aaaa1 done: Buy milk\n');
});
