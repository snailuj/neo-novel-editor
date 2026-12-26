// Rule Waits-Outlast-A-Slow-Machine: a wait ends when what it waits for happens, however many
// looks that takes, and one for something that never happens fails with its name.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { until, within } from './wait.ts';

const after = (ms: number) => new Promise<string>((resolve) => setTimeout(() => resolve('came'), ms));

test('Waits-Outlast-A-Slow-Machine: until gives back what came, and names what never came', async () => {
  let looks = 0;
  assert.equal(await until(async () => (++looks > 600 ? 'came' : null), 'the 601st look', { every: 0 }), 'came', 'no count of looks ends the wait');
  assert.equal(await until(() => 'there', 'what is there already', { limit: 0 }), 'there', 'it looks before it gives up');
  await assert.rejects(until(() => false, 'the job', { every: 5, limit: 50 }), /the job never came in 50 ms/);
  await assert.rejects(until(() => { throw new Error('the look failed'); }, 'the job'), /the look failed/);
});

test('Waits-Outlast-A-Slow-Machine: within gives back what came, and names what never came', async () => {
  assert.equal(await within(after(50), 'the save', 5000), 'came');
  await assert.rejects(within(new Promise(() => {}), 'the save', 50), /the save never came in 50 ms/);
  await assert.rejects(within(Promise.reject(new Error('the save failed')), 'the save'), /the save failed/);
});
