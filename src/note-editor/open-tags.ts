// What some HTML leaves open at its end: whatever is put after it would be read as part of that.

import { defaultTreeAdapter, parse, type DefaultTreeAdapterMap } from 'parse5';

type Element = DefaultTreeAdapterMap["element"];

/** Drawn as nothing, and it takes part in what is open round it as words do. */
const PROBE = "<wbr>";

interface End {
  /** The tags left open, the last first, but for those the parser put there itself. */
  open: string[];
  /** The formats that go on into what comes after, the last first. */
  goesOn: string[];
}

/** How some HTML ends; null in the middle of a comment, a tag, or what no tag closes. */
function endOf(html: string): End | null {
  const body = "<!doctype html><body>";
  const stack: Element[] = [];
  let cutOff = false;
  const treeAdapter = {
    ...defaultTreeAdapter,
    onItemPush: (item: Element) => { stack.push(item); },
    onItemPop: (item: Element) => { stack.splice(stack.lastIndexOf(item), 1); },
  };
  parse(body + html, { treeAdapter, sourceCodeLocationInfo: true, onParseError: ({ code }) => { cutOff ||= code.startsWith("eof-"); } });
  if (cutOff) return null;
  const open = stack.filter((e) => e.tagName !== "body" && e.sourceCodeLocation?.startTag).map((e) => e.tagName).reverse();
  const found: Element[] = [];
  parse(body + html + PROBE, { treeAdapter: { ...defaultTreeAdapter, createElement(tag, ns, attrs) {
    const made = defaultTreeAdapter.createElement(tag, ns, attrs);
    if (tag === "wbr") found.push(made);
    return made;
  } } });
  const goesOn: string[] = [];
  let at = found.at(-1)?.parentNode;
  for (; at && "tagName" in at && at.tagName !== "body"; at = at.parentNode) goesOn.push(at.tagName);
  // in a <template> it is in no part of the page, and in a <select> it is not there at all
  return at?.nodeName === "body" || (open.length && !at) ? { open, goesOn } : null;
}

/** The end tags that close all that some HTML leaves open; null where none can. */
export function endTagsFor(html: string): string | null {
  const end = endOf(html);
  if (!end) return null;
  const tags = end.open.map((tag) => `</${tag}>`).join("");
  // a format can go on past the block it was opened in, and has its own end tag after that
  const formats = (tags ? endOf(html + tags) : end)?.goesOn ?? [];
  const all = tags + formats.map((tag) => `</${tag}>`).join("");
  const closed = all ? endOf(html + all) : end;
  return closed && !closed.open.length && !closed.goesOn.length ? all : null;
}
