import type { Source } from '../palette/sources.ts';
import type { Say } from './status.ts';

// The ways in to the Devices screen and to Lock: two buttons in the shelf's header, the same two at the end of the notes
// list, and two commands. None is there till the page is known to be a passkey device's.

export interface EntryOptions { t: Say; open(): void; lock(): void }

export function startEntries({ t, open, lock }: EntryOptions): void {
  function button(words: string, act: () => void): HTMLButtonElement {
    const el = Object.assign(document.createElement('button'), { type: 'button', className: 'web-device-button', textContent: words });
    // a press leaves the caret in the note or the chapter, for when the dialog or the cover is gone
    el.addEventListener('mousedown', (event) => { event.preventDefault(); });
    el.addEventListener('click', act);
    return el;
  }
  const both = () => [button(t('Devices'), open), button(t('Lock'), lock)];

  document.querySelector('.shelf-header-right')?.append(...both());

  const row = Object.assign(document.createElement('div'), { className: 'web-device-row' });
  row.append(...both());
  const list = document.getElementById('notes-list');
  /** The plugin fills the list after the page has loaded, and draws only its own parts of it again. */
  const put = () => { list?.querySelector('.hoard-tree-body')?.append(row); return row.isConnected; };
  if (list && !put()) new MutationObserver((_, watch) => { if (put()) watch.disconnect(); }).observe(list, { childList: true, subtree: true });

  const commands: Source = () => [
    { id: 'web/devices', words: t('Devices'), key: null, place: '', blocked: null, run: open },
    { id: 'web/lock', words: t('Lock Neohoard'), key: null, place: '', blocked: null, run: lock },
  ];
  window.NeoPalette?.add(commands);
}
