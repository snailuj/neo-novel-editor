// Where a note's saving is told (its states are in save-line.ts): a word in the line under the
// title, or in the toolbar while that line is out of sight or a phone's note is typed in; and a
// card under the title for what the writer must know or choose.
//
// Text-Stands-Still: a card that comes while the keyboard is in the text, or in the note's
// properties (note-properties.ts), stands over the column and not in it, under the toolbar, or
// lower down where it would cover the line being typed or the properties.
// Where a small screen has no room for it clear of all the properties, it is clear of the one open.
// With room for neither, on a small phone, the line is scrolled clear of it, once. Once the typing
// ends it goes into the column, above the text, where scrolling brings all there is into sight.
// What else comes or goes above the text is made up for by scrolling, and by empty room where the
// column cannot be scrolled so far, until another note is shown. So is what comes while a phone's
// note is read, where a box can be ticked, once it is part way down or a line of it has been pressed:
// the card in the column sticks under the toolbar. There the line last pressed stands still, or else the
// first in sight, as what a save merges in above it would move it under the next tap.
import { EditorView } from '@codemirror/view';
import { t } from '../say.ts';
import { SAME_WORDS, shownAs, type LostLine, type SaveState } from './save-line.ts';

const el = (tag: string, className: string, words = '') => Object.assign(document.createElement(tag), { className, textContent: words });
/** Pixels of the page's side that its toolbar covers. */
const BAR = 44;
/** How soon after the card came or moved a press on its buttons was meant for what was there before. */
const JUST = 500;
/** How much of the line under the title shows before the word goes back there. */
const BACK = 0.9;
/** Pixels to spare at the end: the editor keeps a column that is at its very end there, whatever changes. */
const END = 8;

const WORDS: Partial<Record<SaveState, () => string>> = {
  editing: () => t('Editing'),
  saving: () => t('Saving…'),
  failed: () => t('Not saved'),
  offline: () => t('Offline'),
  gone: () => t('No longer in your vault'),
  choose: () => t('Not saved: choose which text to keep'),
};

/** `box`: the note's editor. `bar`: the control in the toolbar that the word goes before. `isOpen`: whether a note is shown. `typedIn`: whether a phone's note is typed in. `read`: whether it is only read, where a box can still be ticked. */
export function startSaveCard(at: { box: HTMLElement; bar: HTMLElement; isOpen(): boolean; typedIn(): boolean; read(): boolean }) {
  const { box, bar } = at;
  const word = el('span', 'hoard-note-save');
  const remark = el('span', 'hoard-note-remark');
  remark.hidden = true;
  const card = el('div', 'hoard-note-card');
  card.hidden = true;
  const texts = el('div', 'hoard-note-texts');
  texts.hidden = true;
  const asks = el('div', 'hoard-note-asks');
  const room = el('div', 'hoard-note-room');
  // over the properties too, which stand still with the text
  const block = () => inner().querySelector<HTMLElement>('.hoard-props');
  const inBlock = () => !!block()?.contains(document.activeElement);
  const typing = () => box.contains(document.activeElement) || inBlock();
  const inner = () => box.parentElement!;
  const scroller = () => box.closest<HTMLElement>('.hoard-col-scroll');
  /** What the window's zoom makes of a pixel here. */
  const zoom = () => box.currentCSSZoom ?? 1;
  const isOver = () => !card.hidden && card.classList.contains('over');
  let pressed: Element | null = null;
  box.addEventListener('pointerdown', (e) => { pressed = (e.target as Element).closest('.cm-line'); }, true);
  /** Whether a line shows whole, below the toolbar. */
  function inSight(line: Element): boolean {
    const side = scroller()?.getBoundingClientRect();
    const { top, bottom } = line.getBoundingClientRect();
    return !!side && line.isConnected && top >= side.top + BAR && bottom <= side.bottom;
  }
  /** Read part way down, what is above the text is out of sight; and a finger may be on its way back to a line. */
  const readingOn = () => at.read() && (box.getBoundingClientRect().top < (scroller()?.getBoundingClientRect().top ?? 0) + BAR || (!!pressed && inSight(pressed)));
  const holds = () => typing() || readingOn();

  let stoodAt = '';
  let movedAt = 0;
  /** Where its buttons are now, in what it is placed in, so that scrolling moves nothing. */
  function stood() {
    const where = card.hidden ? '' : `${card.className} ${card.offsetTop + asks.offsetTop}`;
    if (where !== stoodAt) movedAt = performance.now();
    stoodAt = where;
  }
  let isTooSoon = false;
  asks.addEventListener('mousedown', (e) => { isTooSoon = e.timeStamp - movedAt < JUST; }, true);
  // a key's click has no count
  asks.addEventListener('click', (e) => { if (e.detail && isTooSoon) e.stopPropagation(); }, true);

  // ---- the word ---------------------------------------------------------------------------
  let words = '';
  let shorter = '';
  let isLineSeen = true;
  let line: Element | null = null;
  let watch: IntersectionObserver | null = null;
  const isUp = () => word.nextSibling === bar;
  /** The line under the title, which is another part's (note-panel.ts) and comes after this, is looked for and watched. */
  function findLine() {
    const meta = inner().querySelector('.hoard-note-meta');
    if (meta !== line) {
      watch?.disconnect();
      line = meta;
      // gone once none of it shows, and back once nearly all does: the word itself makes the line taller, and would send it to and fro
      watch = new IntersectionObserver((seen) => {
        const { isIntersecting, intersectionRatio } = seen.at(-1)!;
        isLineSeen = isIntersecting && (isLineSeen || intersectionRatio >= BACK);
        place();
      }, { root: scroller(), rootMargin: `-${BAR}px 0px 0px 0px`, threshold: [0, BACK] });
      if (line) watch.observe(line);
    }
  }
  function place() {
    findLine();
    // said of a note only. Beside a wiki page it stays where it is: a node that leaves the document ends the browser's undo step, mid-word
    if (!at.isOpen()) {
      word.hidden = true;
      if (word.textContent) word.textContent = '';
      return;
    }
    const up = !line || !isLineSeen || at.typedIn() || (isOver() && !card.classList.contains('foot'));
    const says = up ? shorter : words;
    if (word.textContent !== says) word.textContent = says;
    // on a phone it has the room of Back and Forward, which it is to have only while it says something or the note is typed in
    word.hidden = up && !says && !at.typedIn();
    if (up && !isUp()) bar.before(word);
    else if (!up && word.parentElement !== line) line!.append(word);
  }

  // ---- the card ---------------------------------------------------------------------------
  /** The line the keyboard is at, in a table's cell too. */
  function caret(): DOMRect | null {
    const at = getSelection();
    const spot = at?.rangeCount ? at.getRangeAt(0).getBoundingClientRect() : null;
    if (spot?.height) return spot;
    // an empty line has no letter to measure
    const node = at?.focusNode;
    return (node instanceof Element ? node : node?.parentElement)?.getBoundingClientRect() ?? null;
  }
  /** Below the text: at the foot of the window, or under the last line of a short note. */
  function toFoot() {
    card.classList.add('foot');
    const spare = card.getBoundingClientRect().top - box.getBoundingClientRect().bottom;
    if (spare > 0) card.style.insetBlockEnd = `${parseFloat(getComputedStyle(card).insetBlockEnd) + spare / zoom()}px`;
  }
  /** The card, over the text or in its place above it, where it leaves the line being typed in sight. */
  function stand() {
    isPlaced = true;
    if (isOver()) dodge();
    place();
    stood();
  }
  const covers = (part: { top: number; bottom: number } | null) => {
    const { top, bottom } = card.getBoundingClientRect();
    return !!part && part.top < bottom && part.bottom > top;
  };
  /** The property that the keyboard is in, with the list under it. */
  function field() {
    const parts = [document.activeElement?.closest('.hoard-prop'), block()?.querySelector('.hoard-props-tray')].flatMap((part) => part?.getBoundingClientRect() ?? []);
    return parts.length ? { top: parts[0]!.top, bottom: Math.max(...parts.map(({ bottom }) => bottom)) } : null;
  }
  /** Lower down, where it would cover the line being typed, or any of the properties while one is changed. */
  function dodge() {
    const line = inBlock() ? block()!.getBoundingClientRect() : caret();
    if (!line || !covers(line)) return;
    toFoot();
    if (inBlock()) {
      // with room for it neither above them nor below, the one being changed is what it leaves clear
      if (covers(field())) card.classList.remove('foot');
      return;
    }
    // with room neither above nor below, the line is brought clear of it, as the next letter would bring it
    const under = line.bottom - card.getBoundingClientRect().top;
    if (under > 0 && line.top - under > (bar.parentElement?.getBoundingClientRect().bottom ?? 0)) scroll(under / zoom());
  }

  /** Scrolls the column, which is made long enough for it; how far it went. */
  function scroll(by: number): number {
    const column = scroller();
    if (!column) return 0;
    const from = column.scrollTop;
    if (by > 0) inner().style.minBlockSize = `${Math.ceil(column.clientHeight + from + by) + END}px`;
    column.scrollTop = from + by;
    return column.scrollTop - from;
  }

  /** The text brought back up or down by so much. */
  function bringBack(by: number) {
    const had = room.offsetHeight;
    // down: the room left by what went is filled first. Up: what cannot be scrolled back leaves its room
    const fills = Math.min(had, Math.max(0, by));
    const left = by - fills - scroll(by - fills);
    if (fills || left < 0) room.style.blockSize = `${had - fills - Math.min(0, left)}px`;
  }

  const boxTop = () => box.getBoundingClientRect().top;
  let depth = 0;
  let isPlaced = true;
  /** The card is given its place once the text is back in its own. */
  function still(draw: () => void) {
    depth++;
    try { hold(draw); } finally { depth--; }
    if (!depth && !isPlaced) stand();
  }
  /** How far down the property with the keyboard in it is, drawn anew or not; NaN once the note has it no more. */
  function fieldTop(): () => number {
    const cell = document.activeElement?.closest<HTMLElement>('.hoard-prop');
    const key = cell?.dataset['key'];
    const now = () => (!cell || cell.isConnected ? cell ?? block() : [...block()!.querySelectorAll<HTMLElement>('.hoard-prop')].find((one) => one.dataset['key'] === key));
    return () => now()?.getBoundingClientRect().top ?? NaN;
  }
  /** How far down what the keyboard is in is: the line being typed while that is in sight, or the property. */
  function heldTop(): () => number {
    if (inBlock()) return fieldTop();
    const [line, side] = [caret(), scroller()?.getBoundingClientRect()];
    return line && side && line.top >= side.top && line.bottom <= side.bottom ? () => caret()?.top ?? boxTop() : boxTop;
  }
  /** How far the note that is read has moved since this was asked: its line last pressed, or else its first in sight that is still drawn. */
  function movedSince(): () => number {
    const held = [...(pressed ? [pressed] : []), ...box.querySelectorAll('.cm-line')].filter(inSight)
      .map((line) => ({ line, top: line.getBoundingClientRect().top }));
    const from = boxTop();
    return () => {
      const one = held.find(({ line }) => line.isConnected);
      return one ? one.line.getBoundingClientRect().top - one.top : boxTop() - from;
    };
  }
  /** The same while the note is typed in, by where the keyboard is. */
  function movedUnderKeys(): () => number {
    const top = heldTop();
    const was = top();
    return () => top() - was;
  }
  /** What changes in the text or above it, with what the keyboard is in, or what is read, left where it is. */
  function hold(draw: () => void) {
    if (!holds()) {
      draw();
      return;
    }
    // the keyboard on a box of a note that is read is at no line being typed
    const moved = at.read() && !inBlock() ? movedSince() : movedUnderKeys();
    draw();
    // again, as room put between two margins parts them
    for (let n = 0; n < 2 && Math.abs(moved()) >= 0.5; n++) bringBack(moved() / zoom());
  }

  const part = (name: string, lines: readonly LostLine[]) => {
    const words = el('div', 'hoard-note-text', lines.map(shownAs).join('\n') || t('Nothing: the lines were taken out.'));
    // it scrolls when long, which a keyboard is to do too
    words.tabIndex = 0;
    words.setAttribute('role', 'group');
    words.setAttribute('aria-label', name);
    return [el('p', 'hoard-pane-mode-text', name), words];
  };
  function bothTexts(both: readonly (readonly LostLine[])[] | null): HTMLElement[] {
    if (!both) return [];
    const same = both.flat().some(({ html }) => html) ? [el('p', 'hoard-pane-mode-text', SAME_WORDS())] : [];
    return [...same, ...part(t('You typed'), both[0]!), ...part(t('The file says'), both[1]!)];
  }
  const read = (parts: Iterable<Element>) => [...parts].map(({ textContent }) => textContent).join('\n');

  /** Said where the word is as it comes, for that has no room for it in a toolbar. */
  function say(words: string) {
    if (remark.textContent === words) return;
    remark.textContent = words;
    remark.hidden = !words;
    if (isUp()) card.append(remark);
    else word.after(remark);
  }

  interface Now { saved: string; remark: string; both: readonly (readonly LostLine[])[] | null }
  let about = '';
  let drawn: [SaveState, Now] = ['', { saved: '', remark: '', both: null }];
  function draw(state: SaveState, now: Now) {
    drawn = [state, now];
    const isAsking = ['failed', 'choose', 'gone'].includes(state);
    words = state === 'saved' ? now.saved : WORDS[state]?.() ?? '';
    // a toolbar has little room, and the card says the rest: a file that is gone, or two texts
    shorter = isAsking ? WORDS.failed!() : words;
    const next = bothTexts(now.both);
    if (read(next) !== read(texts.children)) texts.replaceChildren(...next);
    texts.hidden = !next.length;
    say(isAsking || state === 'offline' ? '' : now.remark);
    const what = isAsking ? state : !remark.hidden && remark.parentElement === card ? 'remark' : '';
    card.hidden = !what;
    asks.hidden = !isAsking;
    card.classList.toggle('asks', isAsking);
    card.classList.toggle('both', !!next.length);
    if (what && what !== about) {
      isPlaced = false;
      card.classList.remove('foot');
      card.classList.toggle('over', typing());
      card.style.insetBlock = '';
    }
    about = what;
    if (!depth && !isPlaced) stand();
    else place();
    stood();
  }

  /** The typing has ended, and nobody is at the card: it has no more reason to stand over the page. */
  function settle() {
    if (!isOver() || typing() || card.contains(document.activeElement)) return;
    const [was, isAtTop] = [boxTop(), !scroller()?.scrollTop];
    card.classList.remove('over', 'foot');
    card.style.insetBlock = '';
    // the word's place first, which what is said beside it goes by
    place();
    remark.textContent = '';
    draw(...drawn);
    // from the top of the note its title stays in sight, and further down the text stays where it is
    if (!isAtTop) bringBack((boxTop() - was) / zoom());
  }
  // a moment later, by when it is known where the keyboard went
  inner().addEventListener('focusout', () => { setTimeout(settle, 0); });
  // a card that came while the text was typed in may lie over the property gone to
  inner().addEventListener('focusin', () => {
    if (isOver() && inBlock()) dodge();
    stood();
  });

  return {
    /** Goes above all that is to stand still. */
    room,
    /** What is to be read and pressed there, from the top. */
    fill(says: readonly HTMLElement[], buttons: readonly HTMLElement[]) {
      asks.append(...buttons);
      card.append(...says, texts, asks);
    },
    card,
    typing,
    still,
    /** `saved`: when it was, in words. `remark`: what else is said for a while. `both`: the two texts to choose from. */
    draw,
    /** Another note: what the last one left above its text goes. */
    clear() {
      room.style.blockSize = '';
      inner().style.minBlockSize = '';
    },
    /** The line the writer is on is kept from under the card. */
    margins: EditorView.scrollMargins.of(() => {
      const side = scroller()?.getBoundingClientRect();
      if (card.hidden || !side) return null;
      const { top, bottom } = card.getBoundingClientRect();
      return card.classList.contains('foot') ? { bottom: Math.max(0, side.bottom - top) } : { top: Math.max(0, bottom - side.top) };
    }),
  };
}
