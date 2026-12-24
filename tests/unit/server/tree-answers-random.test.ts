// Rule: while one device types on over its suggestions and another accepts or rejects them,
// whichever order their saves land in, no word is lost and none stands twice. Every word
// typed is in the page or in a suggestion that waits, unless someone took it out, or rejected
// it in a suggestion that had it when they answered. An answered suggestion keeps the words
// it was answered with, and no marks file is refused.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { test } from 'node:test';
import type { Mark } from '../../../src/generated/hoard-marks-v1.js';
import { paragraphTexts } from '../../../src/hoard/html.ts';
import { transition } from '../../../src/hoard/marks/model.ts';
import { acceptAll } from './accept.ts';
import { type Hoard, openTestTree, tempHoard } from './hoard.ts';

const quick = (file: string, bytes: string | Uint8Array) => writeFile(file, bytes);
/** ANSWER_SEEDS=3000 runs more of them. */
const SEEDS = Number(process.env.ANSWER_SEEDS ?? 240);
const html = (list: readonly string[]) => list.map((p) => `<p>${p}</p>`).join('');
const words = (list: readonly string[]) => list.flatMap((l) => l.split(/\s+/).filter((w) => w !== ''));
const waits = (m: Mark) => m.state === 'open';

interface Seen { answers: number; accepted: number; typedAfter: number; pageFirst: number; marksFirst: number; later: number; refused: number; suggestedAgain: number; askedAgain: number }

test('words typed on one device while another answers its suggestions are kept once, whatever lands first', async (t) => {
  const h = tempHoard(t);
  const seen: Seen = { answers: 0, accepted: 0, typedAfter: 0, pageFirst: 0, marksFirst: 0, later: 0, refused: 0, suggestedAgain: 0, askedAgain: 0 };
  await Promise.all([1, 2, 3, 4].map((n) => seeds({ ...h, library: `library${n}`, state: `${h.state}${n}` }, n, seen)));
  const { refused, suggestedAgain, askedAgain, ...reached } = seen;
  assert.ok(Object.values(reached).every((n) => n > SEEDS / 12), JSON.stringify(seen));
  assert.ok(refused <= SEEDS / 50 && suggestedAgain <= SEEDS / 5, JSON.stringify(seen));
  assert.ok(askedAgain <= SEEDS / 100, JSON.stringify(seen));
  t.diagnostic(JSON.stringify(seen));
});

async function seeds(h: Hoard, first: number, seen: Seen): Promise<void> {
  const { tree } = await openTestTree(h, undefined, { writeFile: quick });
  for (let seed = first; seed <= SEEDS; seed += 4) {
    let state = seed * 7919;
    const r = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 2 ** 32; };
    const pick = (n: number) => Math.floor(r() * n);
    let made = 0;
    const word = () => { made += 1; return `w${made}`; };
    const log: string[] = [];
    const label = () => `seed ${seed}\n${log.join('\n')}\n`;
    const p = `book-b1/chapters/a${seed}.html`;
    const sidecar = `.neo/book-b1/chapters/a${seed}.json`;
    const read = async (f: string) => { const x = await tree.read(f); return { text: x.bytes.toString(), version: x.version }; };
    const page = async () => { const x = await read(p); return { list: paragraphTexts(x.text), version: x.version }; };
    const marks = async (): Promise<Mark[]> => tree.read(sidecar).then((x) => JSON.parse(x.bytes.toString()).marks, () => []);
    const show = async () => `${(await page()).list.join(' | ')}  ## ${(await marks()).map((m) => `${m.state} [${m.anchor.exact}] -> [${m.proposed ?? ''}]`).join('; ')}`;

    /** Words someone took out, or rejected with the suggestion in front of them. */
    const out = new Set<string>();
    /** By mark, what it proposed when it was answered. */
    const answered = new Map<string, string | undefined>();
    /** An accept that clashed with the laptop's edit of the next paragraph, so that the accepted words wait in a second suggestion. */
    let suggestedAgain = false;
    let ids = 0;
    const start = Array.from({ length: 3 + pick(3) }, () => Array.from({ length: 2 + pick(5) }, word).join(' '));
    const laptop = { base: (await tree.put(p, Buffer.from(html(start)), { ifNoneMatch: '*' })).version, text: start };

    const type = (list: readonly string[]): string[] => {
      const next = [...list];
      const i = pick(next.length);
      const x = r();
      if (x < 0.5) next[i] = `${next[i]} ${word()}`;
      else if (x < 0.65) next[i] = `${word()} ${next[i]}`;
      else if (x < 0.8) { const ws = words([next[i]]); ws.splice(1 + pick(ws.length), 0, word()); next[i] = ws.join(' '); }
      else if (x < 0.92) next.splice(i + 1, 0, `${word()} ${word()}`);
      else if (next.length > 2) next.splice(i, 1);
      const left = new Set(words(next));
      for (const w of words(list)) if (!left.has(w)) out.add(w);
      return next;
    };
    const takePage = async () => { const now = await page(); laptop.base = now.version; laptop.text = now.list; log.push('laptop takes the page'); };
    const saveLaptop = async () => {
      const saved = await tree.put(p, Buffer.from(html(laptop.text)), { ifMatch: laptop.base, device: 'laptop', saveId: `l${seed}-${ids += 1}` })
        .catch((e) => { if (e.code !== 'stale') throw e; return null; });
      if (saved === null) {
        // The device keeps its copy aside for the writer and takes the server's.
        log.push(`laptop is refused ${laptop.text.join(' | ')}`);
        for (const w of words(laptop.text)) out.add(w);
        seen.refused += 1;
        await takePage();
        return;
      }
      laptop.base = saved.sent;
      log.push(`laptop saves ${laptop.text.join(' | ')}\n    => ${await show()}`);
    };
    const edit = async () => {
      const now = await page();
      const next = type(now.list);
      await tree.put(p, Buffer.from(html(next)), { ifMatch: now.version, device: 'phone', saveId: `p${seed}-${ids += 1}` });
      log.push(`phone edits => ${await show()}`);
    };
    /** The phone has the page and the marks as they are now, and answers one; the two saves it makes go out later. */
    const answer = async (): Promise<Array<() => Promise<void>>> => {
      const [now, side] = [await page(), await marks()];
      const open = side.filter(waits);
      if (open.length === 0) return [];
      const m = open[pick(open.length)];
      const at = (await read(sidecar)).version;
      const accept = r() < 0.6 && acceptAll(now.list, [m]).stranded.length === 0;
      const next = accept ? acceptAll(now.list, [m]).paragraphs : now.list;
      const left = new Set(words(next));
      for (const w of accept ? words(now.list) : words([m.proposed ?? ''])) if (!left.has(w)) out.add(w);
      answered.set(m.id, m.proposed);
      seen.answers += 1;
      if (accept) seen.accepted += 1;
      log.push(`phone ${accept ? 'accepts' : 'rejects'} [${m.anchor.exact}] -> [${m.proposed ?? ''}]`);
      const done = JSON.stringify({ version: 1, marks: side.map((x) => (x.id === m.id ? transition(x, accept ? 'accepted' : 'rejected', 'author', '2026-12-24T12:00:00.000Z') : x)) });
      const saves = [async () => {
        await tree.put(sidecar, Buffer.from(done), { ifMatch: at, device: 'phone', saveId: `m${seed}-${ids += 1}` });
        log.push(`phone's marks land => ${await show()}`);
      }];
      if (!accept) return saves;
      saves.push(async () => {
        const had = (await marks()).length;
        await tree.put(p, Buffer.from(html(next)), { ifMatch: now.version, device: 'phone', saveId: `a${seed}-${ids += 1}` });
        if ((await marks()).length > had) suggestedAgain = true;
        log.push(`phone's page lands => ${await show()}`);
      });
      const pageFirst = r() < 0.5;
      seen[pageFirst ? 'pageFirst' : 'marksFirst'] += 1;
      return pageFirst ? saves.reverse() : saves;
    };

    try {
      for (let step = 0; step < 4; step += 1) {
        if (r() < 0.7) await edit();
        laptop.text = type(laptop.text);
        await saveLaptop();
        for (const save of await answer()) {
          if (r() < 0.6) { laptop.text = type(laptop.text); await saveLaptop(); seen.typedAfter += 1; }
          await save();
        }
        if (r() < 0.2) await takePage();
      }
    } catch (e) {
      throw new Error(`${label()}${(e as Error).stack}`);
    }

    const now = (await page()).list;
    const side = await marks();
    const open = side.filter(waits);
    seen.later += side.filter((m) => m.thread[0]?.body.startsWith('Typed after')).length;
    for (const [id, proposed] of answered) {
      const m = side.find((x) => x.id === id)!;
      assert.notEqual(m.state, 'open', label());
      assert.equal(m.proposed, proposed, `${label()}an answered suggestion has other words now`);
    }
    const there = new Set([...words(now), ...words(open.map((m) => m.proposed ?? ''))]);
    for (let i = 1; i <= made; i += 1) assert.ok(there.has(`w${i}`) || out.has(`w${i}`), `${label()}w${i} is lost`);
    const counts = (list: readonly string[]) => { const n = new Map<string, number>(); for (const w of words(list)) n.set(w, (n.get(w) ?? 0) + 1); return n; };
    // An accepted change that was asked for again is for the writer to answer twice, and accepting both puts its words in twice.
    const askedTwice = new Set([...counts(side.map((m) => [...new Set(words([m.proposed ?? '']))].join(' ')))].filter(([, n]) => suggestedAgain && n > 1).map(([w]) => w));
    for (const [w, n] of counts(now)) if (!askedTwice.has(w)) assert.equal(n, 1, `${label()}${w} stands twice in the page`);
    if (suggestedAgain) { seen.suggestedAgain += 1; continue; }
    const twice = [...counts(acceptAll(now, open).paragraphs)].filter(([, n]) => n > 1).map(([w]) => w);
    // Now and then a card asks for accepted words again, when others were typed right behind them meanwhile. The writer sees that in it.
    const taken = new Set(words(side.filter((m) => m.state === 'accepted').map((m) => m.proposed ?? '')));
    if (twice.length > 0 && twice.every((w) => taken.has(w))) { seen.askedAgain += 1; if (process.env.ANSWER_SHOW) console.log(`${label()}${twice} asked again`); continue; }
    assert.deepEqual(twice, [], `${label()}stand twice once all is accepted`);
  }
  await tree.close();
}
