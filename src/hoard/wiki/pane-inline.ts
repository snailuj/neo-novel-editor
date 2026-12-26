// A paragraph's inline markup, kept as written while the Wiki pane shows and edits it.
// The pane draws new elements and copies no attribute of the page's, so nothing in them
// runs, loads or styles. Each carries its source as data instead, which the pane's saves
// write back (wiki/pane-edit.ts innerHtml): a tag around words its opening tag, and a
// piece typed around but not in (a link, an image, a script, an empty element) all of
// its bytes. The DOM keeps neither a tag's quoting nor its case, so both come from the
// file, found by numbering its tags before it is parsed.
import { escapeHtml, markup } from '../../librarian/html-note.ts';

/** On an element the pane drew around words: the page's opening tag for it, as written. */
export const TAG_SOURCE = 'data-hoard-tag';
const AT = 'data-hoard-at';
const VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/;
// elements whose content is not words to type in
const WHOLE = /^(?:script|style|template|textarea|title|iframe|noscript|xmp|noembed|noframes|select|object|video|audio|canvas|button|svg|math)$/;

export interface Source {
  /** Its opening tag, as written. */
  open: string;
  /** All of it, from that tag to the end of its closing one. */
  whole: string;
}

/** The page with each opening tag numbered, and the source of an element parsed from it. */
export function numbered(html: string): { html: string; sourceOf(element: Element): Source } {
  const sources: Source[] = [];
  let opened: { tag: string; at: number; source: Source }[] = [];
  let out = '';
  let copied = 0;
  for (const m of markup(html)) {
    if (!m.tag) continue;
    if (m.closes) {
      const i = opened.findLastIndex((o) => o.tag === m.tag);
      if (i === -1) continue;
      opened[i]!.source.whole = html.slice(opened[i]!.at, m.end);
      opened = opened.slice(0, i);
      continue;
    }
    const name = m.at + 1 + m.tag.length;
    const done = m.silent || VOID.test(m.tag);
    const source = { open: html.slice(m.at, name + m.attrs.length + 1), whole: done ? html.slice(m.at, m.end) : '' };
    if (!done) opened.push({ tag: m.tag, at: m.at, source });
    out += `${html.slice(copied, name)} ${AT}="${sources.length}"`;
    copied = name;
    sources.push(source);
  }
  return {
    html: out + html.slice(copied),
    sourceOf(element) {
      // an element the parser made of no tag, or of one never closed, as it serialises it
      const source = sources[Number(element.getAttribute(AT) ?? -1)];
      return {
        open: source?.open ?? `<${element.localName}>`,
        whole: source?.whole || element.outerHTML.replace(/ data-hoard-at="\d+"/g, ''),
      };
    },
  };
}

/** The name a tag was opened with, for the tag that closes it. */
export const tagName = (open: string): string => /^<([^\s/>]+)/.exec(open)![1]!;

/**
 * What a parsed element holds after a change, as its page spells it: an element the change
 * left as it was (was, its outerHTML before) as its bytes, one it reached as the tag it
 * opened with around what it now holds.
 */
export function innerAsWritten(element: Element, sourceOf: (element: Element) => Source, was: ReadonlyMap<Element, string>): string {
  const raw = /^(?:script|style)$/.test(element.localName);
  return [...element.childNodes].map((child) => {
    if (child.nodeType === child.COMMENT_NODE) return `<!--${child.textContent}-->`;
    if (child.nodeType !== child.ELEMENT_NODE) return raw ? child.textContent : escapeHtml(child.textContent ?? '');
    const kid = child as Element;
    const { open, whole } = sourceOf(kid);
    if (was.get(kid) === kid.outerHTML || VOID.test(kid.localName)) return whole;
    return `${open}${innerAsWritten(kid, sourceOf, was)}</${tagName(open)}>`;
  }).join('');
}

/** Whether an element is drawn as one piece: its content is not the writer's words, or it has none. */
export const heldWhole = (element: Element): boolean => WHOLE.test(element.localName)
  || (element.localName !== 'br' && !element.textContent && !element.querySelector('br, img, a'));
