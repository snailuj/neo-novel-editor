import type { At, Now } from './sign-in-gate.ts';
import { cardWords, type Kind } from './sign-in-words.ts';
import type { Say } from './status.ts';

// What is seen of the sign-in: the words, the one button, and where a device is added its code and name.

export interface CardOptions {
  t: Say;
  kind: Kind;
  add(code: string, name: string): void;
  check(): void;
}
export interface Card {
  /** The one box, with the id and the name a screen reader gives it. */
  readonly box: HTMLElement;
  /** What it was last drawn for. */
  readonly at: At;
  draw(now: Now): void;
  /** Where the keyboard goes as the card comes up: the button, or the card itself while there is more to read first. */
  focus(): void;
}

/** What to run on the computer. Not for translating. */
const COMMAND = 'npm run devices -- add';
/** A quick answer needs no words about waiting for it. */
const SAY_AFTER = 700;
/** A phone has one name in the list on the computer, and so has each browser. */
const guess = (t: Say) => (matchMedia('(pointer: coarse)').matches ? t('My phone') : t('My computer'));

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

function fieldsOf(t: Say) {
  const code = make('input', { id: 'sign-in-code', type: 'text', autocomplete: 'off', spellcheck: false, enterKeyHint: 'next' }, { autocapitalize: 'characters', autocorrect: 'off', 'aria-describedby': 'sign-in-wrong', placeholder: 'XXXXX-XXXXX' });
  const name = make('input', { id: 'sign-in-device', type: 'text', autocomplete: 'off', enterKeyHint: 'done', maxLength: 60, value: guess(t) });
  const labels = [make('label', { htmlFor: code.id }), make('label', { htmlFor: name.id })] as const;
  const fields = make('div', { className: 'sign-in-fields' });
  fields.append(make('code', { textContent: COMMAND }), labels[0], code, labels[1], name);
  return {
    fields, code, name,
    draw() {
      labels[0].textContent = t('Code');
      labels[1].textContent = t('Name for this device');
    },
  };
}

export function createCard({ t, kind, add, check }: CardOptions): Card {
  const box = make(kind === 'page' ? 'div' : 'section', { id: 'sign-in', className: `sign-in-${kind}` }, {
    ...(kind === 'page' ? { role: 'dialog', tabindex: '-1' } : {}), 'aria-labelledby': 'sign-in-name', 'aria-describedby': 'sign-in-about',
  });
  const form = make('form', { noValidate: true });
  // in Quick note the box itself is not drawn (web/sign-in.css), and what is not drawn may not take the focus
  const heading = kind === 'page' ? make('h1', { id: 'sign-in-name' }) : make('h2', { id: 'sign-in-name', tabIndex: -1 });
  const about = make('div', { id: 'sign-in-about' });
  const wrong = make('p', { id: 'sign-in-wrong' }, { role: 'alert' });
  const button = make('button', { type: 'submit' });
  const foot = make('p', { className: 'sign-in-foot' });
  const { fields, code, name, draw: drawFields } = fieldsOf(t);
  const text = make('div', { className: 'sign-in-text' });
  text.append(heading, about, fields, wrong);
  form.append(...(kind === 'page' ? [make('p', { className: 'sign-in-mark', textContent: 'Neohoard' }, { 'aria-hidden': 'true' })] : []), text, button, foot);
  box.append(form);
  let now: Now = { at: 'looking', problem: null, alone: false };
  let say: ReturnType<typeof setTimeout> | undefined;

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (now.at === 'covered') check();
    if (now.at !== 'not-added') return;
    if (code.value.trim()) add(code.value, name.value.trim() || guess(t));
    else {
      write(wrong, t('Type the code from the computer first.'));
      code.setAttribute('aria-invalid', 'true');
      code.focus();
    }
  });

  return {
    box,
    get at() { return now.at; },
    draw(next) {
      now = next;
      clearTimeout(say);
      box.classList.toggle('sign-in-hushed', now.at === 'looking');
      if (now.at === 'looking') say = setTimeout(() => { box.classList.remove('sign-in-hushed'); }, SAY_AFTER);
      const words = cardWords(t, now, kind);
      const busy = now.at === 'checking' || now.at === 'adding';
      const adding = now.at === 'not-added' || now.at === 'adding';
      write(heading, words.heading);
      about.replaceChildren(...words.lines.map((textContent) => make('p', { textContent })));
      fields.hidden = !adding;
      drawFields();
      for (const field of [code, name]) field.readOnly = busy;
      code.toggleAttribute('aria-invalid', now.problem === 'bad-code');
      if (now.problem === 'bad-code') code.setAttribute('aria-invalid', 'true');
      write(wrong, words.wrong);
      write(button, words.button);
      // not `disabled`: that would take the keyboard off it. The gate takes no press while one is under way.
      button.toggleAttribute('aria-disabled', busy);
      if (busy) button.setAttribute('aria-disabled', 'true');
      box.setAttribute('aria-busy', String(busy || now.at === 'looking'));
      write(foot, words.foot ?? '');
    },
    focus() { (now.at === 'covered' || now.at === 'checking' ? button : box).focus({ preventScroll: true }); },
  };
}
