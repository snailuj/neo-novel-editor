// Rules, checked at every save of random histories: two devices write in one chapter, or in one
// ordinary HTML note, of short, repetitive prose, take the page or type on, answer cards and open them again, and their
// saves of the page and of the marks land in any order, with answers lost and restarts. Now and then
// another program has changed the page in the server's copy, which the tree has not heard of.
// - Nothing-Lost: each paragraph the device sends is in the page or on a card that waits,
//   unless the other device took it out;
// - Server-Stands: each paragraph of the page stays, unless this device took it out;
// - Nothing-Doubled: no paragraph is in the page more often than the two sides made it;
// - Answers-Stay: an answered card keeps its state and its words, and a waiting one is only
//   closed by an answer to the words it has, or by the device that made it;
// - Closed-On-The-Page: a card closed because the page has its words already stays open until
//   the server's page has them;
// - Once: a save sent again changes nothing, and no marks file is refused.
// They count whole paragraphs, letter for letter, and know nothing of how the merge works.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import type { Mark } from '../../../src/generated/hoard-marks-v1.js';
import { letters } from '../../../src/hoard/html.ts';
import { aim, swapped, type SwapMark } from '../../../src/hoard/marks/swap.ts';
import { transition } from '../../../src/hoard/marks/model.ts';
import { asPage, lettersOf } from './accept.ts';
import { type Hoard, openTestTree, tempHoard } from './hoard.ts';
import { change, prose, random } from './prose.ts';

// The restarts here are clean ones, so nothing needs to be flushed to the disk (tree-merge.test.ts stops the server mid-write).
const quick = (file: string, bytes: string | Uint8Array) => writeFile(file, bytes);
/** HISTORIES=5000 runs more of them. */
const SEEDS = Number(process.env.HISTORIES ?? 160);
const lines = (list: readonly string[]) => list.map((t) => (t.startsWith('#') ? `<h2>${t}</h2>` : `<p>${t}</p>`));
const chapter = (list: readonly string[]) => lines(list).join('');
const note = (list: readonly string[]) => `<!doctype html>\n<meta charset="utf-8">\n<title>Tide</title>\n<body>\n${lines(list).map((t) => `${t}\n`).join('')}</body>\n`;
const inner = (page: string) => [...page.matchAll(/<(p|h2)>(.*?)<\/\1>/g)].map((m) => m[2]);
const count = (list: readonly string[]) => { const m = new Map<string, number>(); for (const x of list) m.set(x, (m.get(x) ?? 0) + 1); return (x: string) => m.get(x) ?? 0; };
const waits = (m: Mark) => m.state === 'open';
const onCard = (m: Mark) => (m.swap?.card ?? []).map(letters);

const none = { saves: 0, merged: 0, carded: 0, chained: 0, refused: 0, repeats: 0, accepted: 0, rejected: 0, opened: 0, gone: 0, later: 0, kept: 0, closed: 0, byHand: 0 };
type Seen = typeof none;

test('two devices write, answer and open again over random histories, and no paragraph is lost or doubled', async (t) => {
  const h = tempHoard(t);
  const seen = { ...none };
  await Promise.all([1, 2, 3, 4].map((n) => histories({ ...h, library: `library${n}`, state: `${h.state}${n}` }, n, seen)));
  t.diagnostic(JSON.stringify(seen));
  // Few of the cards closed over the page meet a server's page that reads the same, so tree-merge.test.ts has that case.
  for (const [k, n] of Object.entries(seen)) if (k !== 'closed') assert.ok(n > SEEDS / 80, `${k}: ${JSON.stringify(seen)}`);
  assert.ok(seen.refused < seen.saves / 10, JSON.stringify(seen));
});

interface Device { name: string; base: string; text: string[]; saved: string[]; marks: { version: string | null; list: Mark[]; saved: Mark[] }; own: Set<string> }

async function histories(h: Hoard, first: number, seen: Seen): Promise<void> {
  const inNote = first > 2;
  const html = inNote ? note : chapter;
  // The window counts no empty paragraph of a note.
  const kept = (list: string[]) => (inNote ? list.filter((t) => t !== '') : list);
  let { tree } = await openTestTree(h, undefined, { writeFile: quick });
  for (let seed = first; seed <= SEEDS; seed += 4) {
    const r = random(seed * 104729);
    const pick = (n: number) => Math.floor(r() * n);
    const p = inNote ? `lore/h${seed}.html` : `book-b1/chapters/h${seed}.html`;
    const sidecar = inNote ? `.neo/marks/${p}.json` : `.neo/book-b1/chapters/h${seed}.json`;
    const log: string[] = [];
    const page = async () => { const x = await tree.read(p); return { list: inner(x.bytes.toString()), version: x.version }; };
    const marks = async (): Promise<{ version: string | null; list: Mark[] }> => tree.read(sidecar).then((x) => ({ version: x.version, list: JSON.parse(x.bytes.toString()).marks }), () => ({ version: null, list: [] }));
    const label = (why: string) => `seed ${seed}\n${log.join('\n')}\n${why}`;
    const show = (list: Mark[]) => list.map((m) => `${m.id.slice(-6)} ${m.state} ${JSON.stringify(m.swap?.page.map(letters))} => ${JSON.stringify(onCard(m))}`).join('\n      ');
    let n = 0;
    const time = () => new Date(Date.UTC(2026, 11, 24) + (n += 1) * 1000).toISOString();
    const again = async (put: () => Promise<unknown>) => { // the answer is lost, and the save goes out again
      if (r() < 0.8) return;
      if (r() < 0.1) { await tree.close(); ({ tree } = await openTestTree(h, undefined, { writeFile: quick })); }
      const was = [await page(), await marks()];
      await put();
      assert.deepEqual([await page(), await marks()], was, label('sent again, it changed something'));
      seen.repeats += 1;
    };

    const start = kept(prose(r, 2 + pick(5)));
    const base = (await tree.put(p, Buffer.from(html(start)), { ifNoneMatch: '*' })).version;
    const device = (name: string): Device => { const list: Mark[] = []; return { name, base, text: start, saved: start, marks: { version: null, list, saved: list }, own: new Set() }; };
    const devices = [device('laptop'), device('phone')];
    log.push(`start ${JSON.stringify(start)}`);

    const take = async (d: Device) => {
      const now = await page();
      Object.assign(d, { base: now.version, text: now.list, saved: now.list, own: new Set() });
      log.push(`${d.name} takes the page`);
    };
    const takeMarks = async (d: Device) => { const now = await marks(); d.marks = { ...now, saved: now.list }; };
    const savePage = async (d: Device) => {
      if (d.text.join('\n') === d.saved.join('\n')) return;
      const [before, had] = [await page(), await marks()];
      const save = { ifMatch: d.base, device: d.name, saveId: `${d.name}${seed}-${n += 1}` };
      const bytes = Buffer.from(html(d.text));
      const put = () => tree.put(p, bytes, save);
      if (r() < 0.15) {
        before.list = kept(change(r, before.list, 1));
        await quick(path.join(h.repo, h.library, p), html(before.list));
        seen.byHand += 1;
        log.push(`by hand ${JSON.stringify(before.list)}`);
      }
      const answer = await put().catch((e) => { if (e.code !== 'stale') throw e; return null; });
      seen.saves += 1;
      if (answer === null) { // the device keeps its copy aside for the writer
        seen.refused += 1;
        log.push(`${d.name} is refused ${JSON.stringify(d.text)}`);
        await take(d);
        return;
      }
      const [after, has] = [await page(), await marks()];
      log.push(`${d.name} saves ${JSON.stringify(d.text)}\n   page ${JSON.stringify(after.list)}\n      ${show(has.list)}`);
      const old = new Map(had.list.map((m) => [m.id, m]));
      const mine = had.list.filter((m) => d.own.has(m.id) && waits(m));
      if (mine.length > 0) seen.chained += 1;
      for (const m of has.list) if (!old.has(m.id)) { d.own.add(m.id); seen.carded += 1; }
      const now = has.list.filter((m) => d.own.has(m.id) && waits(m));
      const [B, S, O, M] = [d.saved, before.list, d.text, after.list].map((l) => count(l.map(letters)));
      const [K, C] = [mine, now].map((l) => count(l.flatMap(onCard)));
      for (const t of new Set([...d.saved, ...before.list, ...d.text, ...after.list].map(letters))) {
        if (t === '') continue;
        const why = `"${t}": base ${B(t)}, server ${S(t)}, sent ${O(t)}, page ${M(t)}, cards ${K(t)} then ${C(t)}`;
        assert.ok(M(t) + C(t) >= O(t) - Math.max(0, B(t) - S(t) - K(t)), label(`lost ${why}`));
        assert.ok(M(t) >= S(t) - Math.max(0, B(t) - O(t)), label(`out of the page ${why}`));
        assert.ok(M(t) <= Math.max(B(t), S(t), O(t), S(t) + O(t) - B(t)), label(`doubled ${why}`));
      }
      for (const m of had.list) if (!d.own.has(m.id) || !waits(m)) assert.deepEqual(has.list.find((x) => x.id === m.id), m, label(`${m.id} is not this save's to change`));
      if (answer.merged) seen.merged += 1;
      Object.assign(d, { base: answer.sent, saved: d.text });
      await again(put);
    };
    const saveMarks = async (d: Device) => {
      if (d.marks.list === d.marks.saved) return;
      const had = await marks();
      const save = { ifMatch: d.marks.version!, device: d.name, saveId: `m${d.name}${seed}-${n += 1}` };
      const bytes = Buffer.from(JSON.stringify({ version: 1, marks: d.marks.list }));
      const put = () => tree.put(sidecar, bytes, save);
      await put();
      const has = await marks();
      log.push(`${d.name}'s marks land\n      ${show(has.list)}`);
      const was = new Map(d.marks.saved.map((m) => [m.id, m]));
      const waiting = count(has.list.filter(waits).map((m) => onCard(m).join('\n')));
      const sent = new Map(d.marks.list.map((m) => [m.id, m]));
      for (const m of had.list) {
        const [mine, now] = [sent.get(m.id), has.list.find((x) => x.id === m.id)!];
        const touched = mine !== undefined && mine.history.length !== was.get(m.id)?.history.length;
        if (!touched) { assert.deepEqual([now.state, now.swap], [m.state, m.swap], label(`${m.id} changed`)); continue; }
        assert.equal(now.state, m.state === mine.state || waits(m) || mine.state === 'accepted' || waits(was.get(m.id)!) === false ? now.state : m.state, label(m.id));
        const onIt = !waits(mine) && mine.history.at(-1)!.on !== undefined;
        const there = onIt ? (await page()).list : [];
        if (onIt && aim(asPage(there.map(letters)), mine as Mark & SwapMark)?.how !== 'done') { assert.ok(waits(now) || !waits(m), label(`${m.id} was closed over a page the server does not have`)); seen.kept += 1; continue; }
        if (onIt) {
          for (const x of onCard(mine)) assert.ok(there.some((l) => letters(l) === x), label(`${m.id} closed without "${x}" in the page`));
          seen.closed += 1;
        }
        if (!waits(mine)) assert.ok(!waits(now), label(`${m.id} was answered`));
        if (waits(m) && !waits(mine)) {
          assert.deepEqual(now.swap?.card, mine.swap?.card, label(`${m.id} has other words than the ones answered`));
          if (onCard(m).join('\n') !== onCard(mine).join('\n')) { seen.later += 1; assert.ok(waiting(onCard(m).join('\n')) > 0, label(`the later words of ${m.id} are lost`)); }
        }
      }
      for (const m of has.list) if (!had.list.some((x) => x.id === m.id)) for (const x of devices) if (d.marks.list.some((y) => x.own.has(y.id) && !waits(y))) x.own.add(m.id);
      d.marks = { ...has, saved: has.list };
      await again(put);
    };
    const answer = async (d: Device) => {
      const open = d.marks.list.filter(waits);
      if (open.length === 0) return;
      const m = open[pick(open.length)] as Mark & SwapMark;
      const at = aim(asPage(lettersOf(html(d.text))), m);
      const accept = r() < 0.7;
      if (at === null) seen.gone += 1;
      if (accept && !inNote && d.text.some((t) => t.startsWith('#'))) return;
      // Its paragraphs are gone from the page: the writer puts the card's words where the caret is.
      if (accept && at?.how !== 'done') d.text = swapped(d.text, at ?? { how: 'same', at: pick(d.text.length + 1), count: 0 }, inner(m.swap.card.join('')));
      seen[accept ? 'accepted' : 'rejected'] += 1;
      d.marks.list = d.marks.list.map((x) => (x === m ? transition(x, accept ? 'accepted' : 'rejected', 'author', time(), accept && at?.how === 'done' ? `h${seed}` : undefined) : x));
      log.push(`${d.name} ${accept ? 'accepts' : 'rejects'} ${m.id.slice(-6)} (${at?.how}): ${JSON.stringify(d.text)}`);
    };
    const reopen = (d: Device) => {
      const done = d.marks.list.filter((m) => !waits(m));
      if (done.length === 0) return;
      const m = done[pick(done.length)];
      d.marks.list = d.marks.list.map((x) => (x === m ? transition(x, 'open', 'author', time()) : x));
      seen.opened += 1;
      log.push(`${d.name} opens ${m.id.slice(-6)} again`);
    };

    try {
      for (let step = 0; step < 30; step += 1) {
        const d = devices[pick(2)];
        const x = r();
        if (x < 0.3) { d.text = kept(change(r, d.text, 2)); log.push(`${d.name} types`); }
        else if (x < 0.5) await savePage(d);
        else if (x < 0.55) { if (d.text === d.saved) await take(d); }
        else if (x < 0.85) { if (d.marks.list === d.marks.saved) await takeMarks(d); if (x > 0.62) await answer(d); }
        else if (x < 0.88) reopen(d);
        else await saveMarks(d);
      }
      for (const d of devices) { await savePage(d); await saveMarks(d); }
    } catch (e) {
      throw (e as Error).message.startsWith('seed') ? e : new Error(label((e as Error).stack!));
    }
  }
  await tree.close();
}
