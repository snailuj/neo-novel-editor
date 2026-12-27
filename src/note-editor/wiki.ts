// A link typed as [[Name]] or [[Name|words]], which is how a note nobody has made yet is
// linked. Its brackets are read as the two tags of an inline element, so they are hidden
// like tags, and an edit that keeps tags balanced keeps them whole. What counts as a link
// is the librarian's grammar, and like the reading view it takes none from inside code, a
// preformatted block or another link.

import { maskCodeSpans, WIKILINK } from '../librarian/links.ts';
import type { Elem, Model, Run } from './model.ts';
import { decodeEntity } from './render.ts';

/** The tag of a typed link: no HTML element can be called this. */
export const WIKI = "[[";

/** True for [[Name]], whose words are its name. */
export const isBareWiki = (elem: Elem): boolean => elem.tag === WIKI && elem.openTo - elem.from === WIKI.length;

const TAG = "\u0001"; // markup, which may stand among a link's words but not in its name
const CODE = "\u0002"; // code, which a link may not touch
const REST = "\u0003"; // the rest of a character reference
const OPENING = "\u0004"; // a "[" written as a reference: part of a name, never of the link's brackets

/** A run's source with markup and code blanked and references read, every offset unmoved. */
function masked(model: Model, run: Run): string {
  const chars = model.source.slice(run.from, run.to).split("");
  const blank = (from: number, to: number, by: string) => {
    for (let i = Math.max(from, run.from); i < Math.min(to, run.to); i++) chars[i - run.from] = by;
  };
  for (const e of run.inlines) {
    if (e.tag === WIKI) continue;
    if (e.tag === "code") blank(e.from, e.to, CODE);
    else if (e.role === "atom" || e.isVoid) blank(e.from, e.to, TAG);
    else {
      blank(e.from, e.openTo, TAG);
      blank(e.closeFrom, e.to, TAG);
    }
  }
  for (const c of model.comments) blank(c.from, c.to, TAG);
  const text = chars.join("").replace(/&(?:#\d+|#[xX][\da-fA-F]+|[a-zA-Z][a-zA-Z\d]*);/g, (reference) => {
    const char = decodeEntity(reference);
    // The reading view would take a "]" for the end of the link, which cannot be drawn here.
    const standsFor = char === "]" ? CODE : char === "[" ? OPENING : char;
    return standsFor + REST.repeat(reference.length - standsFor.length);
  });
  // A "[[" with another before any "]]" is just text: the link starts at the last one.
  return text.replace(/\[\[(?=(?:(?!\]\]).)*?\[\[)/g, REST.repeat(WIKI.length));
}

interface Found {
  from: number;
  openTo: number;
  closeFrom: number;
  to: number;
  name: string;
}

/** Where a match of the grammar puts a link, or null when it is not one the editor draws. */
function found(run: Run, m: RegExpExecArray): Found | null {
  const [whole] = m;
  const { embed, target, display } = m.groups!;
  if (embed || whole.includes(CODE) || target!.includes(TAG)) return null;
  const from = run.from + m.index;
  const to = from + whole.length;
  let words = display === undefined ? WIKI.length : whole.length - WIKI.length - display.length + display.indexOf("|") + 1;
  while (whole[words] === REST) words++; // the bar was a reference
  const seen = whole.slice(words, -WIKI.length);
  // A bare name is all words, its heading included, so none of it may be markup.
  if (display === undefined && seen.includes(TAG)) return null;
  if (seen.replaceAll(TAG, "").replaceAll(REST, "") === "") return null;
  const name = target!.replaceAll(REST, "").replaceAll(OPENING, "[").trim();
  return name ? { from, openTo: from + words, closeFrom: to - WIKI.length, to, name } : null;
}

const place = (list: Elem[], elem: Elem): void => {
  const at = list.findIndex((e) => e.from > elem.from);
  list.splice(at < 0 ? list.length : at, 0, elem);
};

/** A run's typed links, read afresh. Those already in the model change nothing. */
function linksOf(model: Model, run: Run): Found[] {
  if (run.pre || !model.source.slice(run.from, run.to).includes(WIKI)) return [];
  const links: Found[] = [];
  for (const m of maskCodeSpans(masked(model, run)).matchAll(WIKILINK)) {
    const link = found(run, m as RegExpExecArray);
    if (link && fits(run, link)) links.push(link);
  }
  return links;
}

const touching = (run: Run, at: Found): Elem[] => run.inlines.filter((e) => e.tag !== WIKI && e.from < at.to && e.to > at.from);
const isAround = (e: Elem, at: Found): boolean => e.openTo <= at.from && at.to <= e.closeFrom;

/** Brackets that cross a tag are not a link, and there is no link inside a link. */
const fits = (run: Run, at: Found): boolean =>
  touching(run, at).every((e) => (isAround(e, at) ? e.tag !== "a" : e.from >= at.openTo && e.to <= at.closeFrom));

/** Puts a link into the tree, between what surrounds it and what its words hold. */
function add(model: Model, run: Run, link: Found): void {
  const { name, ...at } = link;
  const near = touching(run, link);
  const inside = near.filter((e) => !isAround(e, link));
  const parent = near.findLast((e) => isAround(e, link)) ?? run.block;
  const elem: Elem = { tag: WIKI, role: "inline", ...at, closed: true, isVoid: false, attrs: { name }, attrRanges: {}, parent, children: [] };
  elem.children = parent.children.filter((c) => inside.includes(c));
  for (const child of elem.children) child.parent = elem;
  parent.children = parent.children.filter((c) => !inside.includes(c));
  for (const list of [parent.children, run.inlines, model.elements]) place(list, elem);
}

/** Whether the reading view, which looks for links in a paragraph's text, takes what stands at a place in it for a link to a name. */
export const readsAs = (text: string, at: number, link: string, name: string): boolean =>
  [...maskCodeSpans(text).matchAll(WIKILINK)].some((m) => !m.groups!["embed"] && m.index === at && m[0].length === link.length && m.groups!["target"]!.trim() === name);

/** Adds the typed links to a model that has just been read. */
export function addTypedLinks(model: Model): void {
  for (const run of model.runs) for (const link of linksOf(model, run)) add(model, run, link);
}

/** The model as it is when no typed link is drawn: their brackets are letters like any others. */
export function withoutTypedLinks(model: Model): Model {
  const others = (list: Elem[]): Elem[] => list.filter((e) => e.tag !== WIKI);
  const elements = others(model.elements);
  if (elements.length === model.elements.length) return model;
  return { ...model, elements, runs: model.runs.map((run) => ({ ...run, inlines: others(run.inlines) })) };
}

/** True when the typed links a run holds are those a fresh read would find in it. */
export function typedLinksHold(model: Model, run: Run): boolean {
  const held = run.inlines.filter((e) => e.tag === WIKI);
  const read = linksOf(model, run);
  return held.length === read.length && held.every((e, i) => {
    const link = read[i]!;
    return e.from === link.from && e.openTo === link.openTo && e.closeFrom === link.closeFrom && e.to === link.to && e.attrs["name"] === link.name;
  });
}
