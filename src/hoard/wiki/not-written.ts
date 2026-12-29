// The Not written yet list: every name that links use and no note answers to, the most used
// first, with probable slips and missing files apart. It is about all the notes, so it stands
// where a note would (pane.ts): a stop in the trail, which Back returns from and to. A row above
// the Pages list opens it and carries its count, and so does the command palette.
//
// "Start this note" is a click on the link (pane.ts, start). "Point to Ferry Tolls" makes
// every link by the name a real link to that note, in every note that has one, and changes no
// word a reader sees (pages/store.ts, point). Its row stays where it was, with Undo in it.
//
// ---- State machine (ui-state-design) ------------------------------------------------------
// The list. `names` null is Not read; `trouble` is Slow or Failed, over the old names if there
// are any; no names is Empty. "-" is an event that cannot come.
//
// | Event                  | Not read        | Slow       | Failed        | Listed                   | Empty      |
// |------------------------|-----------------|------------|---------------|--------------------------|------------|
// | It is shown            | says so, reads  | reads      | reads         | as it was, at its place, | as Listed  |
// |                        |                 |            |               | and read again quietly   |            |
// | Its row, while shown   | reads           | reads      | reads         | read again quietly       | as Listed  |
// | The answer comes       | Listed or Empty | the same   | the same      | drawn again if it is new;| as Listed  |
// |                        |                 |            |               | place and focus are kept |            |
// | 3 seconds pass         | Slow            | -          | -             | said above the names     | as Listed  |
// | It does not read       | Failed, never 0 | Failed     | the new why   | why, above the names     | as Listed  |
// | Try again              | -               | reads      | reads         | reads                    | reads      |
// | Show more              | -               | -          | -             | 50 more, focus on the 1st| -          |
// | A note is made, named, | in the answer   | the same   | the same      | in the next answer: each | as Listed  |
// | removed or typed in    |                 |            |               | read of the Pages list,  |            |
// |                        |                 |            |               | page shown, or return    |            |
// | Another page is shown  | a late answer is taken all the same      | place and button pressed | as Listed  |
// |                        |                 |            |               | are kept                 |            |
//
// An entry. `busy` is Pointing or Putting back; `made` with nothing to say is not a state.
//
// | Event                  | Waiting         | Pointing            | Not pointed | Pointed       | Putting back        |
// |------------------------|-----------------|---------------------|-------------|---------------|---------------------|
// | Point to a note        | Pointing        | nothing             | Pointing    | Pointing, for | nothing             |
// |                        |                 |                     |             | those left    |                     |
// | It is done             | -               | Pointed, Undo has   | -           | -             | Waiting, its button |
// |                        |                 | the focus           |             |               | has the focus       |
// | Some notes are left    | -               | Pointed, with how   | -           | -             | Pointed, with how   |
// |                        |                 | many, and its button|             |               | many, and Undo      |
// | It fails               | -               | Not pointed: why    | -           | -             | Pointed: why        |
// | No answer, but the     | -               | Pointed             | -           | -             | Waiting             |
// | names say it was made  |                 |                     |             |               |                     |
// | No answer, nor any to  | -               | Pointed: why; Undo  | -           | -             | Pointed: why        |
// | what the names are     |                 | may find nothing    |             |               |                     |
// | It is done, and the    | -               | Pointed, and says so| -           | -             | Waiting, and says so|
// | history did not take it|                 |                     |             |               |                     |
// | 3 seconds pass         | -               | says so             | -           | -             | says so             |
// | Undo                   | -               | -                   | -           | Putting back  | nothing             |
// | The list is read again | as the answer   | stays               | stays       | stays         | stays               |
// | The list is opened     | the same        | stays               | Waiting     | gone          | stays               |
// | anew, by row or command|                 |                     |             |               |                     |
import type { Near } from '../names/slips.ts';
import type { DeadName, DeadNamesAnswer } from '../names/types.ts';
import { key } from '../../librarian/links.ts';
import type { Command } from '../../palette/commands.ts';
import { bringBack } from '../keep-place.ts';
import { count, t, why } from '../say.ts';
import { doneInTime, sayingWhenSlow } from '../slow.ts';

/** The list's stop in the trail of pages. A page's id has a slash. */
export const NOT_WRITTEN = 'not-written';

/** How many names of a group are drawn at first, and with each Show more. */
const PART = 50;

interface Host {
  title: HTMLElement;
  /** The page's side, which has the keyboard while the list is on its way. */
  page(): HTMLElement;
  /** What scrolls the list. */
  scroller: HTMLElement;
  /** Goes to the list as to a page. */
  open(): Promise<void>;
  start(ask: DeadName['start']): Promise<void>;
  /** Why the list can't be shown now, in words. */
  blocked(): string | null;
}

/** What was done from an entry. */
interface Act {
  /** The entry as it was, which keeps its place in the list. */
  was: DeadName;
  busy: boolean;
  said: string;
  /** The changes of links made from it, the last first; none when nothing of it stands. */
  made: Made[];
  /** A change of links that can't be undone any more: its row says so. */
  stands?: boolean;
}

/** One change of links: the note they lead to, in how many notes, and what undoes it. */
interface Made {
  undo: string;
  to: Near;
  /** None where it is not known that it was made, for its answer was lost. */
  notes: number;
}
/** `recorded`: the library's history has the change. */
interface PointAnswer { notes: number; left: number; undo: string | null; recorded: boolean }
/** `known`: there was such a change, and NEO still has it. */
interface UnpointAnswer { notes: number; left: number; known: boolean; recorded: boolean }

/** What a change is to be undone by, chosen here so that a lost answer does not lose it. A phone's page on the home network has no randomUUID. */
const newUndo = () => [...crypto.getRandomValues(new Uint32Array(4))].map((n) => n.toString(36)).join('-');
/** In how many notes the changes to each note are, the first made first. */
function byNote(made: readonly Made[]): { title: string; n: number }[] {
  const all = new Map<string, { title: string; n: number }>();
  for (const { to, notes } of [...made].reverse()) if (notes) all.set(to.id, { title: to.title, n: (all.get(to.id)?.n ?? 0) + notes });
  return [...all.values()];
}
const sentences = (...all: (string | false)[]) => all.filter(Boolean).join(' ');
const unrecorded = (recorded: boolean) => !recorded && t('The library\'s history could not take this change yet.');

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};
/** Words of a note, which run the way they are written. */
const written = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = '') => {
  const node = el(tag, className, text);
  node.dir = 'auto';
  return node;
};
const button = (className: string, text: string) => {
  const b = el('button', className, text);
  b.type = 'button';
  return b;
};

/** The most used first, as the index has them (names/note-index.ts). */
const byUse = (a: DeadName, b: DeadName) => b.notes.length - a.notes.length || b.count - a.count || (key(a.name) < key(b.name) ? -1 : 1);

type Group = 'names' | 'slips' | 'files';
const groupOf = (name: DeadName): Group => (name.file ? 'files' : name.near.length ? 'slips' : 'names');

function sentence({ used: { words } }: DeadName): HTMLElement {
  if (!words) return el('p', 'hoard-unwritten-words hoard-unwritten-topic', t('It is a topic of that note.'));
  const [from, to] = words.at;
  const line = written('p', 'hoard-unwritten-words');
  line.append(words.text.slice(0, from), el('span', 'hoard-unwritten-link', words.text.slice(from, to)), words.text.slice(to));
  return line;
}

export function startNotWritten(neo: Pick<NeoApiV7, 'invoke'>, host: Host) {
  let names: DeadName[] | null = null;
  let revision: number | undefined;
  let trouble = '';
  let asked = 0;
  // the newest answer taken, or the last change made here: one asked for before it is out of date
  let settled = 0;
  let shown = false;
  let place = 0;
  let drawn: Record<Group, number> = { names: PART, slips: PART, files: PART };
  const acts = new Map<string, Act>();
  /** The button last pressed, by its entry and what it does. */
  let last: string | null = null;

  const element = el('div', 'hoard-unwritten');
  element.hidden = true;
  const status = el('p', 'hoard-status');
  status.setAttribute('role', 'status');
  const again = button('hoard-again', t('Try again'));
  const lists = el('div');
  const told = el('p', 'hoard-note-said');
  told.setAttribute('role', 'status');
  element.append(status, again, lists, told);

  const row = button('hoard-tree-unwritten', '');
  row.hidden = true;
  const counted = el('span', 'hoard-tree-count');
  row.append(t('Not written yet'), counted);

  let ids = 0;
  const newId = () => `hoard-unwritten-${++ids}`;

  const tell = (words: string) => { told.textContent = words; };
  const rowWords = () => (names ? t('Not written yet, {n} names', { n: names.length }) : t('Not written yet'));

  // ---- drawing --------------------------------------------------------------------------
  /** A button of an entry, called by what it does and the entry's name, for a list of buttons alone says one thing many times. */
  const act = (called: HTMLElement, does: string, words: string, run: () => unknown) => {
    const b = button('hoard-unwritten-do', words);
    b.id = newId();
    b.dataset['act'] = `${key(called.textContent!)}/${does}`;
    b.setAttribute('aria-labelledby', `${b.id} ${called.id}`);
    b.addEventListener('click', () => {
      last = b.dataset['act']!;
      if (b.getAttribute('aria-disabled') !== 'true') run();
    });
    return b;
  };

  /** What can be done for a name that waits. */
  const ways = (name: DeadName, called: HTMLElement): HTMLElement[] => {
    if (name.file) return [];
    if (!name.near.length) return [act(called, 'start', t('Start this note'), () => host.start(name.start))];
    return name.near.map((to) => act(called, to.id, t('Point to {title} in {n} notes', { title: to.title, n: name.notes.length }), () => point(name, to)));
  };

  const item = (name: DeadName, waits: boolean): HTMLLIElement => {
    const at = key(name.name);
    const done = acts.get(at);
    const li = el('li');
    li.dataset['key'] = at;
    const head = el('div', 'hoard-unwritten-head');
    const called = written('span', 'hoard-unwritten-name', name.name);
    called.id = newId();
    head.append(called);
    li.append(head);
    const foot = el('div', 'hoard-unwritten-foot');
    if (waits) {
      head.append(el('span', 'hoard-unwritten-used', t('Used in {n} notes', { n: name.notes.length })));
      li.append(sentence(name));
      if (name.near.length > 1) li.append(el('p', 'hoard-unwritten-said', t('Equally close to {n} notes.', { n: name.near.length })));
      foot.append(...ways(name, called));
    }
    if (done?.said) li.append(el('p', 'hoard-unwritten-said', done.said));
    if (done?.made.length) foot.append(act(called, 'undo', t('Undo'), () => undo(done)));
    if (done?.busy) for (const b of foot.children) b.setAttribute('aria-disabled', 'true');
    if (waits) foot.append(el('span', 'hoard-unwritten-from', t('From {title}', { title: name.used.title })));
    li.append(foot);
    return li;
  };

  const HEADS: Record<Group, () => [string, string] | null> = {
    names: () => null,
    slips: () => [t('Probably a slip'), t('Each of these almost matches a note you have.')],
    files: () => [t('Missing files'), t('These name a picture or a PDF, not a note.')],
  };
  const group = (of: Group, all: DeadName[], waiting: ReadonlySet<DeadName>): HTMLElement[] => {
    if (!all.length) return [];
    const section = el('section', 'hoard-unwritten-group');
    const list = el('ul');
    // Safari takes the list out of a list with no marks
    list.setAttribute('role', 'list');
    const head = HEADS[of]();
    if (head) {
      const heading = el('h3', '', head[0]);
      heading.id = newId();
      list.setAttribute('aria-labelledby', heading.id);
      section.append(heading, el('p', 'hoard-unwritten-about', head[1]));
    } else list.setAttribute('aria-label', t('Names with no note'));
    list.append(...all.slice(0, drawn[of]).map((name) => item(name, waiting.has(name))));
    section.append(list);
    const rest = all.length - drawn[of];
    if (rest > 0) {
      const more = button('hoard-again', t('Show {n} more', { n: Math.min(PART, rest) }));
      more.dataset['act'] = of;
      more.addEventListener('click', () => {
        const first = drawn[of];
        drawn[of] += PART;
        draw();
        const next = element.querySelector(`[data-group="${of}"]`)!.querySelectorAll('li')[first];
        focusOn(next?.querySelector('button') ?? next);
      });
      section.append(more);
    }
    section.dataset['group'] = of;
    return [section];
  };

  /** The focus to a button, or to an entry with none. */
  const focusOn = (at: HTMLElement | null | undefined) => {
    if (!at) return;
    if (at.tagName !== 'BUTTON') at.tabIndex = -1;
    at.focus();
  };
  const byAct = (id: string | null) => (id === null ? null : lists.querySelector<HTMLElement>(`[data-act="${CSS.escape(id)}"]`));

  /** The entries in sight, and how far down each is: names that come or go above them move nothing the writer is reading. */
  const inSight = () => {
    const { top, bottom } = host.scroller.getBoundingClientRect();
    return [...lists.querySelectorAll('li')].map((li) => ({ at: li.dataset['key']!, box: li.getBoundingClientRect() }))
      .filter(({ box }) => box.bottom > top && box.top < bottom);
  };
  const byKey = (at: string) => lists.querySelector(`li[data-key="${CSS.escape(at)}"]`);

  const drawLists = () => {
    const here = document.activeElement;
    const had = lists.contains(here) ? here!.closest('li')?.dataset['key'] ?? '' : null;
    const seen = inSight();
    const waiting = new Set(names ?? []);
    const there = new Set((names ?? []).map(({ name }) => key(name)));
    const kept = [...acts].filter(([at, { busy, made, stands }]) => !there.has(at) && (busy || made.length || stands)).map(([, { was }]) => was);
    // one that some notes still use keeps the place it had with the others
    const placed = (name: DeadName) => acts.get(key(name.name))?.was ?? name;
    const all = [...waiting, ...kept].sort((a, b) => byUse(placed(a), placed(b)));
    const pressed = had === null ? null : (here as HTMLElement).dataset['act'] ?? null;
    lists.replaceChildren(...(['names', 'slips', 'files'] as const).flatMap((of) => group(of, all.filter((name) => groupOf(name) === of), waiting)));
    if (names && !all.length) lists.append(el('p', 'hoard-wiki-empty', t('Every link leads to a note. A link to a name with no note shows up here.')));
    const still = seen.find(({ at }) => byKey(at));
    if (still) bringBack(host.scroller, byKey(still.at)!.getBoundingClientRect().top, still.box.top);
    if (had === null) return;
    // what the writer was looking at stays in sight, even when the keyboard was left elsewhere
    const next = byAct(pressed) ?? byKey(had)?.querySelector<HTMLElement>('button:last-of-type') ?? host.title;
    next.focus({ preventScroll: true });
  };

  const draw = () => {
    counted.textContent = names ? count(names.length) : '';
    row.setAttribute('aria-label', rowWords());
    if (!shown) return;
    host.title.textContent = names ? t('Not written yet ({n})', { n: names.length }) : t('Not written yet');
    status.textContent = trouble || (names ? '' : t('Looking through your notes…'));
    if (!trouble && again === document.activeElement) host.title.focus();
    again.hidden = !trouble;
    drawLists();
  };

  // ---- reading --------------------------------------------------------------------------
  /** Whether the names were read. An answer that is late is taken all the same, unless a newer one or a change made here is there. */
  const read = async (): Promise<boolean> => {
    const mine = ++asked;
    const newest = () => mine === asked && mine > settled;
    try {
      const answer = await sayingWhenSlow(neo.invoke('pages.dead-names', revision === undefined ? {} : { since: revision }), () => {
        if (!newest()) return;
        trouble = t('This is taking a while.');
        draw();
      }) as DeadNamesAnswer;
      if (mine <= settled) return true;
      settled = mine;
      const before = names?.length;
      const same = !answer.names && !trouble;
      if (answer.names) ({ names, revision } = answer);
      trouble = '';
      if (!same) draw();
      if (shown && names!.length !== before) tell(rowWords());
      return true;
    } catch (err) {
      console.warn('hoard: not written yet: the names did not read', err);
      if (newest()) {
        trouble = t('This list could not be read: {why}.', { why: why(err) });
        draw();
      }
      return false;
    }
  };

  // ---- pointing -------------------------------------------------------------------------
  const without = (at: string) => (names ?? []).filter(({ name }) => key(name) !== at);
  const waitsStill = (at: string) => names?.find(({ name }) => key(name) === at);
  /** What came of it, in its row and to a screen reader. */
  const say = (done: Act, words: string) => {
    done.said = words;
    draw();
    tell(words);
  };
  /** The names as this change leaves them, until they are read again, whole: an answer on its way is of before it. */
  const change = (now: DeadName[]) => {
    names = now.sort(byUse);
    settled = asked;
    revision = undefined;
  };
  /** The names read again, whole; whether they were, before the writer would be told that it is slow. */
  const readAnew = async () => {
    revision = undefined;
    settled = asked;
    const reading = read();
    return await doneInTime(reading) && reading;
  };
  const pointed = (done: Act) => byNote(done.made).map(({ title, n }) => t('{name} now points to {title} in {n} notes.', { name: done.was.name, title, n })).join(' ');
  const asTheyWere = (done: Act) => t('The links to {name} are as they were.', { name: done.was.name });

  /** What to say of links whose change was not answered: a lost answer is no proof that nothing changed. */
  const unanswered = async (done: Act, made: Made, waited: number, err: unknown) => {
    const readable = await readAnew();
    const changed = waited - (waitsStill(key(done.was.name))?.notes.length ?? 0);
    if (readable && changed <= 0) return t('Nothing was changed: {why}.', { why: why(err) });
    done.made.unshift(made);
    if (!readable) return t('Some links may have been changed, or none: {why}.', { why: why(err) });
    made.notes = changed;
    return pointed(done);
  };

  async function point(name: DeadName, to: Near) {
    const at = key(name.name);
    const before = acts.get(at);
    const done: Act = { was: before?.was ?? name, busy: true, said: '', made: before?.made ?? [] };
    const made: Made = { undo: newUndo(), to, notes: 0 };
    acts.set(at, done);
    draw();
    try {
      const { notes, left, undo: known, recorded } = await sayingWhenSlow(neo.invoke('pages.point', { name: name.name, id: to.id, undo: made.undo }), () => { say(done, t('Still changing your notes.')); }) as PointAnswer;
      done.busy = false;
      made.notes = notes;
      if (known) done.made.unshift(made);
      if (!left) change(without(at));
      const words = sentences(pointed(done), !!left && t('{n} notes could not be changed, so they still use it.', { n: left }), unrecorded(recorded));
      if (!words) acts.delete(at);
      say(done, words);
      await read();
    } catch (err) {
      console.warn('hoard: not written yet: the links were not changed', err);
      const words = await unanswered(done, made, name.notes.length, err);
      done.busy = false;
      say(done, words);
    }
  }

  /** Each change of an entry undone, the last first: those that stand in some notes, and what else to say. */
  const putBack = async (done: Act) => {
    const stay: Made[] = [];
    const all = { notes: 0, recorded: true, closed: false };
    for (const made of done.made) {
      const put = await sayingWhenSlow(neo.invoke('pages.unpoint', { undo: made.undo }), () => { say(done, t('Still putting the links back.')); }) as UnpointAnswer;
      if (put.left) stay.push({ ...made, notes: put.left });
      all.notes += put.notes;
      all.recorded &&= put.recorded;
      all.closed ||= !put.known && made.notes > 0;
    }
    return { stay, ...all };
  };

  async function undo(done: Act) {
    const at = key(done.was.name);
    done.busy = true;
    done.said = '';
    draw();
    try {
      const { stay, notes, recorded, closed } = await putBack(done);
      done.busy = false;
      done.made = stay;
      done.stands = closed;
      // only what was put back waits again
      change(notes && !waitsStill(at) ? [...names ?? [], done.was] : names ?? []);
      const whole = !stay.length && !closed;
      if (whole && recorded) acts.delete(at);
      say(done, sentences(
        ...byNote(stay).map(({ title, n }) => t('{n} notes were changed since, so their links still lead to {title}.', { n, title })),
        closed && t('The links were not put back: {why}.', { why: t('NEO was closed since they were changed') }),
        whole && asTheyWere(done), unrecorded(recorded),
      ));
      await read();
    } catch (err) {
      console.warn('hoard: not written yet: the links were not put back', err);
      // a lost answer is no proof that they were not
      const back = await readAnew() && (waitsStill(at)?.notes.length ?? 0) >= done.was.notes.length;
      done.busy = false;
      if (back) acts.delete(at);
      say(done, back ? asTheyWere(done) : t('The links were not put back: {why}.', { why: why(err) }));
    }
  }

  // ---- going to it and from it ------------------------------------------------------------
  const openAnew = () => {
    if (!shown) {
      for (const [at, { busy }] of acts) if (!busy) acts.delete(at);
      drawn = { names: PART, slips: PART, files: PART };
      place = 0;
      last = null;
    }
    return host.open();
  };
  row.addEventListener('click', openAnew);
  again.addEventListener('click', () => {
    trouble = '';
    draw();
    host.title.focus();
    read();
  });
  draw();

  return {
    element,
    /** Its row, above the Pages list. */
    row,
    /** Reads the names again. */
    read,
    /** Whether the list is what the column shows. */
    shown: () => shown,
    /** Shows the list where it was left, and reads it again. */
    show() {
      if (!shown) {
        shown = true;
        element.hidden = false;
        row.setAttribute('aria-current', 'page');
        draw();
        host.scroller.scrollTop = place;
      }
      read();
    },
    /** Takes the list out of the way of a page, which starts at its top. */
    hide() {
      if (!shown) return;
      place = host.scroller.scrollTop;
      shown = false;
      element.hidden = true;
      row.removeAttribute('aria-current');
      host.scroller.scrollTop = 0;
    },
    /** What had the keyboard as the list was left; the title when nothing did, or it has gone. */
    focus() { (byAct(last) ?? host.title).focus({ preventScroll: true }); },
    /** The command of the palette. */
    commands: (): Command[] => [{
      id: 'names/not-written', words: t('Show names not written yet'), key: null, place: '', blocked: host.blocked(),
      run: async () => {
        const opening = openAnew();
        const page = host.page();
        page.focus({ preventScroll: true }); // no letter typed from now on is for the text left
        await opening;
        if (shown && document.activeElement === page) host.title.focus();
      },
    }],
  };
}
