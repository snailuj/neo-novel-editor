// Rule of the server's log: a page in inbox/ is named by a short hash of its path, however the
// line came by the name, since a note's name is often its first words.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { createServer } from '../../../server/http.ts';
import { createLogger, type Level } from '../../../server/log.ts';
import { openTestTree, tempHoard } from './hoard.ts';
import { clientFor } from './support.ts';

const short = (p: string) => `inbox/#${createHash('sha256').update(p).digest('hex').slice(0, 12)}`;
const PAGE = 'inbox/Ask Mr. Zebra about caf\u00e9 fees.html';
const HASH = short(PAGE);

function logged() {
  const lines: string[] = [];
  return { lines, log: createLogger((line) => { lines.push(line); }), last: () => { const { t: _, level: __, ...rest } = JSON.parse(lines.at(-1)!); return rest; } };
}

test('every way a line can hold the name of a page in inbox gives the same hash, and nothing else is changed', () => {
  const { log, last } = logged();
  const inUrl = PAGE.split('/').map(encodeURIComponent).join('/');
  const cases: [unknown, unknown][] = [
    [PAGE, HASH],
    [PAGE.normalize('NFD'), HASH],
    [`/v1/files/${inUrl}`, `/v1/files/${HASH}`],
    [`/capture#${encodeURIComponent(PAGE)}`, `/capture#${HASH}`],
    [`library/${PAGE}`, `library/${HASH}`],
    [`D:\\hoard\\library\\${PAGE.replace('/', '\\')}`, `D:\\hoard\\library\\${HASH}`],
    [`ENOENT: no such file, open '/srv/${PAGE}'\n    at open (node:fs:1)`, `ENOENT: no such file, open '/srv/${HASH}'\n    at open (node:fs:1)`],
    [`moved ${PAGE} to inbox/B.html.`, `moved ${HASH} to ${short('inbox/B.html')}.`],
    ['inbox/no ending zebra', short('inbox/no ending zebra')],
    ['inbox/a.html and zebra.html', short('inbox/a.html and zebra.html')],
    ['/v1/files/inbox/100%.html', `/v1/files/${short('inbox/100%.html')}`],
    [{ from: [PAGE], [PAGE]: 1 }, { from: [HASH], [HASH]: 1 }],
    ['lore/Zebra.html', 'lore/Zebra.html'],
    [['inbox', 'inbox/', 7, null, true], ['inbox', 'inbox/', 7, null, true]],
  ];
  for (const [given, shown] of cases) {
    log('info', 'case', { given });
    assert.deepEqual(last(), { msg: 'case', given: shown });
  }
  log('warn', `held ${PAGE}`);
  assert.deepEqual(last(), { msg: `held ${HASH}` });
});

test('a quick note saved, read, changed, refused and deleted leaves no word of its name in the log', async (t) => {
  const h = tempHoard(t);
  const { log, lines } = logged();
  const { tree } = await openTestTree(h, { log: (level, msg, data) => { log(level as Level, msg, data); }, lines: [] });
  const server = createServer(tree, { log, signIn: 'open-for-tests' });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await tree.close(); });
  const client = clientFor(server);
  const statuses = [
    (await client.put(PAGE, 'words', { 'If-None-Match': '*' })).status, (await client.put(PAGE, 'other', { 'If-None-Match': '*' })).status,
    (await client.get(PAGE)).status, (await client.get('inbox/zebra gone.html')).status,
    (await client.call('POST', '/v1/log', { body: JSON.stringify({ message: `could not open ${PAGE}` }) })).status,
  ];
  assert.deepEqual(statuses, [200, 412, 200, 404, 200]);
  assert.ok(lines.filter((line) => line.includes(HASH)).length >= 4, 'the lines are there, under the hash');
  assert.deepEqual(lines.filter((line) => /zebra/i.test(line)), []);
});
