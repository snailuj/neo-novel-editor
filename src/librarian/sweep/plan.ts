// What a sweep has still to do, from the tags one file holds and the tasks already made from
// it. A task is known by its `from:` and words, in either note, as many times over as one tag
// asks for it. A tag with a task that was made and seen to is left alone, so a card the
// writer declined does not come back. Pure, but for the record it is handed and adds to.
import { WIKILINK } from '../links.ts';
import { foldWords } from '../tasks/query.ts';
import type { Cut, Group, Node } from './find.ts';

/** On a task whose card is still to be written; a run that dies before it leaves the mark. */
export const OWED = 'card:owed';

/** For each `from:` and words, its tasks: true for one that is seen to. */
export type Ledger = Map<string, boolean[]>;

/** Words as they read once their typed links are made: what follows the pipe, else the name. */
const asMade = (words: string): string => words.replace(WIKILINK, (...match) => {
  const { embed, target, anchor = '', display = '' } = match.at(-1) as Record<string, string | undefined>;
  return embed ? match[0] : display.replace(/^\\?\|/, '').trim() || `${target}${anchor}`;
});

// the librarian making a link is not the writer changing the words
export const keyOf = (from: string, words: string): string => `${from}\0${foldWords(asMade(words))}`;

/** A task to add, and those to add under it; `why` says why its tag gets no card. */
export interface Add { words: string; why: string | null; owed: boolean; subs: Add[] }

export interface Plan { adds: Add[]; cards: Cut[] }

interface Judged { node: Node; known: boolean; subs: Judged[] }

/** Each node of a group, marked as known or not; `handled` once any of them is seen to. */
function judge(nodes: readonly Node[], from: string, ledger: Ledger, seen: Map<string, number>, handled: { yes: boolean }): Judged[] {
  return nodes.map((node) => {
    const key = keyOf(from, node.words);
    const nth = seen.get(key) ?? 0;
    seen.set(key, nth + 1);
    const held = ledger.get(key) ?? [];
    const known = nth < held.length;
    if (!known) ledger.set(key, [...held, false]);
    else if (held[nth]) handled.yes = true;
    return { node, known, subs: judge(node.subs, from, ledger, seen, handled) };
  });
}

/** The tasks to add, a new one under a task that is there already standing on its own. */
function added(judged: readonly Judged[], owed: boolean, why: string | null): Add[] {
  return judged.flatMap(({ node, known, subs }) => {
    const under = added(subs, owed, why);
    return known ? under : [{ words: node.words, owed, why, subs: under }];
  });
}

/** `refuse` says why a tag cannot have a card, or null. */
export function planOf(groups: readonly Group[], from: string, ledger: Ledger, refuse: (cut: Cut) => string | null): Plan {
  const plan: Plan = { adds: [], cards: [] };
  for (const group of groups) {
    const handled = { yes: false };
    const judged = judge(group.tasks, from, ledger, new Map(), handled);
    const answers = group.tags.map((cut) => [cut, refuse(cut)] as const);
    const able = handled.yes ? [] : answers.filter(([, why]) => why === null).map(([cut]) => cut);
    plan.cards.push(...able);
    plan.adds.push(...added(judged, able.length > 0, answers.find(([, why]) => why !== null)?.[1] ?? null));
  }
  return plan;
}
