// What the tray reads out of scribe's text.txt.

/** `text` is what comes before the last line of three hyphens, `remarks` the non-empty lines after it. */
export function transcriptOf(whole: string | null): { text: string | null; remarks: string[] } {
  if (whole === null) return { text: null, remarks: [] };
  const lines = whole.split(/\r?\n/);
  const cut = lines.lastIndexOf('---');
  const [before, after] = cut === -1 ? [lines, []] : [lines.slice(0, cut), lines.slice(cut + 1)];
  return { text: before.join('\n').replace(/\n+$/, ''), remarks: after.filter((line) => line.trim() !== '') };
}
