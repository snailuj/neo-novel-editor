// Two phones and another device change the same lists over lines that drop, with reloads.
// Rule: whenever a phone says a capture is saved the server has it, and at the end every capture
// is one file, every item is in it once, and each box is as the last tap left it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readCapture } from '../../../src/web/capture-read.ts';
import { phone, shop, type Line } from './capture-support.ts';

const SEED = Number(process.env.CAPTURE_SEED ?? 1);
const HISTORIES = 120;

function dice(seed: number): (n: number) => number {
  let s = (seed * 7919 + 13) % 2147483647;
  return (n) => { s = (s * 48271) % 2147483647; return s % n; };
}

test('no history of drops, reloads and edits loses or doubles a word', async (t) => {
  const at = await shop(t);
  const read = () => at.inbox().map((name) => readCapture(at.text(name))!);
  for (let h = SEED; h < SEED + HISTORIES; h++) {
    const next = dice(h);
    const phones = [phone(at.url, t), phone(at.url, t)];
    /** Title to its items, each with the last tap's result and the phones that tapped it. */
    const lists = new Map<string, Map<string, { on: boolean; by: Set<number> }>>();
    const saved: { id: string; title: string; by: number }[] = [];
    const lines: Line[] = ['up', 'up', 'down', 'lost'];
    const steps: string[] = [];
    let words = 0;
    const fail = (what: string) => `history ${h}: ${what}\n${steps.join('\n')}`;
    const step = async (who: number): Promise<void> => {
      const p = phones[who];
      const rows = p.desk.rows().filter((r) => lists.has(r.title));
      const act = ['save', 'tick', 'tick', 'add', 'send', 'send', 'refresh', 'reload', 'elsewhere'][next(9)];
      steps.push(`${who} ${act}`);
      if (act === 'save') {
        // the two phones may pick one name
        const title = `h${h} ${next(3)} ${who}`;
        if (lists.has(title)) return;
        const items = Array.from({ length: next(4) }, () => `w${words++}`);
        lists.set(title, new Map(items.map((w) => [w, { on: false, by: new Set() }])));
        saved.push({ id: p.save([`${title}:`, ...items].join('\n'), true), title, by: who });
      } else if (act === 'send') { p.next = Array.from({ length: 6 }, () => lines[next(4)]); await p.desk.send(); p.next = []; }
      else if (act === 'refresh') { p.next = Array.from({ length: 3 }, () => lines[next(4)]); await p.desk.refresh(); p.next = []; }
      else if (act === 'reload') p.reload();
      else if (act === 'elsewhere') await elsewhere();
      else if (rows.length > 0) edit(who, act, rows[next(rows.length)]);
    };
    const edit = (who: number, act: string, row: { key: string; title: string }) => {
      const { desk } = phones[who];
      const known = lists.get(row.title)!;
      const items = desk.open(row.key)?.page?.items ?? [];
      if (act === 'add') { const w = `w${words++}`; known.set(w, { on: false, by: new Set() }); desk.add(row.key, w); return; }
      if (items.length === 0) return;
      const i = next(items.length);
      const entry = known.get(items[i].text);
      if (!entry) return;
      desk.tick(row.key, i, !items[i].on);
      entry.on = !items[i].on;
      entry.by.add(who);
    };
    /** The desktop puts an item at the top of a list. */
    const elsewhere = async () => {
      const mine = at.inbox().filter((name) => name.startsWith(`h${h} `));
      if (mine.length === 0) return;
      const name = mine[next(mine.length)];
      const w = `w${words++}`;
      const { headers } = await at.client.get(`inbox/${name}`);
      const html = at.text(name);
      assert.equal((await at.client.put(`inbox/${name}`, html.replace('<ul>\n', `<ul>\n<li>\n<input type=checkbox> ${w}</li>\n`), { 'If-Match': String(headers.etag) })).status, 200);
      lists.get(readCapture(html)!.title)!.set(w, { on: false, by: new Set() });
    };
    for (let i = 0; i < 14; i++) {
      await step(next(2));
      for (const { id, title, by } of saved) if (!phones[by].desk.waits(id)) assert.equal(read().filter((page) => page.title === title).length, 1, fail(`${title} was said to be saved`));
    }
    for (const p of phones) { p.next = []; p.line = 'up'; await p.desk.send(); assert.equal(p.desk.waiting(), 0, fail('something still waits')); }
    const pages = read();
    for (const [title, items] of lists) {
      const found = pages.filter((page) => page.title === title);
      assert.equal(found.length, 1, fail(`${title} is ${found.length} files`));
      assert.deepEqual(found[0].items.map((i) => i.text).sort(), [...items.keys()].sort(), fail(title));
      for (const item of found[0].items) {
        const { on, by } = items.get(item.text)!;
        if (by.size < 2) assert.equal(item.on, on, fail(`${title}: ${item.text}`));
      }
    }
    for (const p of phones) assert.deepEqual(p.notices, [], fail('a notice'));
  }
});
