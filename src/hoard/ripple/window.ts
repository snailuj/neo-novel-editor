// The Ripple section, beside the book or over the list of notes: what waits for the judge, and each proposal the
// judge made, for the writer to apply, reject or set aside. Nothing here runs unless the
// writer asks: Plugins > Run Ripple, Plugins > Ripple This Page, or a button here.
// The section is drawn when it is shown or after a run, never while the writer types.
// Beside a book a proposal's buttons stay hidden until its card is hovered or holds the focus.
// Below them are the notes that have suggestions typed in their text (typed-notes.ts).
import { isTaskNote } from '../../librarian/tasks/notes.ts';
import { isUnread } from '../pages/identity.ts';
import { startTypedNotes } from './typed-notes.ts';

interface Overview {
  packets: string;
  jobs: { id: string; title: string; hop: number; state: string; problem: string | null; packet: string; answer: string }[];
  proposals: {
    id: string; kind: 'nothing' | 'claim' | 'topic' | 'mint'; status: string; hop: number; reason: string;
    from: string; target: string; anchor: string | null; text: string | null; line: string | null; quote: string | null; delta: string | null;
  }[];
  applied: number;
  rejected: number;
}

interface Ran { said: { message: string; detail: string } }
interface Decided { said: string; page: string | null }

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

const button = (className: string, text: string) => {
  const b = el('button', className, text);
  b.type = 'button';
  return b;
};

const FOOT_MS = 15_000; // long enough to read a packet's path

const KIND: Record<Overview['proposals'][number]['kind'], string> = {
  claim: 'Change', topic: 'Add a line', mint: 'New page', nothing: 'Leave alone',
};

/** What Ripple This Page says, asking about the page open in the page column (its id), if any. */
export async function rippleThisPage(neo: Pick<NeoApiV4, 'invoke'>, currentPage: () => string | null): Promise<{ text: string; bad: boolean }> {
  const page = currentPage();
  if (!page) return { text: 'No page is open. Open one from Pages in the left pane, or from the list on the Notes screen, then choose Ripple This Page.', bad: true };
  if (isUnread(page)) return { text: 'Ripple leaves templates out. Open a note, then choose Ripple This Page.', bad: true };
  if (isTaskNote(page)) return { text: 'Ripple leaves the task notes alone. Open another note, then choose Ripple This Page.', bad: true };
  try {
    const asked = await neo.invoke('ripple.ask', { page }) as { made: boolean; packet: string | null };
    const title = page.slice(page.lastIndexOf('/') + 1).replace(/\.html$/, '');
    if (asked.made) return { text: `The packet for ${title} is in the packets folder, for the judge: ${asked.packet}`, bad: false };
    return { text: `Ripple has this page's words already${asked.packet ? `; its packet is ${asked.packet}` : ''}.`, bad: false };
  } catch (err) {
    return { text: err instanceof Error ? err.message : String(err), bad: true };
  }
}

export function startRipple(neo: NeoApiV4, o: {
  /** The id of the page open in the page column, or null when none is (a chapter of a book is no page). */
  currentPage: () => string | null;
  /** A note opened in the page column at its first typed suggestion. */
  openNote: (id: string) => Promise<void>;
}) {
  const pane = neo.addPane({ id: 'ripple', title: 'Ripple', side: true });
  const root = pane.element;
  root.classList.add('hoard-ripple');
  const head = el('div', 'hoard-ripple-head');
  const runButton = button('hoard-ripple-run', 'Run Ripple');
  const folderButton = button('hoard-ripple-folder', 'Packets Folder');
  head.append(runButton, folderButton);
  const status = el('p', 'hoard-status');
  status.setAttribute('role', 'status');
  const alert = el('p', 'hoard-alert');
  alert.setAttribute('role', 'alert');
  const list = el('div', 'hoard-ripple-list');
  // the section says nothing waits only while no note has suggestions either
  const nothing = el('p', 'hoard-wiki-empty');
  const typed = startTypedNotes(neo, { open: o.openNote, drawn: () => showNothing() });
  const showNothing = () => { nothing.hidden = !!list.childElementCount || !typed.element.hidden || !nothing.textContent; };
  nothing.hidden = true;
  root.append(head, status, alert, list, nothing, typed.element);

  let busy = false;
  /** One thing at a time: while the main half answers, the buttons that ask it for more wait. */
  const hold = (on: boolean) => {
    busy = on;
    for (const b of [runButton, ...list.querySelectorAll('button')]) b.setAttribute('aria-disabled', String(on));
  };
  const say = (text: string, bad = false) => {
    status.textContent = bad ? '' : text;
    alert.textContent = bad ? text : '';
  };
  let footTimer: ReturnType<typeof setTimeout> | undefined;
  const foot = (text: string) => {
    neo.status(text);
    clearTimeout(footTimer);
    footTimer = setTimeout(() => neo.status(''), FOOT_MS);
  };
  const card = (p: Overview['proposals'][number]) => {
    const c = el('div', 'sticky hoard-ripple-card');
    c.tabIndex = -1;
    c.dataset['status'] = p.status;
    const where = p.kind === 'mint' ? `${KIND[p.kind]}: ${p.target}` : `${KIND[p.kind]} on ${p.target}`;
    c.append(el('span', 'hoard-who', `${where} · from ${p.from}${p.hop ? ` · hop ${p.hop}` : ''}`));
    if (p.kind === 'claim') {
      const change = el('p', 'hoard-ripple-change');
      change.append(el('del', '', p.anchor ?? ''), ' ', el('ins', '', p.text || '(removed)'));
      c.append(change);
    } else if (p.kind === 'topic') {
      c.append(el('p', 'hoard-ripple-change', p.line ?? ''));
    } else if (p.kind === 'mint') {
      c.append(el('p', 'hoard-ripple-change', p.text ?? ''));
    }
    c.append(el('p', 'hoard-entry', p.reason));
    if (p.quote) c.append(el('blockquote', 'hoard-ripple-quote', p.quote));
    if (p.delta) c.append(el('p', 'hoard-label', p.delta));
    const actions = el('div', 's-actions');
    const apply = button('', 'Apply');
    const reject = button('', 'Reject');
    const later = button('', 'Later');
    if (p.status === 'deferred') later.hidden = true;
    for (const [b, decision] of [[apply, 'apply'], [reject, 'reject'], [later, 'defer']] as const) {
      b.addEventListener('click', () => { decide(p.id, decision).catch((err: unknown) => console.debug('hoard: ripple.decide', err)); });
    }
    actions.append(apply, reject, later);
    c.append(actions);
    return c;
  };

  const draw = async () => {
    typed.draw();
    let view: Overview;
    try {
      view = await neo.invoke('ripple.overview') as Overview;
    } catch (err) {
      say(`Ripple could not read its log: ${err instanceof Error ? err.message : String(err)}`, true);
      return;
    }
    list.replaceChildren();
    const waiting = view.jobs;
    if (waiting.length) {
      list.append(el('h4', 'hoard-ripple-group', `Waiting for the judge (${waiting.length})`));
      const ul = el('ul', 'hoard-ripple-jobs');
      for (const j of waiting) {
        const li = el('li', '', `${j.title || 'Untitled'}${j.hop ? ` · hop ${j.hop}` : ''}${j.state === 'open' ? ' · no packet yet' : ''}`);
        if (j.problem) li.append(el('span', 'hoard-alert hoard-ripple-problem', j.problem));
        ul.append(li);
      }
      list.append(ul);
    }
    const proposed = view.proposals.filter((p) => p.status === 'proposed');
    const deferred = view.proposals.filter((p) => p.status === 'deferred');
    if (proposed.length) {
      list.append(el('h4', 'hoard-ripple-group', `For you to rule on (${proposed.length})`));
      for (const p of proposed) list.append(card(p));
    }
    if (deferred.length) {
      list.append(el('h4', 'hoard-ripple-group', `Set aside (${deferred.length})`));
      for (const p of deferred) list.append(card(p));
    }
    hold(busy);
    nothing.textContent = view.applied || view.rejected
      ? `Nothing waits. ${view.applied} applied and ${view.rejected} rejected so far.`
      : 'Nothing waits. Run Ripple after importing or changing pages, or use Ripple This Page.';
    showNothing();
  };

  const decide = async (id: string, decision: 'apply' | 'reject' | 'defer') => {
    if (busy) return;
    hold(true);
    try {
      const done = await neo.invoke('ripple.decide', { id, decision }) as Decided;
      say(done.said);
    } catch (err) {
      say(err instanceof Error ? err.message : String(err), true);
    } finally {
      hold(false);
    }
    await draw();
  };

  const run = async () => {
    if (busy) return;
    hold(true);
    const book = neo.book();
    const onNotes = !book && pane.show();
    say('Ripple is running…');
    if (onNotes) draw();
    try {
      // on the shelf there is nowhere here to say it
      const ran = await neo.invoke('ripple.run', { tell: !book && !onNotes }) as Ran;
      say(`${ran.said.message} ${ran.said.detail}`);
    } catch (err) {
      say(`Ripple stopped: ${err instanceof Error ? err.message : String(err)}`, true);
    } finally {
      hold(false);
    }
    if (book) pane.show();
    await draw();
  };

  const ripplePage = async () => {
    if (busy) return;
    hold(true);
    const shown = pane.show();
    try {
      const said = await rippleThisPage(neo, o.currentPage);
      say(said.text, said.bad);
      // out of sight beside a book, as on the Outline tab, it is said in NEO's own line
      if (!shown) foot(said.text);
    } finally {
      hold(false);
    }
    await draw();
  };

  runButton.addEventListener('click', () => { run().catch((err: unknown) => console.debug('hoard: ripple.run', err)); });
  folderButton.addEventListener('click', () => {
    neo.invoke('ripple.folder').catch((err: unknown) => say(`The folder did not open: ${err instanceof Error ? err.message : String(err)}`, true));
  });
  neo.addCommand('run-ripple', run);
  neo.addCommand('ripple-page', ripplePage);
  neo.on('book-open', () => draw());

  return { run, ripplePage, draw, drawNotes: typed.draw, decide };
}
