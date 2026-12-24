// The review of the writer's suggestions on a page shown in the Wiki pane
// (marks/pane-marks.ts), which passes in how its page is read and changed.
//
// The librarian reviews a suggestion against the page as it is now (rules.ts): it
// applies an accepted change as its own edit, or flags it with its reason as a comment.
// A flagged suggestion is the writer's to accept anyway, as their own edit, or withdraw.
// An open suggestion on the writer's own page (an imported one, say) is theirs to accept
// or reject.
import type { Mark } from '../../generated/hoard-marks-v1.js';
import { askedBy, asksSame, isSuggestion } from '../marks/model.ts';
import type { StateAnswer } from '../marks/store.ts';
import { placeFor } from './place.ts';
import { reviewSuggestion } from './rules.ts';

interface Pages { get(target: string): string | undefined }
interface Place { pIdx: number; off: number; len: number }

export interface CardAction {
  label: string;
  run: () => Promise<void>;
}

export interface ReviewedPage {
  /** The book the page is in, or null when none is shown. */
  bookId(): string | null;
  /**
   * For a page in wiki/ or sources/: the page id its marks and verdicts are sent under, in
   * place of bookId and chId; null for a key that is not one. Absent, every key is a chapter.
   */
  target?(key: string): { page: string } | null;
  /** The paragraphs a suggestion of this page is applied to, as they read now, or null when they are not shown. */
  paragraphs(chId: string, mark?: Mark): string[] | null;
  marksOf(chId: string): Mark[];
  isLibrarians(chId: string): boolean;
  /** Each resolves with why the change was not made, or null once it is. */
  applyAsLibrarian(chId: string, place: Place, expected: string, text: string): Promise<string | null>;
  applyAsWriter(chId: string, place: Place, expected: string, text: string, mark: Mark): Promise<string | null>;
  /** Told when the page has the change of a suggestion being accepted, so that nothing is applied. */
  hasAlready?(chId: string, mark: Mark): void;
  /** Takes the last applyAsWriter of a suggestion off the page again; resolves with whether it could. */
  takeBack?(chId: string, mark: Mark): Promise<boolean>;
  /** Told once a decision to accept is written, or could not be. */
  answered?(markId: string): void;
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

  // On a librarian's page the writer takes back what they asked for; on their own page they turn it down.
  const rejects = (chId: string, mark: Mark | undefined) => mark?.created.who !== 'author' || !page.isLibrarians(chId);

  // The writer's own decision on a suggestion as its card showed it: accept (applied as
  // theirs), or withdraw or reject. Another device may have added words to it since the card
  // was drawn, or answered it; the writer has not read those, so their answer is not for them.
  // The page is looked at, not a record of what was applied, so accepting again after a
  // failure makes the change if it is not there and only closes the card if it is.
  async function decide(chId: string, shown: Mark, state: 'accepted' | 'rejected') {
    const at = aim(chId);
    if (!at) return;
    const markId = shown.id;
    const drop = rejects(chId, shown) ? 'reject' : 'withdraw';
    const verb = state === 'accepted' ? 'accepted' : drop === 'reject' ? 'rejected' : 'withdrawn';
    const asked = askedBy(shown);
    let [onPage, made] = [false, false];
    try {
      await page.fresh();
      if (!same(aim(chId), at)) return;
      const mark = find(chId, markId);
      if (!mark) { page.warn('This suggestion is no longer in its comments file, so nothing was done.'); return; }
      if (mark.state !== 'open' && mark.state !== 'flagged') { page.warn(''); page.tell(`This suggestion was ${mark.state} already.`); return; }
      if (!asksSame(mark, asked)) { page.warn(`${ITS_WORDS_CHANGED}, so it was not ${verb}. Read it again, then choose.`); return; }
      if (state === 'accepted') {
        const paragraphs = page.paragraphs(chId, mark);
        const found = paragraphs && placeFor(mark, paragraphs, page.marksOf(chId));
        if (!found) {
          page.warn(`The words this suggestion changes are no longer on the page, so it cannot be applied. Copy what you want to keep from its card, then ${drop} it.`);
          return;
        }
        if (found.there) page.hasAlready?.(chId, mark);
        else {
          const refused = await page.applyAsWriter(chId, found.place, mark.anchor.exact, mark.proposed ?? '', mark);
          if (refused) { page.warn(`The change could not be applied: ${refused}. Try again.`); return; }
          made = true;
        }
        onPage = true;
      }
      if (!same(aim(chId), at)) return;
      const answer = await neo.invoke('marks.state', { ...at, markId, state, shown: asked }) as StateAnswer;
      if (answer.changed) {
        // It changed in the moment since it was read.
        const left = made && !(await page.takeBack?.(chId, mark));
        page.settle(chId, answer);
        page.warn(`${ITS_WORDS_CHANGED}, so it was not ${verb}. ${left ? 'What it said before is on the page. ' : ''}Read it again, then choose.`);
        return;
      }
      page.settle(chId, answer);
      page.warn('');
      page.tell(state === 'rejected' ? `Suggestion ${verb}; its words stay in its card.` : made ? 'Change applied, as yours.' : 'The page had this change already, so the suggestion is closed.');
    } catch (err) {
      page.warn(onPage
        ? `The change is on the page, but its card could not be closed: ${message(err)}. Accept it again to close it; the change is not made twice.`
        : `The suggestion was not changed: ${message(err)}. The list now shows it as the file holds it.`);
      page.relist();
    } finally {
      page.answered?.(markId);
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

  /** The buttons a waiting suggestion's card offers. */
  function cardActions(mark: Mark, chId: string): CardAction[] {
    if (!isSuggestion(mark.kind) || (mark.state !== 'open' && mark.state !== 'flagged')) return [];
    const drop = { label: rejects(chId, mark) ? 'Reject' : 'Withdraw', run: () => decide(chId, mark, 'rejected') };
    if (mark.state === 'flagged') return [{ label: 'Accept anyway', run: () => decide(chId, mark, 'accepted') }, drop];
    if (page.isLibrarians(chId)) return [{ label: 'Ask the librarian', run: () => askAgain(chId, mark.id) }, drop];
    return [{ label: 'Accept', run: () => decide(chId, mark, 'accepted') }, drop];
  }

  return { review, decide, askAgain, cardActions };
}
