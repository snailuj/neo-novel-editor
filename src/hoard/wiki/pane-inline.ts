// A paragraph's inline markup, kept as written while the Wiki pane shows and edits it.
// The pane draws new elements and copies no attribute of the page's, so nothing in them
// runs, loads or styles. Each carries its source as data instead, which the pane's saves
// write back (wiki/pane-edit.ts innerHtml). A tag's quoting and case are only in the file,
// so both come from there, its tags matched to the elements the browser read from them.
import { markup, type Markup } from '../../librarian/html-note.ts';

/** On an element the pane drew around words: the page's opening tag for it, as written. */
export const TAG_SOURCE = 'data-hoard-tag';
/** On one drawn as plain words: those words, so that what is typed before or after them is not put in a tag the pane does not show. */
export const TAG_WORDS = 'data-hoard-words';

export interface Source {
  /** Its opening tag, as written. */
  open: string;
  /** All of it, from that tag to the end of its closing one. */
  whole: string;
}

const VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/;
// elements whose content is not words to type in
const WHOLE = /^(?:script|style|template|textarea|title|iframe|object|video|audio|canvas|button|svg|math)$/;
const HTML = 'http://www.w3.org/1999/xhtml';
const VALUES = /=\s*(?:"[^"]*"|'[^']*'|[^\s"'>][^\s>]*)/g;
const STRAY = /["'<]/;

/** The bytes of a tag or comment, or null where node is not what the browser made of just those. */
function sourceOf(node: Node | null, m: Markup, inner: string): Source | null {
  const read = node instanceof Element ? node.localName.toLowerCase() : '';
  if (!node || read !== m.tag || STRAY.test(m.attrs.replace(VALUES, ''))) return null;
  const whole = inner.slice(m.at, m.end);
  const open = whole.slice(0, m.tag.length + m.attrs.length + 2);
  if (m.tag && !m.silent) return { open, whole };
  // the browser may end a comment or a script elsewhere
  return whole.startsWith(m.tag ? `${open}${node.textContent}</` : `<!--${node.textContent}-->`) ? { open, whole } : null;
}

const holdsNothing = (node: Node, m: Markup) => !m.tag || m.silent || VOID.test(m.tag)
  || ((node as Element).namespaceURI !== HTML && m.attrs.endsWith('/'));

/**
 * The bytes of each element and comment of a parsed paragraph, or null where the browser
 * read its inner HTML otherwise than its tags stand in the file: tags misnested, unclosed
 * or with a stray quote.
 */
export function sourcesIn(p: Element, inner: string): Map<Node, Source> | null {
  const sources = new Map<Node, Source>();
  const opened: { node: Node; tag: string; at: number }[] = [];
  const walk = document.createTreeWalker(p, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_COMMENT);
  for (const m of markup(inner)) {
    if (m.closes) {
      const last = opened.pop();
      if (last?.tag !== m.tag) return null;
      sources.get(last.node)!.whole = inner.slice(last.at, m.end);
      continue;
    }
    const node = walk.nextNode();
    const source = sourceOf(node, m, inner);
    if (!node || !source || node.parentNode !== (opened.at(-1)?.node ?? p)) return null;
    sources.set(node, source);
    if (!holdsNothing(node, m)) opened.push({ node, tag: m.tag, at: m.at });
  }
  return opened.length || walk.nextNode() ? null : sources;
}

/** The name a tag was opened with, for the tag that closes it. */
export const tagName = (open: string): string => /^<([^\s/>]+)/.exec(open)![1]!;

/** Whether an element is drawn as one piece: its content is not the writer's words, or it has none. */
export const heldWhole = (element: Element): boolean => WHOLE.test(element.localName)
  || (!element.textContent && !element.querySelector('br, img, a'));
