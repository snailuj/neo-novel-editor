// The notes a link can lead to change under an open note: one is written, renamed or taken
// away elsewhere. No draft x the note list changes, and caret in a finished link x the same.
import { describe, expect, it } from './kit.ts';
import { select, tableCell } from './mount.ts';
import { atCaret, write } from './link-draft.ts';

const LINKS = '<a href="Quay.html">the quay</a> and [[Quay]]';
const looks = (box: Element) => [...box.querySelectorAll('[data-href], [data-name]')].map((el) => el.classList.contains('hne-link-missing'));

describe("the note list changes: links change look at once, and no text moves", () => {
  const places: [string, string][] = [["in a paragraph", `<p>See ${LINKS}.</p>`], ["in a table's cell", `<table><tr><td>one</td><td>${LINKS}</td></tr></table>`]];
  for (const [where, doc] of places) {
    it(where, () => {
      const { editor, town } = write(doc);
      expect(looks(editor.view.contentDOM)).toEqual([true, true]);
      town.notes.push({ title: "Quay" });
      editor.notesChanged();
      expect(looks(editor.view.contentDOM)).toEqual([false, false]);
      town.notes.pop();
      editor.notesChanged();
      expect(looks(editor.view.contentDOM)).toEqual([true, true]);
      expect(editor.getDoc()).toBe(doc);
    });
  }

  it("in the cell being typed in", () => {
    const doc = places[1]![1];
    const { editor, town } = write(doc);
    select(editor, doc.indexOf("<a"));
    expect(atCaret(editor).view).not.toBe(editor.view);
    town.notes.push({ title: "Quay" });
    editor.notesChanged();
    expect(looks(tableCell(editor, 0, 1))).toEqual([false, false]);
    expect(editor.getDoc()).toBe(doc);
  });
});
