// The review of the writer's suggestions, on a page shown in the page column
// (marks/pane-marks.ts) or in a chapter (chapters.ts), each of which passes in how its page
// is read and changed.
//
// The librarian reviews a suggestion against the page as it is now (rules.ts): it
// applies an accepted change as its own edit, or flags it with its reason as a comment.
// A flagged suggestion is the writer's to accept anyway, as their own edit, or withdraw.
// An open suggestion on the writer's own page (an imported one, say) is theirs to accept
// or reject.
//
// A suggestion that a clash of two devices left swaps whole paragraphs (marks/swap.ts), and
// is the writer's to answer on every page. What a card offers follows from its mark and the
// page. "Same" is letter for letter; nothing is ever replaced because it is alike.
//
//   mark      the page                             the card offers
//   waiting   has the paragraphs it would replace  Accept, Reject
//   waiting   reads as the card asks there         Close card, which leaves the page alone
//   waiting   has neither                          Add as new paragraph, Reject
//   answered  any                                  Open again, which leaves the page alone
//
// Nothing here remembers what a press did. So a change that went off the page again, by an
// undo or because the chapter could not be saved and was read from its file, is offered again,
// and Close card never leaves the words on a closed card alone. The cost: when a card could not
// be closed after words went in where the page then does not read as it asks (an addition
// elsewhere, words in a paragraph, words typed on since), a second press can put them in twice.
// The section says so, and one undo takes them out.
//
// The page goes to its file before its card is closed. Close card is for a page whose file
// reads as the card asks (marks/store.ts), and a server opens the card again when its own copy
// does not (server/merge/unread.ts): a device shows its own words from before the clash until
// the server's page reaches it, and they are about to leave that page.
//
// An answer is for the words the card showed: other words that reached it since stay open.
// Every answer can be taken back: the change on the page by the writer's own undo, which
// nothing here watches, and the answer by Open again.
import type { Mark, MarkState } from '../../generated/hoard-marks-v1.js';
import { askedBy, asksSame, isSuggestion } from '../marks/model.ts';
import type { StateAnswer } from '../marks/store.ts';
import { isSwap } from '../marks/swap.ts';
import { reviewSuggestion } from './rules.ts';

interface Pages { get(target: string): string | undefined }
interface Place { pIdx: number; off: number; len: number }

export interface CardAction {
  label: string;
  run: () => Promise<void>;
}

/** How a suggestion's page is: it has the words to change, or the change already, or neither. */
export type Stands = 'same' | 'done' | null;

export interface ReviewedPage {
  /** The book the page is in, or null when none is shown. */
  bookId(): string | null;
  /**
   * For a page in wiki/ or sources/: the page id its marks and verdicts are sent under, in
   * place of bookId and chId; null for a key that is not one. Absent, every key is a chapter.
   */
  target?(key: string): { page: string } | null;
  /** The page's paragraphs as they read now, or null when they are not shown. */
  paragraphs(chId: string): string[] | null;
  marksOf(chId: string): Mark[];
  isLibrarians(chId: string): boolean;
  stands(chId: string, mark: Mark): Stands;
  /** The chapter or page `stands` was read on. */
  standsOn(chId: string, mark: Mark): string;
  /** Resolves once what the page shows is in its file; rejects when it could not be written. */
  saved(chId: string): Promise<void>;
  /** Where Add as new paragraph puts a card's words, for the card's note. */
  addsAt: string;
  /** Each resolves with why the change was not made, or null once it is. */
  applyAsLibrarian(chId: string, place: Place, expected: string, text: string): Promise<string | null>;
  applyAsWriter(chId: string, mark: Mark): Promise<string | null>;
  /** Puts a card's paragraphs in as new ones and takes none out. */
  add(chId: string, mark: Mark): Promise<string | null>;
  /** The marks as their files hold them now, before a decision on what a card shows. */
  fresh(): Promise<void>;
  /** Takes the main half's answer for a page: its marks as the file now holds them. */
  settle(chId: string, answer: { marks: Mark[] }): void;
  tell(text: string): void;
  warn(text: string): void;
  /** The marks read again from their files, after a failure. */
  relist(): void;
}

const ITS_WORDS_CHANGED = 'This suggestion got other words, from another device, after its card was drawn';

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const waits = (mark: Mark) => mark.state === 'open' || mark.state === 'flagged';
/** What a press on a card does to the page before its mark is closed. */
type Does = 'change' | 'add' | 'nothing';

export function reviewFlow(neo: Pick<NeoApiV4, 'invoke'>, pages: () => Pages, page: ReviewedPage) {
  const find = (chId: string, markId: string) => page.marksOf(chId).find((m) => m.id === markId);
  // Where a request for this page goes: its page id, or the open book's chapter; null when neither is shown.
  const aim = (chId: string): { page: string } | { bookId: string; chId: string } | null => {
    const bookId = page.bookId();
    return page.target?.(chId) ?? (bookId ? { bookId, chId } : null);
  };
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

  // The librarian's review of one suggestion, against the page as it is now.
  async function review(chId: string, markId: string) {
    const mark = find(chId, markId);
    const paragraphs = page.paragraphs(chId);
    const at = aim(chId);
    if (!at || !mark || !paragraphs) return;
    const verdict = reviewSuggestion(mark, page.marksOf(chId), paragraphs, pages());
    const flag = async (reason: string) => {
      page.settle(chId, await neo.invoke('review.verdict', { ...at, markId, state: 'flagged', reason }) as { marks: Mark[] });
      page.tell('The librarian flagged your suggestion; its comment says why.');
    };
    if (verdict.verdict === 'flag') { await flag(verdict.reason); return; }
    const refused = await page.applyAsLibrarian(chId, verdict.place, verdict.expected, verdict.text);
    if (!same(aim(chId), at)) return;
    if (refused) { await flag(`The change could not be applied: ${refused}. Suggest it again if it still stands.`); return; }
    page.settle(chId, await neo.invoke('review.verdict', { ...at, markId, state: 'accepted' }) as { marks: Mark[] });
    page.tell('The librarian accepted your suggestion.');
  }

  // On a librarian's page the writer takes back what they asked for; on their own page, and where a clash asked, they turn it down.
  const rejects = (chId: string, mark: Mark) => isSwap(mark) || mark.created.who !== 'author' || !page.isLibrarians(chId);

  /** Whether a card has words to add as new paragraphs. */
  const adds = (mark: Mark) => isSwap(mark) && mark.swap.card.length > 0;

  // The mark a card shows, as its file holds it now; undefined, with the writer told, when an answer to the card would not be to that.
  async function current(chId: string, shown: Mark, verb: string): Promise<Mark | undefined> {
    const at = aim(chId);
    page.tell('');
    await page.fresh();
    if (!same(aim(chId), at)) return undefined;
    const mark = find(chId, shown.id);
    if (!mark) { page.warn('This suggestion is no longer in its comments file, so nothing was done.'); return undefined; }
    if (waits(mark) !== waits(shown)) { page.warn(''); page.tell(waits(mark) ? 'This suggestion is open already.' : `This suggestion was ${mark.state} already.`); return undefined; }
    if (!asksSame(mark, askedBy(shown))) { page.warn(`${ITS_WORDS_CHANGED}, so it was not ${verb}. Read it again, then choose.`); return undefined; }
    return mark;
  }

  // Makes a suggestion's change on the page; resolves with whether the page has it now, the writer told when not.
  async function make(chId: string, mark: Mark, does: 'change' | 'add', drop: string): Promise<boolean> {
    const stands = page.stands(chId, mark);
    if (does === 'add' && stands !== null) {
      page.warn('The page has the paragraphs of this suggestion again, so nothing was added. Look at its card again, then choose.');
      return false;
    }
    if (does === 'change' && stands !== 'same') {
      page.warn(`The words this suggestion changes are no longer on the page as its card shows them, so nothing was replaced. ${isSwap(mark) ? 'Its card shows what you can do.' : `Copy what you want to keep from its card, then ${drop} it.`}`);
      return false;
    }
    const refused = await (does === 'add' ? page.add(chId, mark) : page.applyAsWriter(chId, mark));
    if (refused) page.warn(`The change could not be ${does === 'add' ? 'added' : 'applied'}: ${refused}. Try again.`);
    return !refused;
  }

  // What to do when a change is on the page and its card is still open: which button clears the card, and what the other would do.
  function unfinished(chId: string, mark: Mark, filed: boolean, why: string): string {
    const what = `The change is on the page, but ${filed ? `its card could not be closed: ${why}.` : `the page could not be saved: ${why}. Its card stays open.`}`;
    const stands = page.stands(chId, mark);
    if (stands === 'done') return `${what} ${filed ? 'Press' : 'Once the page is saved, press'} Close card, which leaves the page alone. If you write in the new words first, press Reject instead, or they go in twice.`;
    const drop = `press ${rejects(chId, mark) ? 'Reject' : 'Withdraw'} to clear the card`;
    return `${what} ${filed ? 'While it is there' : 'Once the page is saved, while the change is there'}, ${drop}${stands === 'same' || adds(mark) ? ', or its words go in twice' : ''}.`;
  }

  // The writer's own decision on a suggestion as its card showed it. The page is changed
  // first and its mark closed after, so that a failure between the two leaves the card open.
  async function decide(chId: string, shown: Mark, state: 'accepted' | 'rejected', does: Does = state === 'accepted' ? 'change' : 'nothing') {
    const at = aim(chId);
    if (!at) return;
    const drop = rejects(chId, shown) ? 'reject' : 'withdraw';
    const verb = state === 'accepted' ? 'accepted' : drop === 'reject' ? 'rejected' : 'withdrawn';
    const asked = askedBy(shown);
    let [made, filed] = [false, false];
    try {
      const mark = await current(chId, shown, verb);
      if (!mark) return;
      if (does !== 'nothing') {
        made = await make(chId, mark, does, drop);
        if (!made) return;
      } else if (state === 'accepted' && page.stands(chId, mark) !== 'done') {
        page.warn('The change of this suggestion is no longer on the page, so its card stays open. Look at it again, then choose.');
        return;
      }
      // Read before the save, after which the page may be another.
      const on = state === 'accepted' && does === 'nothing' ? { on: page.standsOn(chId, mark) } : {};
      if (state === 'accepted') await page.saved(chId);
      filed = true;
      if (!same(aim(chId), at)) return;
      const answer = await neo.invoke('marks.state', { ...at, markId: mark.id, state, shown: asked, ...on }) as StateAnswer;
      page.settle(chId, answer);
      if (answer.unread) {
        page.warn('The page is still being brought up to date and its file does not read like this, so the card stays open. Look at it again in half a minute.');
        return;
      }
      if (answer.changed) { // in the moment since it was read
        page.warn(`${ITS_WORDS_CHANGED}, so it was not ${verb}. ${does === 'nothing' ? '' : 'What it said before is on the page. '}Read it again, then choose.`);
        return;
      }
      page.warn('');
      page.tell(state === 'rejected' ? `Suggestion ${verb}; Open again brings it back.`
        : does === 'nothing' ? 'Card closed; the page was not changed.'
          : `${does === 'add' ? 'Added as new' : 'Change applied, as yours'}. Undo takes it off the page; Open again brings the card back.`);
    } catch (err) {
      page.warn(made ? unfinished(chId, shown, filed, message(err))
        : `The suggestion was not changed: ${message(err)}. The list now shows it as the file holds it.`);
      page.relist();
    }
  }

  // An answered suggestion waits for an answer again; the page stays as it is.
  async function openAgain(chId: string, shown: Mark) {
    const at = aim(chId);
    if (!at) return;
    try {
      const mark = await current(chId, shown, 'opened again');
      if (!mark) return;
      page.settle(chId, await neo.invoke('marks.state', { ...at, markId: mark.id, state: 'open' satisfies MarkState }) as StateAnswer);
      page.warn('');
      page.tell('Suggestion open again; the page was not changed.');
    } catch (err) {
      page.warn(`The suggestion was not opened again: ${message(err)}. Try again.`);
      page.relist();
    }
  }

  async function askAgain(chId: string, markId: string) {
    try {
      await review(chId, markId);
    } catch (err) {
      page.warn(`The librarian could not review it: ${message(err)}. Try again.`);
      page.relist();
    }
  }

  /** The buttons a suggestion's card offers. */
  function cardActions(mark: Mark, chId: string): CardAction[] {
    if (!isSuggestion(mark.kind)) return [];
    // the librarian reviews what the writer asks for on its page, and what it asks for itself is the writer's to rule on
    const ofLibrarians = page.isLibrarians(chId) && !isSwap(mark) && mark.created.who === 'author';
    // What the librarian did on its own page is not the writer's to open again.
    if (!waits(mark)) return ofLibrarians && mark.state === 'accepted' ? [] : [{ label: 'Open again', run: () => openAgain(chId, mark) }];
    const accept = (label: string, does: Does) => ({ label, run: () => decide(chId, mark, 'accepted', does) });
    const drop = { label: rejects(chId, mark) ? 'Reject' : 'Withdraw', run: () => decide(chId, mark, 'rejected') };
    if (isSwap(mark)) {
      const stands = page.stands(chId, mark);
      if (stands === 'done') return [accept('Close card', 'nothing')];
      if (stands === 'same') return [accept('Accept', 'change'), drop];
      return adds(mark) ? [accept(mark.swap.card.length > 1 ? 'Add as new paragraphs' : 'Add as new paragraph', 'add'), drop] : [drop];
    }
    if (mark.state === 'flagged') return [accept('Accept anyway', 'change'), drop];
    if (ofLibrarians) return [{ label: 'Ask the librarian', run: () => askAgain(chId, mark.id) }, drop];
    return [accept('Accept', 'change'), drop];
  }

  /** What a waiting card says of the page where that decides what its buttons do; '' for nothing to say. */
  function cardNote(mark: Mark, chId: string): string {
    if (!waits(mark) || !isSwap(mark)) return '';
    const stands = page.stands(chId, mark);
    if (stands === 'same') return '';
    if (stands === 'done') return 'The page reads like this already.';
    const { page: { length }, card } = mark.swap;
    const [these, have, are] = length > 1 ? ['paragraphs', 'have', 'are'] : ['paragraph', 'has', 'is'];
    const why = length === 0 ? 'The paragraph this would go after has changed or is no longer there.'
      : `The ${these} this would ${card.length > 0 ? 'replace' : 'delete'} ${have} changed or ${are} no longer there, so nothing will be ${card.length > 0 ? 'replaced' : 'deleted'}.`;
    return card.length > 0 ? `${why} Adding puts its words in ${page.addsAt}.` : why;
  }

  return { review, decide, openAgain, askAgain, cardActions, cardNote };
}
