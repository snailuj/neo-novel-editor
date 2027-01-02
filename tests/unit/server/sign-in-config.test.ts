// How long a sign-in lasts is the writer's to set, within bounds, and there is no setting that turns it off.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigError, parseConfig } from '../../../server/config.ts';
import { tempHoard } from './hoard.ts';

test('the idle time and the longest time of a sign-in come from flags or the environment, within their bounds', async (t) => {
  const h = tempHoard(t);
  const base = ['--repo', h.repo, '--state', h.state, '--librarian', 'Shelf Hand <shelf@example.invalid>'];
  const limits = async (more: string[], env: Record<string, string> = {}) => {
    const c = await parseConfig([...base, ...more], env);
    return [c.checkAfterMinutes, c.checkEveryHours];
  };
  assert.deepEqual(await limits([]), [30, 12]);
  const env = { NEO_SERVER_CHECK_AFTER_MINUTES: '45', NEO_SERVER_CHECK_EVERY_HOURS: '48' };
  assert.deepEqual(await limits([], env), [45, 48]);
  assert.deepEqual(await limits(['--check-after-minutes', '7', '--check-every-hours', '3'], env), [7, 3]);
  assert.deepEqual(await limits(['--check-after-minutes', '1', '--check-every-hours', '1']), [1, 1]);
  assert.deepEqual(await limits(['--check-after-minutes', '1440', '--check-every-hours', '720']), [1440, 720]);
  for (const [flag, text] of [['--check-after-minutes', '0'], ['--check-after-minutes', '1441'], ['--check-after-minutes', '2.5'], ['--check-after-minutes', ''], ['--check-every-hours', '0'], ['--check-every-hours', '721'], ['--check-every-hours', 'never']] as const) {
    await assert.rejects(limits([flag, text]), (e) => e instanceof ConfigError && e.message.includes(flag), `${flag} ${text}`);
  }
});
