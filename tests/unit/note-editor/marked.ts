// "|" marks the cursor, or the two ends of a selection.
export function marked(text: string): { source: string; from: number; to: number } {
  const from = text.indexOf("|");
  const second = text.indexOf("|", from + 1);
  const source = text.replaceAll("|", "");
  return { source, from, to: second < 0 ? from : second - 1 };
}

export function withCursor(source: string, cursor: number): string {
  return `${source.slice(0, cursor)}|${source.slice(cursor)}`;
}
