// Typing in a field of ours without the browser's own history, which the text the writer was in has.
const LAST_WORD = /\S*\s*$/;
const NEXT_WORD = /^\s*\S*/;
/** What each kind of delete takes from before the caret, and from after it. */
const DELETES: Partial<Record<string, (before: string, after: string) => [string, string]>> = {
  deleteByCut: () => ['', ''],
  deleteContentBackward: (before) => [Array.from(before).at(-1) ?? '', ''],
  deleteContentForward: (_before, after) => ['', Array.from(after)[0] ?? ''],
  deleteWordBackward: (before) => [LAST_WORD.exec(before)![0], ''],
  deleteWordForward: (_before, after) => ['', NEXT_WORD.exec(after)![0]],
  deleteSoftLineBackward: (before) => [before, ''],
  deleteHardLineBackward: (before) => [before, ''],
};

/** Types in a field without the browser: it has one history for the whole page, where a letter typed here would end the redo of the text the writer was in. False for what is the browser's to do. */
export function typeIn(field: HTMLInputElement | HTMLTextAreaElement, e: InputEvent): boolean {
  const [from, to] = [field.selectionStart!, field.selectionEnd!];
  const taken = DELETES[e.inputType];
  if (e.isComposing || (!taken && !e.inputType.startsWith('insert'))) return false;
  e.preventDefault();
  const typed = taken ? '' : e.data ?? '';
  const words = field instanceof HTMLTextAreaElement ? typed || (/^insert(?:LineBreak|Paragraph)$/.test(e.inputType) ? '\n' : '') : typed.replace(/\s+/g, ' ');
  const [before, after] = from === to && taken ? taken(field.value.slice(0, from), field.value.slice(to)) : ['', ''];
  field.setRangeText(words, from - before.length, to + after.length, 'end');
  return true;
}
