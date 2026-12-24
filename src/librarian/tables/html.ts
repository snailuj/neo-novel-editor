// The comments and tags of an HTML note, in order, for what a table region needs of them:
// its marker comments, the callouts around it and the cells of its table. Pure.
import { decode } from '../html-note.ts';

export interface Token {
  at: number;
  end: number;
  /** A comment's words, or null for a tag. */
  comment: string | null;
  tag: string;
  closing: boolean;
  attrs: string;
}

// Attribute values are read as values, so a marker written inside one is no comment.
const TOKEN = /<!--([\s\S]*?)(?:-->|$)|<(\/?)([a-z][a-z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
/** Elements whose content is not markup. */
const SILENT = new Set(['script', 'style', 'template', 'title', 'noscript', 'textarea']);

export function* tokens(html: string): Generator<Token> {
  const re = new RegExp(TOKEN.source, TOKEN.flags);
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const tag = m[3]?.toLowerCase() ?? '';
    const closing = m[2] === '/';
    yield { at: m.index, end: re.lastIndex, comment: m[1] ?? null, tag, closing, attrs: m[4] ?? '' };
    if (closing || !SILENT.has(tag)) continue;
    const close = new RegExp(`</${tag}\\s*>`, 'gi');
    close.lastIndex = re.lastIndex;
    re.lastIndex = close.exec(html) ? close.lastIndex : html.length;
  }
}

export function attr(attrs: string, name: string): string | null {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(attrs);
  return m ? decode(m[1] ?? m[2] ?? m[3] ?? '') : null;
}
