// Two phones and another device change the same lists over lines that drop, with reloads. The
// phones pick the same names and the same words, and tap on lists as they drew them a while ago.
// Rule: whenever a phone says a capture is saved the server has it, and at the end every capture
// is one file, every item is in it once, and each box is as the last tap left it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readCapture } from '../../../src/web/capture-read.ts';
import { phone, shop, type Line } from './capture-support.ts';

const SEED = Number(process.env.CAPTURE_SEED ?? 1);
const HISTORIES = Number(process.env.CAPTURE_HISTORIES ?? 50);

function dice(seed: number): (n: number) => number {
  let s = (seed * 7919 + 13) % 2147483647;
  return (n) => { s = (s * 48271) % 2147483647; return s % n; };
}

const idIn = (html: string) => /<!-- capture (\w+) -->/.exec(html)?.[1] ?? '';

/** The lists by the id of the capture, each item with the last tap's result and the phones that tapped it. */
type Lists = Map<string, Map<string, { on: boolean; by: Set<number> }>>;

interface Screen { key: string; id: string; items: { text: string; on: boolean }[] }

test('no history of drops, reloads and edits loses or doubles a word', async (t) => {
  const at = await shop(t);
  let tapsOnOldDrawings = 0;
  let sharedNames = 0;
  for (let h = SEED; h < SEED + HISTORIES; h++) {
    const next = dice(h);
    const phones = [phone(at.url, t), phone(at.url, t)];
    /** The list each phone has on its screen, as it was when it was drawn. */
    const screens: (Screen | null)[] = [null, null];
    const lists: Lists = new Map();
    const saved: { id: string; by: number }[] = [];
    const lines: Line[] = ['up', 'up', 'down', 'lost'];
    const steps: string[] = [];
    let words = 0;
    const fail = (what: string) => `history ${h}: ${what}\n${steps.join('\n')}`;
    const mine = () => at.inbox().filter((name) => name.startsWith(`h${h} `));

    const save = (who: number) => {
      // from a few words, so that one list often holds all of another's
      const items = ['Milk', 'Bread', 'Jam'].filter(() => next(2) === 0);
      const id = phones[who].save([`h${h} ${next(2)}:`, ...items].join('\n'), true);
      lists.set(id, new Map(items.map((w) => [w, { on: false, by: new Set() }])));
      saved.push({ id, by: who });
    };
    const look = (who: number) => {
      const { desk } = phones[who];
      const rows = desk.rows().filter((r) => lists.has(idIn(desk.open(r.key)?.html ?? '')));
      if (rows.length === 0) return;
      const { key } = rows[next(rows.length)];
      const { html, page } = desk.open(key)!;
      screens[who] = { key, id: idIn(html), items: page!.items.map(({ text, on }) => ({ text, on })) };
    };
    const tick = (who: number) => {
      if (!screens[who]) look(who);
      const screen = screens[who];
      if (!screen || screen.items.length === 0) return;
      const item = screen.items[next(screen.items.length)];
      const now = phones[who].desk.open(screen.key)?.page?.items ?? [];
      if (now[screen.items.indexOf(item)]?.text !== item.text) tapsOnOldDrawings++;
      item.on = !item.on;
      phones[who].desk.tick(screen.key, { text: item.text, nth: 0 }, item.on);
      const entry = lists.get(screen.id)!.get(item.text)!;
      entry.on = item.on;
      entry.by.add(who);
    };
    const add = (who: number) => {
      if (!screens[who]) look(who);
      const screen = screens[who];
      if (!screen) return;
      const w = `w${words++}`;
      lists.get(screen.id)!.set(w, { on: false, by: new Set() });
      phones[who].desk.add(screen.key, w);
    };
    /** The desktop puts an item at the top of a list, one on a phone's screen where there is one. */
    const elsewhere = async (of: readonly (Screen | null)[] = screens) => {
      const shown = mine().filter((name) => of.some((screen) => screen?.id === idIn(at.text(name))));
      const names = shown.length > 0 ? shown : mine();
      if (names.length === 0) return;
      const name = names[next(names.length)];
      const w = `w${words++}`;
      const { headers } = await at.client.get(`inbox/${name}`);
      const html = at.text(name);
      assert.equal((await at.client.put(`inbox/${name}`, html.replace('<ul>\n', `<ul>\n<li>\n<input type=checkbox> ${w}</li>\n`), { 'If-Match': String(headers.etag) })).status, 200);
      lists.get(idIn(html))!.set(w, { on: false, by: new Set() });
    };
    const over = async (who: number, asks: number, act: () => Promise<unknown>) => {
      phones[who].next = Array.from({ length: asks }, () => lines[next(4)]);
      await act();
      phones[who].next = [];
    };
    const acts: Record<string, (who: number) => unknown> = {
      save, look, tick, add,
      elsewhere: () => elsewhere(),
      send: (who) => over(who, 6, () => phones[who].desk.send()),
      refresh: (who) => over(who, 3, () => phones[who].desk.refresh()),
      // the phone has the new page, and its screen still the old one
      behind: async (who) => { look(who); await phones[who].desk.send(); await elsewhere([screens[who]]); await phones[who].desk.refresh(); },
      reload: (who) => { phones[who].reload(); },
    };
    const names = ['save', 'look', 'tick', 'tick', 'tick', 'add', 'send', 'send', 'refresh', 'reload', 'elsewhere', 'behind'];

    for (let i = 0; i < 18; i++) {
      const [who, act] = i < 2 ? [i, 'save'] : [next(2), names[next(names.length)]];
      steps.push(`${who} ${act}`);
      await acts[act](who);
      const there = mine().map((name) => idIn(at.text(name)));
      for (const { id, by } of saved) if (!phones[by].desk.waits(id)) assert.equal(there.filter((x) => x === id).length, 1, fail(`${id} was said to be saved`));
    }
    for (const p of phones) { p.line = 'up'; await p.desk.send(); assert.equal(p.desk.waiting(), 0, fail('something still waits')); }
    const pages = mine().map((name) => ({ id: idIn(at.text(name)), page: readCapture(at.text(name))! }));
    assert.deepEqual(pages.map(({ id }) => id).sort(), [...lists.keys()].sort(), fail('one file for each capture'));
    sharedNames += pages.length - new Set(pages.map(({ page }) => page.title)).size;
    for (const { id, page } of pages) {
      const items = lists.get(id)!;
      assert.deepEqual(page.items.map((i) => i.text).sort(), [...items.keys()].sort(), fail(id));
      for (const item of page.items) {
        const { on, by } = items.get(item.text)!;
        if (by.size < 2) assert.equal(item.on, on, fail(`${id}: ${item.text}`));
      }
    }
    for (const p of phones) assert.deepEqual(p.notices, [], fail('a notice'));
  }
  assert.ok(tapsOnOldDrawings >= 10 && sharedNames >= 20, `the histories reach both: ${tapsOnOldDrawings} taps, ${sharedNames} names`);
});
