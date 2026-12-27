// What was typed and not saved, in several tabs on one phone, any of which may be thrown away.
// Rules: every word typed is on the phone until its tab empties the box. No tab writes over
// another's words. What a tab that is gone left behind is taken up or offered, never dropped.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createDrafts, type Drafts } from '../../../src/web/capture-drafts.ts';
import { createStore, newId } from '../../../src/web/capture-store.ts';
import { PhoneStorage } from './capture-support.ts';

const SHOP = 'inbox/Shopping.html';

interface Tab { id: string; drafts: Drafts }

/** A phone's storage and the tabs open on it. A tab that is reloaded knows the id it had. */
function phone() {
  const storage = new PhoneStorage();
  const logged: string[] = [];
  const store = createStore(storage, (line) => { logged.push(line); });
  const open = new Set<string>();
  /** The place a capture has now, by the id it had on the phone. */
  const landed = new Map<string, string>();
  let clock = 0;
  return {
    storage, store, open, landed,
    async tab(before: string | null = null): Promise<Tab> {
      const id = newId();
      open.add(id);
      const drafts = createDrafts({ store, tab: id, before, home: (place) => landed.get(place) ?? place, here: async () => new Set([...open].filter((o) => o !== id)), now: () => ++clock });
      return { id, drafts };
    },
    async reload(tab: Tab): Promise<Tab> { open.delete(tab.id); return this.tab(tab.id); },
    /** Every text kept for a place, whoever's it is. */
    kept: (place: string = '') => store.names('draft').map((name) => store.get<{ place: string; text: string }>(name)!).filter((d) => d.place === place && d.text !== '').map((d) => d.text).sort(),
  };
}

test('each tab has its own draft back after a reload, for the box and for each list, whatever another tab types', async () => {
  const at = phone();
  let one = await at.tab();
  const two = await at.tab();
  one.drafts.keep('', 'A long thought', true);
  one.drafts.keep(SHOP, 'half an item', false);
  one.drafts.keep('inbox/Jobs.html', 'a job', false);
  two.drafts.keep('', 'milk', false);
  two.drafts.keep(SHOP, 'tea', false);
  for (let i = 0; i < 3; i++) {
    one = await at.reload(one);
    const { text, list } = one.drafts.take('')!;
    assert.deepEqual([text, list], ['A long thought', true]);
    assert.equal(one.drafts.take(SHOP)!.text, 'half an item');
    await one.drafts.look();
    assert.equal(one.drafts.take('inbox/Jobs.html')!.text, 'a job', 'a list opened later has its words too');
    assert.deepEqual([one.drafts.others(''), one.drafts.others(SHOP)], [0, 0], 'the other tab is open, so its words are not left over');
  }
  assert.deepEqual([at.kept(), at.kept(SHOP)], [['A long thought', 'milk'], ['half an item', 'tea']], 'and each is kept once');
});

test('a new tab takes the newest draft a tab that is gone left, and the others are offered one by one', async () => {
  const at = phone();
  for (const text of ['oldest', 'older', 'newest']) {
    const gone = await at.tab();
    gone.drafts.keep('', text, false);
    at.open.delete(gone.id);
  }
  const { drafts } = await at.tab();
  assert.equal(drafts.take(''), null, 'before it is known which tabs are open, nothing is taken');
  await drafts.look();
  assert.equal(drafts.take('')!.text, 'newest');
  assert.equal(drafts.others(''), 2);
  const seen = ['newest'];
  for (let i = 0; i < 3; i++) {
    seen.push(drafts.open('')!.text);
    assert.equal(drafts.others(''), 2, 'what was in the box is put aside in its turn');
    assert.deepEqual(at.kept(), ['newest', 'older', 'oldest']);
  }
  assert.deepEqual(seen, ['newest', 'older', 'oldest', 'newest'], 'every one comes up before any comes twice');
  drafts.keep('', '', false);
  assert.equal(drafts.others(''), 2);
  assert.ok(drafts.open(''));
  assert.equal(drafts.others(''), 1, 'an empty box puts nothing aside');
});

test('a tab that has words of its own is only offered what is left over', async () => {
  const at = phone();
  const gone = await at.tab();
  gone.drafts.keep('', 'left behind', false);
  at.open.delete(gone.id);
  const { drafts } = await at.tab();
  drafts.keep('', 'typed at once', false);
  await drafts.look();
  assert.equal(drafts.take('')!.text, 'typed at once');
  assert.equal(drafts.others(''), 1);
  assert.equal(drafts.others(SHOP), 0);
});

test('a tab copied by the browser, with its id, leaves the first tab its words', async () => {
  const at = phone();
  let first = await at.tab();
  first.drafts.keep('', 'the first', false);
  const copy = await at.tab(first.id);
  assert.equal(copy.drafts.take('')!.text, 'the first');
  await copy.drafts.look();
  copy.drafts.keep('', 'the copy', false);
  first = await at.reload(first);
  assert.equal(first.drafts.take('')!.text, 'the first');
});

test('words saved just after a reload do not come back when the old tab is found to be gone', async () => {
  const at = phone();
  let tab = await at.tab();
  tab.drafts.keep('', 'saved', false);
  tab = await at.reload(tab);
  tab.drafts.take('');
  tab.drafts.keep('', '', false);
  await tab.drafts.look();
  assert.equal(tab.drafts.take(''), null);
  assert.deepEqual([tab.drafts.others(''), at.kept()], [0, []]);
});

test('nor do they when the tab was reloaded several times, too fast to find out who was open', async () => {
  for (const visited of [true, false]) {
    const at = phone();
    let tab = await at.tab();
    tab.drafts.keep(SHOP, 'half an item', false);
    for (let i = 0; i < 3; i++) {
      tab = await at.reload(tab);
      tab.drafts.take(SHOP);
    }
    tab = await at.reload(tab);
    if (visited) {
      assert.equal(tab.drafts.take(SHOP)!.text, 'half an item');
      tab.drafts.keep(SHOP, '', false);
    }
    await tab.drafts.look();
    if (!visited) {
      assert.equal(tab.drafts.take(SHOP)!.text, 'half an item');
      tab.drafts.keep(SHOP, '', false);
    }
    assert.equal(tab.drafts.take(SHOP), null);
    assert.deepEqual([tab.drafts.others(SHOP), at.kept(SHOP)], [0, []]);
  }
});

test('words typed for a list that waited are there once it has its own name', async () => {
  const at = phone();
  const { drafts } = await at.tab();
  drafts.keep('ab12', 'half', false);
  at.landed.set('ab12', SHOP);
  assert.equal(drafts.take(SHOP)!.text, 'half');
  drafts.keep(SHOP, 'half an item', false);
  assert.deepEqual([at.kept('ab12'), at.kept(SHOP)], [[], ['half an item']]);
});

test('the switch stays as it was left, with no words beside it', async () => {
  const at = phone();
  const gone = await at.tab();
  gone.drafts.keep('', '', true);
  at.open.delete(gone.id);
  const { drafts } = await at.tab();
  await drafts.look();
  assert.deepEqual([drafts.take('')!.list, drafts.others('')], [true, 0]);
});

test('the one draft an earlier build kept is taken up', async () => {
  const at = phone();
  at.store.set('draft', { text: 'from before', list: true });
  const { drafts } = await at.tab();
  await drafts.look();
  const { text, list } = drafts.take('')!;
  assert.deepEqual([text, list], ['from before', true]);
  assert.equal(at.store.get('draft'), null);
});

test('a phone that will not store a draft holds it for as long as the page is open, and says so', async () => {
  const at = phone();
  const { drafts } = await at.tab();
  at.storage.room = 0;
  drafts.keep(SHOP, 'half an item', false);
  assert.equal(drafts.loose(), true);
  assert.equal(drafts.take(SHOP)!.text, 'half an item', 'so another list can be opened and left');
  drafts.keep(SHOP, '', false);
  assert.equal(drafts.loose(), false);
  // words another tab left are not taken off the phone unless they can be kept
  at.storage.room = Infinity;
  const gone = await at.tab();
  gone.drafts.keep('', 'left behind', false);
  at.open.delete(gone.id);
  await drafts.look();
  at.storage.room = 0;
  assert.equal(drafts.take('')!.text, 'left behind');
  assert.deepEqual([at.kept(), drafts.others(''), drafts.loose()], [['left behind'], 0, true]);
});

/** A last tab comes to every word, through the box and the button. */
async function reachesAll(at: ReturnType<typeof phone>, places: readonly string[], what: string): Promise<void> {
  const { drafts } = await at.tab();
  await drafts.look();
  for (const place of places) {
    const reached = [drafts.take(place)?.text ?? ''];
    for (let n = drafts.others(place); n > 0; n--) reached.push(drafts.open(place)!.text);
    for (const text of at.kept(place)) assert.ok(reached.includes(text), `${what}: ${text} is out of reach`);
  }
}

test('no history of tabs opened, reloaded, copied and killed loses a word that was typed', async () => {
  let seed = 5;
  const next = (n: number) => { seed = (seed * 48271) % 2147483647; return Math.floor((seed / 2147483647) * n); };
  let offered = 0;
  for (let h = 0; h < 1000; h++) {
    const at = phone();
    const places = ['', SHOP];
    /** Each open tab and what its two boxes show. */
    const tabs: { tab: Tab; box: string[] }[] = [];
    /** Every word typed and not emptied by whoever saw it. */
    const words = new Set<string>();
    const steps: string[] = [];
    /** As the page does: an empty box is filled with what a look finds for it. */
    const look = async ({ tab, box }: { tab: Tab; box: string[] }) => {
      await tab.drafts.look();
      places.forEach((place, i) => { if (box[i] === '') box[i] = tab.drafts.take(place)?.text ?? ''; });
    };
    const start = async (before: string | null, looks: boolean) => {
      const tab = await at.tab(before);
      const box = places.map((place) => tab.drafts.take(place)?.text ?? '');
      if (looks) await look({ tab, box });
      tabs.push({ tab, box });
    };
    const kill = (which: number) => { at.open.delete(tabs.splice(which, 1)[0].tab.id); };
    const acts: Record<string, (one: typeof tabs[number], p: number, i: number) => unknown> = {
      type({ tab, box }, p, i) {
        const word = `w${h}-${i}`;
        words.add(word);
        box[p] = `${box[p]} ${word}`.trim();
        tab.drafts.keep(places[p], box[p], false);
      },
      empty({ tab, box }, p) {
        for (const word of box[p].split(' ')) words.delete(word);
        box[p] = '';
        tab.drafts.keep(places[p], '', false);
      },
      new: () => start(null, next(3) > 0),
      look,
      copy: ({ tab }) => start(tab.id, next(3) > 0),
      open({ tab, box }, p) {
        offered += tab.drafts.others(places[p]);
        box[p] = tab.drafts.open(places[p])?.text ?? box[p];
      },
      kill: (one) => { kill(tabs.indexOf(one)); },
      reload: (one) => { kill(tabs.indexOf(one)); return start(one.tab.id, next(3) > 0); },
    };
    const names = ['type', 'type', 'type', 'empty', 'new', 'reload', 'copy', 'kill', 'kill', 'look', 'look', 'open', 'open'];
    await start(null, true);
    for (let i = 0; i < 25; i++) {
      const [act, which, p] = [tabs.length === 0 ? 'new' : names[next(names.length)], next(tabs.length), next(2)];
      steps.push(`${act} ${which} ${p}`);
      await acts[act](tabs[which], p, i);
      const kept = new Set(places.flatMap((place) => at.kept(place)).flatMap((text) => text.split(' ')));
      for (const word of words) assert.ok(kept.has(word), `history ${h} lost ${word}\n${steps.join('\n')}`);
    }
    for (const { tab } of tabs) at.open.delete(tab.id);
    await reachesAll(at, places, `history ${h}`);
  }
  assert.ok(offered > 100, 'the histories reach words that are left over');
});
