// Rule: "today" is the day it is in New Zealand, or in the zone named, at the instant the
// command runs, through both changes of daylight saving.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tasksVault } from './tasks-support.ts';

const added = (t: Parameters<typeof tasksVault>[0], instant: string, ...argv: string[]) => {
  const v = tasksVault(t);
  v.at(instant);
  assert.equal(v.run('add', 'Buy twine', ...argv).code, 0);
  return /added:(\S+)/.exec(v.tasks())![1];
};

test('a task is dated the New Zealand day, either side of its midnight', (t) => {
  for (const [instant, day] of [
    ['2027-01-10T10:59:00Z', '2027-01-10'], ['2027-01-10T11:01:00Z', '2027-01-11'], // summer, +13
    ['2027-06-10T11:59:00Z', '2027-06-10'], ['2027-06-10T12:01:00Z', '2027-06-11'], // winter, +12
    ['2027-04-04T11:30:00Z', '2027-04-04'], // summer time ended that morning
    ['2027-09-26T11:30:00Z', '2027-09-27'], // and begins again
    ['2027-12-31T11:01:00Z', '2028-01-01'],
  ] as const) assert.equal(added(t, instant), day, instant);
});

test('--zone names the zone the day is told in', (t) => {
  assert.equal(added(t, '2027-01-10T11:01:00Z', '--zone', 'Europe/London'), '2027-01-10');
  assert.equal(added(t, '2027-01-10T11:01:00Z', '--due', 'today'), '2027-01-11');
  const v = tasksVault(t);
  assert.equal(v.run('add', 'Buy twine', '--zone', 'Nowhere/Town').code, 2);
});

test('--added takes today and yesterday across a month\'s end', (t) => {
  const v = tasksVault(t);
  v.at('2027-02-28T00:00:00Z');
  v.run('add', 'Buy twine');
  v.at('2027-02-28T23:00:00Z'); // 1 March in New Zealand
  v.run('add', 'Buy rope');
  assert.match(v.run('list', '--added', 'yesterday').out, /^\S+ Buy twine .*\n$/);
  assert.match(v.run('list', '--added', 'today').out, /^\S+ Buy rope .*\n$/);
});
