import { focused, hereNow, type Here } from '../palette/here.ts';
import type { Device, Devices, Now } from './devices-state.ts';
import { aboutDevice, viewWords, waitWords } from './devices-words.ts';
import { COVERED } from './sign-in-cover.ts';
import type { Say } from './status.ts';

// The Devices screen as it is seen: one dialog for every view of devices-state.ts, with its two buttons always the same
// two, and the focus put where each view starts.

function make<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, attributes: Record<string, string> = {}): HTMLElementTagNameMap[K] {
  const el = Object.assign(document.createElement(tag), props);
  for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
  return el;
}
/** Said again by a screen reader only when it changes. */
function write(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
  el.hidden = !text;
}
const paragraph = (textContent: string, className = '') => make('p', { textContent, className });

export interface DialogOptions { t: Say; locale(): string; ui(): Devices }

export function createDialog({ t, locale, ui }: DialogOptions) {
  const back = make('div', { id: 'devices', className: 'modal-backdrop', hidden: true });
  const box = make('div', { className: 'modal devices' }, { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'devices-name', tabindex: '-1' });
  const heading = make('h2', { id: 'devices-name' });
  const about = make('div', { id: 'devices-about' });
  const done = make('p', { id: 'devices-done' }, { role: 'status' });
  const wrong = make('p', { id: 'devices-wrong' }, { role: 'alert' });
  const main = make('button', { type: 'button', className: 'btn-gold' });
  const leave = make('button', { type: 'button', className: 'devices-leave' });
  const buttons = make('div', { className: 'devices-buttons' });
  buttons.append(main, leave);
  box.append(heading, done, about, wrong, buttons);
  back.append(box);
  /** Where the person was as the dialog came up. */
  let from: Here | null = null;

  function rowOf(device: Device): HTMLLIElement {
    const row = make('li');
    const words = make('div');
    words.append(paragraph(device.name, 'devices-device'), paragraph(aboutDevice(t, device, locale()), 'devices-more'));
    const remove = make('button', { type: 'button', textContent: t('Remove') }, { 'aria-label': t('Remove {name}', { name: device.name }), 'data-device': device.id });
    remove.addEventListener('click', () => { ui().ask(device.id); });
    row.append(words, remove);
    return row;
  }
  function listOf(items: HTMLLIElement[], className: string): HTMLUListElement {
    const list = make('ul', { className }, { role: 'list' }); // Safari takes the role from a list drawn with no marks
    list.append(...items);
    return list;
  }
  function codeParts({ code, address }: NonNullable<Now['code']>): HTMLElement[] {
    return [
      ...(address ? [paragraph(t('On the new device, open this address:')), paragraph(address, 'devices-address')]
        : [paragraph(t('On the new device:')), paragraph(t('Open your Neohoard address that starts with https://'), 'devices-address')]),
      paragraph(t('Then type this code:')), paragraph(code, 'devices-code'),
    ];
  }
  function waitPart(where: Now['waits'][number]): HTMLLIElement {
    const { text, page } = waitWords(t, where);
    const item = make('li', { textContent: text });
    if (page) item.append(' ', make('a', { href: page.address, textContent: page.name }));
    return item;
  }
  function aboutParts(now: Now): HTMLElement[] {
    const { lines, foot } = viewWords(t, now);
    return [
      ...lines.map((line) => paragraph(line)),
      ...(now.at === 'list' ? [listOf(now.devices.map(rowOf), 'devices-list')] : []),
      ...(now.code ? codeParts(now.code) : []),
      ...(now.at === 'waits' ? [listOf(now.waits.map(waitPart), 'devices-waits')] : []),
      ...(foot ? [paragraph(foot, 'devices-more')] : []),
    ];
  }

  const removeOf = (id: string | undefined) => (id ? about.querySelector<HTMLElement>(`[data-device="${CSS.escape(id)}"]`) : null);
  /** Never on a button that removes: what it does is to be read first. */
  function startOf(now: Now, was: Now): HTMLElement {
    if (now.at === 'sure') return leave;
    if (now.at === 'unread') return main;
    if (now.at !== 'list' || now.done || now.problem) return box;
    if (was.at === 'sure' || was.at === 'waits') return removeOf(was.target?.id) ?? box;
    return was.at === 'code' || was.at === 'spent' ? main : box;
  }

  function open(): void {
    from = hereNow();
    back.hidden = false;
    if (!back.isConnected) document.body.append(back);
  }
  function close(): void {
    back.hidden = true;
    from?.back();
    from = null;
  }

  function drawView(now: Now, was: Now): void {
    const { heading: name } = viewWords(t, now);
    const at = focused();
    const kept = now.at === was.at && at instanceof HTMLElement ? at.dataset.device : undefined;
    write(heading, name);
    about.replaceChildren(...aboutParts(now));
    // the list is long to have read out unasked
    if (now.at === 'list') box.removeAttribute('aria-describedby');
    else box.setAttribute('aria-describedby', about.id);
    box.scrollTop = 0;
    if (document.documentElement.classList.contains(COVERED)) return;
    if (now.at !== was.at) startOf(now, was).focus({ preventScroll: true });
    else if (kept && !at!.isConnected) (removeOf(kept) ?? box).focus({ preventScroll: true });
  }

  main.addEventListener('click', () => {
    const { at } = ui().now;
    if (at === 'unread') ui().again();
    else if (at === 'sure' || at === 'waits') ui().remove();
    else ui().add();
  });
  leave.addEventListener('click', () => { ['list', 'loading', 'unread'].includes(ui().now.at) ? ui().close() : ui().back(); });
  back.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      ui().close();
    }
    if (event.key !== 'Tab') return;
    const stops = [...box.querySelectorAll<HTMLElement>('button, a')].filter((el) => el.checkVisibility());
    const at = stops.indexOf(focused() as HTMLElement);
    const next = event.shiftKey ? (at <= 0 ? stops.length - 1 : at - 1) : (at + 1) % stops.length;
    event.preventDefault();
    stops[next]?.focus();
  });
  // Back, and whatever else closes the app's dialogs, hides them (pocket-bridge.js)
  new MutationObserver(() => { if (back.hidden) ui().close(); }).observe(back, { attributeFilter: ['hidden'] });

  return {
    draw(now: Now, was: Now): void {
      if (now.at === 'closed') return close();
      if (was.at === 'closed') open();
      const isSame = now.at === was.at && now.devices === was.devices && now.waits === was.waits && now.unreadable === was.unreadable;
      if (!isSame) drawView(now, was);
      const words = viewWords(t, now);
      write(done, words.done);
      write(wrong, words.wrong);
      write(main, words.main);
      write(leave, words.leave);
      // not `disabled`: that would take the keyboard off it. The state takes no press while one is under way.
      if (now.busy) main.setAttribute('aria-disabled', 'true');
      else main.removeAttribute('aria-disabled');
      box.setAttribute('aria-busy', String(now.busy !== null || now.at === 'loading'));
    },
    /** The cover is gone, and what it gave the focus back to may have been drawn anew under it. */
    uncovered(): void {
      if (!back.hidden && !box.contains(focused())) box.focus({ preventScroll: true });
    },
  };
}
