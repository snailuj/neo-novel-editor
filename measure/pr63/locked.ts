// A client saves, deletes or moves a page, or a cycle runs, while another process holds the page
// open and refuses to share it. The holder leaves the page as it was, or writes a new text
// before it lets go. Whatever the server answers, the holder's text is never written over,
// moved or deleted, and one cycle later every client holds what the disk holds.
// node locked.ts <checkout>            on Windows, with a real hold by PowerShell
// node locked.ts <checkout> --imitate  on Linux as root: the page is made immutable instead
import { execFileSync, spawn } from 'node:child_process';
import { closeSync, openSync, writeFileSync } from 'node:fs';
import { inUse, sleep, versionOf, WINDOWS, World } from './common.ts';

const IMITATE = process.argv.includes('--imitate');
if (!WINDOWS && !IMITATE) { console.log(JSON.stringify({ check: 'locked', platform: process.platform, skipped: 'only Windows refuses a file another program has open' })); process.exit(0); }

const PAGE = 'wiki/shared.html', OTHER = 'wiki/moved.html';
const [OLD, MINE, THEIRS] = ['shared v1', 'saved by the client', 'saved by the other program'];
const ANSWER_WITHIN_MS = 30_000;
type Share = 'Read' | 'None';

/** Holds `file` for `ms` from the moment this resolves; `released` resolves once it has let go. */
async function hold(file: string, share: Share, ms: number, writes: boolean): Promise<{ released: Promise<void> }> {
  if (!WINDOWS) {
    execFileSync('chattr', ['+i', file]);
    return { released: sleep(ms).then(() => { execFileSync('chattr', ['-i', file]); if (writes) writeFileSync(file, THEIRS); }) };
  }
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$f = [System.IO.File]::Open('${file.replaceAll("'", "''")}', 'Open', 'ReadWrite', '${share}')`,
    "[Console]::Out.WriteLine('held'); [Console]::Out.Flush()",
    `Start-Sleep -Milliseconds ${ms}`,
    ...(writes ? [`$b = [System.Text.Encoding]::UTF8.GetBytes('${THEIRS}')`, '$f.SetLength(0)', '$f.Write($b, 0, $b.Length)', '$f.Flush()'] : []),
    '$f.Close()',
  ].join('\n');
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let said = '', complaint = '';
  child.stderr.on('data', (d) => { complaint += d; });
  const ended = new Promise<number | null>((resolve, reject) => { child.on('close', resolve); child.on('error', reject); });
  await new Promise<void>((resolve, reject) => {
    child.stdout.on('data', (d) => { said += d; if (said.includes('held')) resolve(); });
    ended.then((code) => reject(new Error(`the holder ended with ${code} before it held the page: ${complaint}`)), reject);
  });
  return { released: ended.then((code) => { if (code !== 0) throw new Error(`the holder ended with ${code}: ${complaint}`); }) };
}

/** Whether the page can be opened: 'r' to read it, 'r+' to write it. */
const opens = (file: string, flags: string): boolean => { try { closeSync(openSync(file, flags)); return true; } catch (err) { if (!inUse(err)) throw err; return false; } };

const results: Record<string, unknown>[] = [];
const failures: string[] = [];
process.on('unhandledRejection', (err) => { failures.push(`unhandled: ${String(err)}`); });

type Act = 'save' | 'delete' | 'move' | 'cycle';
type Answer = { status: number | string; code: string };
type Fail = (why: string) => void;

async function ask(act: Act, w: World, base: string): Promise<Answer> {
  if (act === 'cycle') { const s = await w.library.sync.runOnce(); return { status: s.state, code: s.state === 'ok' ? '' : s.message.slice(0, 160) }; }
  const { api } = w.clients[0]!;
  const r = await { save: () => api.put(PAGE, MINE, { 'If-Match': base }), delete: () => api.del(PAGE, base), move: () => api.move(PAGE, OTHER, base) }[act]();
  return { status: r.status, code: r.json?.code ?? '' };
}

/** What the disk must hold as soon as the page is free, given the answer. */
function atOnce(act: Act, writes: boolean, answer: Answer, page: string | null, moved: string | null, fail: Fail): void {
  const done = answer.status === 200;
  if (writes) {
    if (page !== THEIRS) fail(`the other program's text is gone: the page holds "${page}", the new name "${moved}"`);
    if (done) fail('the client was told its request was done, over a text it had not read');
    return;
  }
  if (act === 'cycle') return;
  const want = done ? { save: [MINE, null], delete: [null, null], move: [null, OLD] }[act] : [OLD, null];
  if (page !== want[0] || moved !== want[1]) fail(`answered ${answer.status}, and the page holds "${page}", the new name "${moved}"`);
}

function sentAgain(writes: boolean, again: number | string, page: string | null, fail: Fail): void {
  if (writes ? again === 200 : again !== 200) fail(`sent again after the page was free, it was answered ${again}`);
  if (writes && page !== THEIRS) fail('sent again, it wrote over the other program\'s text');
}

/** One cycle later: every client holds what the disk holds, and nothing is left behind. */
async function afterwards(w: World, writes: boolean, fail: Fail): Promise<void> {
  const [client, watcher] = w.clients as [typeof w.clients[0], typeof w.clients[0]];
  await w.follow(watcher);
  const wrong = await w.differs(watcher);
  if (wrong) fail(`after the cycle a client differs from the disk: ${wrong}`);
  const left = w.files().filter((p) => p.includes('.neo-tmp-'));
  if (left.length) fail(`temporary files are left: ${left.join(', ')}`);
  if (!writes) return;
  const now = await client.api.get(PAGE);
  if (now.status !== 200 || now.body.toString() !== THEIRS) fail(`a client then reads ${now.status} "${now.body}"`);
}

async function check(act: Act, share: Share, ms: number, writes: boolean): Promise<void> {
  const name = `${act}, held ${ms} ms, share ${share}, the holder ${writes ? 'writes a new text' : 'leaves the page as it was'}`;
  const fail = (why: string) => { failures.push(`${name}: ${why}`); };
  const w = new World();
  await w.open();
  const [client, watcher] = w.clients as [typeof w.clients[0], typeof w.clients[0]];
  const read = await client.api.get(PAGE);
  const base = versionOf(read.body);
  if (read.body.toString() !== OLD) fail(`the page began as "${read.body}"`);
  await w.follow(watcher);

  const request = (): Promise<Answer> => ask(act, w, base);
  const { released } = await hold(w.at(PAGE), share, ms, writes);
  if (WINDOWS && (opens(w.at(PAGE), 'r+') || opens(w.at(PAGE), 'r') !== (share === 'Read'))) fail('the hold did not take, so this case shows nothing');
  const start = performance.now();
  const answer = await Promise.race([request(), sleep(ANSWER_WITHIN_MS).then(() => null)]);
  const answerMs = Math.round(performance.now() - start);
  await released;
  if (!answer) { fail(`no answer in ${ANSWER_WITHIN_MS} ms`); results.push({ name, answer: null }); return; }

  const done = answer.status === 200;
  const text = async (p: string) => (await w.disk(p))?.toString() ?? null;
  atOnce(act, writes, answer, await text(PAGE), await text(OTHER), fail);

  // Once the page is free: a refused request goes through as it is, unless the text is new to the client.
  const again = act === 'cycle' || done ? 'not needed' : (await request()).status;
  if (again !== 'not needed') sentAgain(writes, again, await text(PAGE), fail);
  const cycle = await w.library.sync.runOnce();
  if (cycle.state !== 'ok') fail(`the cycle afterwards ended ${cycle.state}: ${cycle.message}`);
  await afterwards(w, writes, fail);
  results.push({ name, answered: answer.status, code: answer.code, answerMs, error: w.errors[0]?.split('\n')[0] ?? '', again, cycleAfter: cycle.state });
  await w.stop();
  await w.cleanUp();
}

for (const act of ['save', 'delete', 'move', 'cycle'] as const) {
  for (const share of WINDOWS ? ['Read', 'None'] as const : ['None'] as const) {
    for (const ms of [200, 2000]) {
      for (const writes of [false, true]) await check(act, share, ms, writes);
    }
  }
}
for (const r of results) console.log(JSON.stringify(r));
for (const f of failures) console.error(f);
console.log(JSON.stringify({ check: 'locked', platform: process.platform, node: process.version, hold: WINDOWS ? 'real' : 'imitated', cases: results.length, failures }));
process.exit(failures.length ? 1 : 0);
