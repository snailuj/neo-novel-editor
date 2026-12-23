// What the inbox reads by pattern, ported from hoard's commit gate (guard.py): lines that
// look like they hold a credential, and the lines of a tag wall or `Key:: value` block.
// The secret patterns are the gate's own, so a sweep and the commit after it agree.
// Public knowledge all of it. Pure.
import { decode } from '../html-note.ts';
import { pyStrip, splitlines } from '../py.ts';

const SECRET_TOKEN = new RegExp([
  String.raw`(?<![\p{L}\p{N}_-])sk-(ant-)?[0-9A-Za-z_\-]{12,}`,
  String.raw`AKIA[0-9A-Z]{16}`,
  String.raw`ghp_[0-9A-Za-z]{20,}`,
  String.raw`github_pat_[0-9A-Za-z_]{20,}`,
  String.raw`-----BEGIN [A-Z ]*PRIVATE KEY-----`,
].join('|'), 'u');
const SECRET_ASSIGN = /(?<![\p{L}\p{N}_])(api[_-]?key|password|token|secret)(?![\p{L}\p{N}_])\s*[:=]\s*(\S.*)/iu;
// Values that are not credentials: placeholders, variables, paths, words about them.
const PLACEHOLDER = /^([x.]{3,}|<[^>]+>|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|REDACTED|example(?![\p{L}\p{N}_]).*|~\/?\.[\w/.-]+|\/[\w/.-]+|e\.g\..*)$/iu;
const MIN_SECRET_LENGTH = 12;

function looksSecret(line: string): boolean {
  if (SECRET_TOKEN.test(line)) return true;
  const value = SECRET_ASSIGN.exec(line)?.[2];
  if (value === undefined) return false;
  const bare = pyStrip(value, '"\'`');
  return [...bare].length >= MIN_SECRET_LENGTH && !PLACEHOLDER.test(bare);
}

/** The lines, from 1, that look like they hold a credential. Numbers only: the value stays where it is. */
export function secretLines(text: string): number[] {
  return splitlines(text).flatMap((line, i) => (looksSecret(line) ? [i + 1] : []));
}

const WALL_ITEMS = String.raw`(?:#[^\s#]+|\[\[[^\]]*\]\])(?:\s+(?:#[^\s#]+|\[\[[^\]]*\]\]))*`;
const WALL_LINE = new RegExp(String.raw`^(?:[A-Za-z][\p{L}\p{N}_ -]*:\s+)?${WALL_ITEMS}$`, 'u');
const FIELD_LINE = /^[A-Za-z][\p{L}\p{N}_ -]*::(?:\s|$)/u;

/** Whether a line is metadata: tags and links alone, or one `Key:: value` field. */
export function isWallLine(line: string): boolean {
  return WALL_LINE.test(pyStrip(line)) || FIELD_LINE.test(line);
}

// The gate reads a wall taken from an HTML note more narrowly than the inbox finds one
// (guard.py `_html_wall`, `_is_html_wall`): whole paragraphs, their line breaks and links.
const HTML_TOP = /^\s*(?:<body\b[^>]*>)?\s*(?:<h1\b[^>]*>(?:(?!<\/h1)[\s\S])*<\/h1\s*>)?\s*$/i;
const HTML_PARAGRAPHS = /^\s*(?:<p\b[^>]*>(?:(?!<\/?p\b)[\s\S])*<\/p\s*>\s*)+$/i;
const HTML_BREAK = /<\/?p\b[^>]*>|<br\s*\/?>/gi;
const HTML_LINK = /<a\b[^>]*>((?:(?!<\/?a\b)[\s\S])*)<\/a\s*>/gi;

/** Whether the gate takes `removed`, with `before` above it from the body tag on, as a tag wall moved out. */
export function gateTakesWall(before: string, removed: string): boolean {
  if (!HTML_TOP.test(before) || !HTML_PARAGRAPHS.test(removed)) return false;
  const lines = splitlines(decode(removed.replace(HTML_BREAK, '\n').replace(HTML_LINK, '[[$1]]'))).filter((l) => pyStrip(l));
  return lines.length > 0 && lines.every(isWallLine);
}
