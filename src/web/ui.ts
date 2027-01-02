// What the browser's page adds to Pocket's: the line about the server, the notices that stay until
// dismissed, the screen shown when the library cannot be read at start, and downloads.
import { downWords, netLine, noticeLine, type NetState, type Say } from './status.ts';
import { keepNotices } from './notices.ts';
import type { News } from './devices.ts';
import type { Notice } from './writes.ts';

function element<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}): HTMLElementTagNameMap[K] {
  return Object.assign(document.createElement(tag), props);
}

/** The line and the notices take room at the top; the words stay where they were on the screen. */
function makeRoom(height: number, before: number): void {
  const make = () => document.documentElement.style.setProperty('--net', `${height}px`);
  // a note holds its own text still (wiki/save-card.ts)
  const { hoard } = window as unknown as { hoard?: { paneMarks: { still(draw: () => void): void } } };
  if (hoard) hoard.paneMarks.still(make);
  else make();
  const scroller = document.getElementById('paper-scroll');
  if (!scroller) return;
  scroller.scrollTop += height - before;
  const selection = window.getSelection();
  if (!selection?.rangeCount || !scroller.contains(selection.anchorNode)) return;
  const caret = selection.getRangeAt(0).getBoundingClientRect();
  const top = scroller.getBoundingClientRect().top;
  if (caret.height && caret.top < top) scroller.scrollTop -= top - caret.top + 8; // never over the caret's line
}

export function createStatusLine({ t, storage, state }: { t: Say; storage: Storage | null; state(): NetState }) {
  const box = element('div', { id: 'web-net' });
  box.setAttribute('role', 'status');
  const line = element('p', { className: 'web-line', hidden: true });
  const list = element('ul');
  box.append(line, list);
  document.body.append(box);
  const notices = keepNotices(storage);
  let news: News[] = [];
  let shown = 0;
  let room = 0;

  function render(): void {
    const text = netLine(t, state(), Date.now());
    if (line.textContent !== text) line.textContent = text; // said again only when it changes
    line.hidden = !text;
    box.classList.toggle('on', Boolean(text) || shown > 0);
    const height = Math.ceil(box.getBoundingClientRect().height); // never short by a part of a pixel
    if (height === room) return;
    makeRoom(height, room);
    room = height;
  }

  function itemOf({ text, actions }: News): HTMLLIElement {
    const item = element('li');
    item.append(element('span', { textContent: text }), ...actions.map(({ words, act }) => {
      const button = element('button', { type: 'button', textContent: words });
      button.addEventListener('click', act);
      return button;
    }));
    return item;
  }

  function draw(): void {
    const all = notices.all();
    shown = all.length + news.length;
    list.replaceChildren(...[...news, ...all.map((notice): News => ({
      text: noticeLine(t, notice),
      actions: [{ words: t('Dismiss'), act: () => { notices.remove(notice); draw(); render(); } }],
    }))].map(itemOf));
  }

  draw();
  new ResizeObserver(render).observe(box);
  return {
    render,
    /** Another tab was told something, or had it dismissed. */
    redraw(): void { draw(); render(); },
    /** News with presses of its own (devices.ts), in place of what was told before. */
    tell(now: News[]): void {
      if (!news.length && !now.length) return;
      news = now;
      this.redraw();
    },
    notify(notice: Notice): void {
      notices.add(notice);
      this.redraw();
    },
  };
}

/** A click on `button`, or the phone saying the network is back. */
function askedAgain(button: HTMLButtonElement): Promise<void> {
  return new Promise((resolve) => {
    const done = new AbortController();
    const go = () => { done.abort(); resolve(); };
    button.addEventListener('click', go, { signal: done.signal });
    window.addEventListener('online', go, { signal: done.signal });
  });
}

/** `read`, with a full page saying why while it fails; never an empty library. */
export async function untilRead<R>(t: Say, read: () => Promise<R>, waiting: () => boolean): Promise<R> {
  let failed: unknown;
  try { return await read(); } catch (err) { failed = err; }
  const screen = element('div', { id: 'web-down' });
  screen.setAttribute('role', 'alert');
  const card = element('div');
  const heading = element('h1');
  const lines = element('div');
  const button = element('button', { type: 'button' });
  card.append(heading, lines, button);
  screen.append(card);
  document.body.append(screen);
  for (;;) {
    console.warn('the library was not read', failed);
    const words = downWords(t, failed, waiting());
    heading.textContent = words.heading;
    lines.replaceChildren(...words.lines.map((textContent) => element('p', { textContent })));
    button.textContent = t('Try again');
    button.disabled = false;
    await askedAgain(button);
    button.disabled = true;
    button.textContent = t('Trying…');
    try {
      const got = await read();
      screen.remove();
      return got;
    } catch (err) {
      failed = err;
    }
  }
}

export function download(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = element('a', { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000); // the browser reads it after the click returns
}
