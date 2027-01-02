// The quick capture page: one box to write in, the newest captures below it, and a list opened
// in place to tick off. This file is the page itself; what is kept, sent and changed is
// capture-desk.ts, and the words of a page are capture-page.ts and capture-read.ts.
//
// What each control does, by what is there already. Every state looks different.
//
// THE BOX        type               Tick list          Save                          Save again              reload
//   empty        a draft, kept      boxes in margin    asks for words                the same                empty
//   draft        kept as typed      boxes, new title   on the phone, box emptied     button is off: nothing  the draft
//   saving       a new draft        as above           button is off: nothing        nothing                 sent on load
//   not stored   the words stay     as above           sends from the box, and only  same words, same note   lost, and the
//                                                      an answer empties it                                  page said so
//   Undoing a save is done in Neohoard: this page deletes nothing.
//   Each tab has its own draft. On load it takes its own back, or the newest that a closed tab
//   left. Any others are offered: "1 more unsaved note", and a button that puts it in the box
//   and what was in the box aside. The words of "Add an item" are kept the same way, per list.
//
// AN OPEN PAGE   tap an item        tap it again       Add item                      Back                    changed elsewhere
//   list         ticked, at once    ticked off         a new last line, box emptied  the list of captures    shown, with the
//                                                                                                            waiting taps on it
//   read-only    nothing to tap     --                 no box                        the same                shown
//   not here     --                 --                 no box                        the same                shown once it answers
//   Where there is no box but words were typed for one, the box stays, and adding them makes a new list.
//   An added item is undone by ticking it, or in Neohoard. Adding with no words does nothing.
//
// WHAT WAITS     nothing            just made          no answer in 2 s              refused                 not stored
//   says         Saved, or nothing  Saving on button   Kept on this phone, how many  which one, and why      keep this page open
//   tried again  --                 --                 on load, online, on showing, every 15 s, and with each new change
//
// A CHECK DUE    the box            notes made here    all other notes               an open page                after the check
//   (sign-in)    as ever, a note    shown while they   a panel with Unlock in their  the same panel, unless it   as it was: page, scroll, the
//                is sent at once    are not sent       place, and ticks wait         is one not sent yet         item typed, and what was said
import { hereNow, type Here } from '../palette/here.ts';
import { createRemote } from '../store/sync/remote.ts';
import { createDesk, type Notice, type Row, type Tapped, type View } from './capture-desk.ts';
import { createDrafts, type Draft } from './capture-drafts.ts';
import { compose, item, linesOf, read } from './capture-page.ts';
import type { Line } from './capture-read.ts';
import { createStore, newId } from './capture-store.ts';
import { startSignIn } from './sign-in.ts';
import type { Card } from './sign-in-card.ts';
import type { Now } from './sign-in-gate.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const box = $<HTMLTextAreaElement>('text');
const asList = $<HTMLInputElement>('as-list');
const save = $<HTMLButtonElement>('save');
const itemBox = $<HTMLInputElement>('item');

const PATIENCE_MS = 2000;

/** The phone has no console to read, so what should not have happened goes to the server's log too. */
function report(err: unknown): void {
  const message = err instanceof Error ? err.stack ?? err.message : String(err);
  console.error(message);
  fetch('/v1/log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: message.slice(0, 4000) }) })
    .catch((e: unknown) => { console.info(`not reported: ${String(e)}`); });
}

function openStorage(which: 'localStorage' | 'sessionStorage'): Storage | null {
  try { return window[which]; } catch (err) {
    console.info(`no ${which}: ${String(err)}`);
    return null;
  }
}

const log = (message: string) => { console.info(message); };
const store = createStore(openStorage('localStorage'), log);
/** Kept by the browser for this tab, through a reload and through being thrown away. */
const session = createStore(openStorage('sessionStorage'), log);

function deviceName(): string {
  const known = store.get<string>('device');
  if (known) return known;
  const name = `phone-${[...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  store.spare('device', name);
  return name;
}

/** The page as it was when a check fell due, for after it. */
let before: { here: Here; top: number; problem: string; done: string } | null = null;

/** The page can be drawn: the sign-in starts before it can. */
let begun = false;

/** The panel that stands where the notes were. The box above it stays in use, so the keyboard is not taken from it. */
function panel(card: Card) {
  return {
    leave() {
      before = { here: hereNow(), top: $('scroll').scrollTop, problem, done };
      problem = done = '';
    },
    draw(now: Now) {
      const pressed = card.at === 'checking' || card.at === 'adding';
      card.draw(now);
      if (now.at === 'open') card.box.remove();
      else if (!card.box.isConnected) $('scroll').append(card.box);
      if (begun) render();
      // the button is always in view, and what became of pressing it may not be
      if (pressed && now.problem && card.box.isConnected) $('sign-in-wrong').scrollIntoView({ block: 'nearest' });
    },
  };
}
const signIn = startSignIn({ t: (text) => text, kind: 'notes', holds: () => false, shown: panel });
const locked = () => signIn.now.at !== 'open';

const desk = createDesk({
  remote: createRemote({ url: location.origin, device: deviceName(), timeoutMs: PATIENCE_MS * 10, fetch: signIn.fetch }),
  unlocked: () => !locked(),
  store, log, now: () => new Date(), notice: (what) => { problem = noticed(what); render(); }, changed: () => { render(); },
});

/** Each load of the page is a tab of its own; the id it had before is how it finds its words again. */
const tab = newId();
const HERE_MS = 300;

/** The other open tabs, as far as they answer: a frozen one does not, and still has its words when it wakes. */
function openTabs(): () => Promise<Set<string>> {
  if (typeof BroadcastChannel === 'undefined') return async () => new Set();
  const channel = new BroadcastChannel('neo.capture');
  let heard = new Set<string>();
  channel.addEventListener('message', ({ data }: MessageEvent<string>) => { if (data === 'who') channel.postMessage(tab); else heard.add(data); });
  return async () => {
    const answers = new Set<string>();
    heard = answers;
    channel.postMessage('who');
    await new Promise((resolve) => { setTimeout(resolve, HERE_MS); });
    return answers;
  };
}

const drafts = createDrafts({ store, tab, before: session.get<string>('tab'), home: (place) => desk.open(place)?.key ?? place, here: openTabs(), now: () => Date.now() });
session.spare('tab', tab);

/** What went wrong last, until the next thing is done. */
let problem = '';
/** What was saved last, until something new is typed. */
let done = '';
/** While a change has only just been made, nothing is said yet about it waiting. */
let hushed = false;
let saidWaiting = false;
let saving = false;
let savedAt = 0;

// ---- the words of the page

const quote = (title: string) => `"${title}"`;

function noticed({ kind, title, words }: Notice): string {
  const all = words.map(quote).join(', ');
  if (kind === 'missed') return `${all} ${words.length === 1 ? 'is' : 'are'} no longer in ${quote(title)}, so nothing was ticked.`;
  if (words.length === 0) return `${quote(title)} is no longer a list in the inbox, so your ticks were not saved.`;
  return `${quote(title)} is no longer a list in the inbox. What you added is now in a new list with the same name: ${all}.`;
}

function wrongText(): string {
  if (problem) return problem;
  if (desk.loose()) return 'This phone will not store that change. Keep this page open until it is saved.';
  const [refused] = desk.refused();
  if (refused && locked()) return 'The server would not take one of your changes. Unlock your notes to see which.';
  if (refused) return `The server would not take ${quote(refused.title)} (${refused.code}). It is still on this phone: open it below to copy the words.`;
  return !drafts.loose() ? '' : 'This phone will not keep a draft: its storage is full or blocked. Save before you leave this page.';
}

/** What the words that wait are waiting for. */
function untilWhen(): string {
  const { at, alone, problem: why } = signIn.now;
  if (at === 'not-added' || at === 'adding') return 'once you add this device';
  const needsCheck = unsent().length === 0 ? why !== 'no-answer' : desk.needsCheck();
  return locked() && !alone && needsCheck ? 'once you unlock your notes' : 'when the server answers';
}

function saidText(): string {
  const waiting = desk.waiting();
  if (waiting === 0 || hushed || saving) return done;
  return `Kept on this phone. ${waiting === 1 ? 'It' : 'They'} will be sent ${untilWhen()}. ${waiting} waiting.`;
}

/** "Saved" never stands beside word that something was not. */
function said(text: string): void {
  done = problem ? '' : text;
}

function recentText(rows: number): string {
  if (rows > 0 || locked()) return '';
  if (desk.reached() === null) return 'Looking for your recent notes\u2026';
  if (desk.reached()) return 'Nothing here yet. The notes and lists you save show up here.';
  return 'The server did not answer, so your recent notes cannot be shown yet. This page keeps trying.';
}

// ---- drawing

/** Changes text only when it differs, so a screen reader is not told the same thing twice. */
function write(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

/** Draws one child per row and keeps the ones already there, so focus and a finger's target stay put. */
function draw<T>(parent: HTMLElement, rows: readonly T[], key: (row: T, i: number) => string, make: (row: T) => HTMLElement, fill: (el: HTMLElement, row: T, i: number) => void): void {
  const names = rows.map(key);
  const old = new Map([...parent.children].map((el) => [(el as HTMLElement).dataset.key, el as HTMLElement]));
  for (const [name, el] of old) if (!names.includes(name ?? '')) el.remove();
  rows.forEach((row, i) => {
    const el = old.get(names[i]) ?? make(row);
    el.dataset.key = names[i];
    fill(el, row, i);
    if (parent.children[i] !== el) parent.insertBefore(el, parent.children[i] ?? null);
  });
}

function child(parent: HTMLElement, tag: string, name = '', text = ''): HTMLElement {
  const el = document.createElement(tag);
  if (name) el.className = name;
  if (text) el.textContent = text;
  parent.append(el);
  return el;
}

function rowElement(): HTMLElement {
  const li = document.createElement('li');
  const link = child(li, 'a');
  for (const name of ['row-title', 'row-count', 'row-preview', 'row-waits']) child(link, 'span', name);
  link.children[0].setAttribute('dir', 'auto');
  link.children[1].setAttribute('dir', 'auto');
  link.children[2].setAttribute('dir', 'auto');
  return li;
}

function fillRow(li: HTMLElement, row: Row): void {
  const link = li.firstElementChild as HTMLAnchorElement;
  link.href = `#${encodeURIComponent(row.key)}`;
  const texts = [row.title, row.total > 0 ? `${row.ticked} of ${row.total} ticked` : '', row.preview, row.waiting ? 'Not sent yet' : ''];
  texts.forEach((text, i) => {
    const part = link.children[i] as HTMLElement;
    write(part, text);
    part.hidden = text === '';
  });
}

function lineElement(line: Line): HTMLElement {
  const li = document.createElement('li');
  li.className = line.kind;
  const holder = line.kind === 'item' ? child(li, 'label') : li;
  if (line.kind === 'item') (child(holder, 'input') as HTMLInputElement).type = 'checkbox';
  child(holder, 'span', '', line.text).setAttribute('dir', 'auto');
  return li;
}

/** For each line, how many of its kind above it read the same. */
function repeats(lines: readonly Line[]): number[] {
  const seen = new Map<string, number>();
  return lines.map(({ kind, text }) => {
    const nth = seen.get(`${kind} ${text}`) ?? 0;
    seen.set(`${kind} ${text}`, nth + 1);
    return nth;
  });
}

/** What each row said when it was drawn: a tap means those words, whatever page has come since. */
const drawnItems = new WeakMap<HTMLElement, Tapped>();

function drawList(view: View | null): void {
  const page = view?.page?.kind === 'list' ? view.page : null;
  const lines = page?.lines ?? [];
  const nths = repeats(lines);
  draw($('lines'), lines, ({ kind, text }, i) => `${kind} ${text} ${nths[i]}`, lineElement, (el, line, i) => {
    drawnItems.set(el, { text: line.text, nth: nths[i] });
    const input = el.querySelector('input');
    if (input && 'on' in line) input.checked = Boolean(line.on);
  });
  const items = page?.items ?? [];
  write($('count'), page ? `${items.filter((i) => i.on).length} of ${items.length} ticked` : '');
  $('dock-adding').hidden = page === null && itemBox.value === '';
}

/** Words other tabs left, for the box that is showing. */
function drawOthers(place: string): void {
  const others = drafts.others(place);
  $('more').hidden = others === 0;
  write($('more-about'), `${others} more unsaved ${place === '' ? 'note' : 'item'}${others === 1 ? '' : 's'}`);
  write($('more-open'), others === 1 ? 'Open it' : 'Open the next');
}

/** A note, or a page this phone cannot change, as paragraphs. */
function drawWords(view: View | null): void {
  const page = view?.page;
  const text = page ? page.lines.map((line) => line.text) : view?.words ?? [];
  // a note is named by its first line, which the title above has said already
  const words = page?.kind === 'list' ? [] : text.slice(text[0] === view?.title ? 1 : 0);
  draw($('words'), words, (_, i) => String(i), () => { const p = document.createElement('p'); p.dir = 'auto'; return p; }, (el, line) => { write(el, line); });
}

function readingText(view: View | null): string {
  if (view) return view.page ? '' : 'You can only read this page here. Change it in Neohoard on your computer.';
  if (missing) return 'This page is no longer in the inbox.';
  if (notGiven && desk.reached() !== false) return 'The server did not give this page. Go back and open it again in a moment.';
  return desk.reached() === false ? 'This page is not kept on this phone. It opens when the server answers.' : 'Opening\u2026';
}

/** In place of the name of a page behind the panel. Not nothing, for Back from there to the box to be heard of. */
const LOCKED = 'locked';
/** What the address said, and its state, kept where a reload and Back find them and nobody reads them. */
interface Behind { behind: string; state: unknown }
function behind(): Behind | null {
  const was = history.state as Behind | null;
  return location.hash === `#${LOCKED}` && typeof was?.behind === 'string' ? was : null;
}

/** The page the address asks for, or null for the box. */
function openKey(): string | null {
  const hash = location.hash.slice(1);
  if (hash === LOCKED) return behind()?.behind ?? null;
  if (hash === '') return null;
  try { return decodeURIComponent(hash); } catch (err) { log(`bad address: ${String(err)}`); return null; }
}

/** Keeps the name of a page that is behind the panel out of the address, and puts it back after. */
function address(key: string | null, shut: boolean): void {
  const was = behind();
  if (shut && !was) history.replaceState({ behind: key, state: history.state }, '', `#${LOCKED}`);
  if (!shut && was) history.replaceState(was.state, '', `#${encodeURIComponent(was.behind)}`);
}

/** The title of the open page, kept for when the page itself is gone. */
let lastTitle = '';
/** The server has no such page. */
let missing = false;
/** The server was asked for the open page and gave no whole answer. */
let notGiven = false;

function drawReading(key: string): void {
  const view = desk.open(key);
  // a capture opened while it waited has its own place on the server now
  if (view && view.key !== key) history.replaceState(history.state, '', `#${encodeURIComponent(view.key)}`);
  if (view) lastTitle = view.title;
  write($('title'), lastTitle || key.replace(/^inbox\/|\.html$/g, ''));
  drawList(view);
  drawWords(view);
  write($('reading-about'), readingText(view));
}

/** Notes made here that the server does not have: no check stands before those. */
const unsent = () => desk.rows().filter((row) => desk.waits(row.key));
/** Whether the page at `key` is behind the panel. */
const isShut = (key: string | null) => key !== null && locked() && !desk.waits(key);

function drawWriting(): void {
  const rows = locked() ? unsent() : desk.rows();
  write($('recent-name'), locked() ? 'Not sent yet' : 'Recent');
  $('recent-name').hidden = locked() && rows.length === 0;
  if (!fingerDown) draw($('recent'), rows, (row) => row.id, rowElement, fillRow);
  write($('recent-about'), recentText(rows.length));
  $('dock-adding').hidden = true;
  save.disabled = saving;
  write(save, saving ? 'Saving\u2026' : asList.checked ? 'Save list' : 'Save note');
}

/** While a finger is on the page its rows stay where they are, so it lifts off the one it came down on. */
let fingerDown = false;
let lifting: ReturnType<typeof setTimeout> | undefined;

/** The tap a finger made comes just after it lifts, and is on the rows as they were. */
const TAP_MS = 150;

function touched(): void {
  clearTimeout(lifting);
  fingerDown = true;
}

function lifted(): void {
  clearTimeout(lifting);
  lifting = setTimeout(() => {
    if (!fingerDown) return;
    fingerDown = false;
    render();
  }, TAP_MS);
}

function render(): void {
  const key = openKey();
  const shut = isShut(key);
  address(key, shut);
  $('writing').hidden = key !== null;
  $('name').hidden = key !== null;
  $('dock-writing').hidden = key !== null;
  $('reading').hidden = key === null || shut;
  $('back').hidden = key === null;
  if (key === null) drawWriting(); else if (shut) $('dock-adding').hidden = true; else if (!fingerDown) drawReading(key);
  if (shut) $('more').hidden = true; else drawOthers(key ?? '');
  if (saidWaiting && desk.waiting() === 0) { said('Saved. Nothing is waiting.'); saidWaiting = false; }
  write($('wrong'), wrongText());
  write($('said'), saidText());
  if (desk.waiting() > 0 && !hushed && !saving) saidWaiting = true;
  document.title = key === null || shut ? 'Quick note in Neohoard' : `${$('title').textContent} in Neohoard`;
}

// ---- the box

function about(title: string | undefined, own: boolean): string {
  if (!asList.checked) return title === undefined ? '' : `Title: ${title}`;
  if (own) return `Title: ${title}`;
  return `${title === undefined ? 'One item on each line.' : `Title: ${title}.`} For your own title, start with a line like "Shopping:".`;
}

/** The title it will have, and in the margin the boxes its lines will get. */
function drawBox(): void {
  const reading = read(box.value, asList.checked, new Date());
  write($('ask'), asList.checked ? "What's on the list?" : "What's on your mind?");
  const own = asList.checked && reading !== null && /[:\uff1a]$/.test(item(linesOf(box.value).find((l) => item(l).text) ?? '').text);
  write($('about'), about(reading?.title, own));
  $('about').classList.remove('wrong');
  box.removeAttribute('aria-invalid');
  $('sheet').classList.toggle('list', asList.checked);
  drawMargin(own);
}

/** The same words behind the box: they give it its height, and each line of a list its tick box. */
function drawMargin(own: boolean): void {
  const lines = box.value.split('\n').map((text) => ({ text: text || '\u200b', item: asList.checked ? item(text.trim()) : { text: '', on: false } }));
  const title = own ? lines.findIndex((line) => line.item.text !== '') : -1;
  const margin = $('margin');
  // the box takes its direction from its words, and its boxes stand where its lines start
  margin.dir = getComputedStyle(box).direction;
  draw(margin, lines, (_, i) => String(i), () => document.createElement('div'), (el, line) => {
    write(el, line.text);
    const isTitle = el.dataset.key === String(title);
    el.classList.toggle('named', isTitle);
    el.classList.toggle('boxed', !isTitle && line.item.text !== '');
    el.classList.toggle('on', !isTitle && line.item.on && line.item.text !== '');
  });
}

function keepDraft(): void {
  drafts.keep('', box.value, asList.checked);
}

function typed(): void {
  done = '';
  problem = '';
  keepDraft();
  drawBox();
  render();
}

function typedItem(): void {
  const key = openKey();
  if (key !== null) drafts.keep(key, itemBox.value, false);
  render();
}

function emptyBox(): void {
  box.value = '';
  keepDraft();
  drawBox();
}

/** Sends, and gives the server a moment before the page says that anything waits. */
async function push(): Promise<void> {
  hushed = true;
  render();
  const sent = desk.send();
  await Promise.race([sent, new Promise((resolve) => { setTimeout(resolve, PATIENCE_MS); })]);
  hushed = false;
  sent.then(render, report);
}

async function saveBox(): Promise<void> {
  if (saving) return;
  const capture = compose(box.value, asList.checked, new Date());
  if (!capture) {
    // the second tap of a double tap finds the box already emptied by the first
    if (Date.now() - savedAt > 1000) askForWords();
    return;
  }
  saving = true;
  done = '';
  problem = '';
  try {
    const id = desk.keep(capture);
    if (id === null) await saveFromBox(capture);
    else {
      emptyBox();
      await push();
      if (!desk.waits(id)) done = `Saved ${quote(capture.title)}.`;
    }
  } finally {
    saving = false;
    savedAt = Date.now();
    render();
  }
}

async function saveFromBox(capture: NonNullable<ReturnType<typeof compose>>): Promise<void> {
  const before = box.value;
  render();
  if (await desk.sendNow(capture)) {
    done = `Saved ${quote(capture.title)}.`;
    if (box.value === before) emptyBox();
  } else problem = 'Not saved. This phone will not store the note, and the server has not said that it has it. Your words are still in the box: keep this page open and save again in a moment.';
}

function askForWords(): void {
  box.setAttribute('aria-invalid', 'true');
  write($('about'), 'Write something first.');
  $('about').classList.add('wrong');
  box.focus();
}

// ---- an open page

function ticked(input: HTMLInputElement): void {
  const key = openKey();
  if (key === null) return;
  problem = '';
  done = '';
  fingerDown = false;
  desk.tick(key, drawnItems.get(input.closest('li')!)!, input.checked);
  push().then(() => { if (desk.waiting() === 0) said('Saved.'); render(); }, report);
}

function added(): void {
  const key = openKey();
  const { text } = item(itemBox.value.trim());
  if (key === null || text === '') return;
  problem = '';
  done = '';
  desk.add(key, text);
  itemBox.value = '';
  drafts.keep(key, '', false);
  $('lines').lastElementChild?.scrollIntoView({ block: 'nearest' });
  push().then(() => { if (desk.waiting() === 0) said(`Saved ${quote(text)}.`); render(); }, report);
}

/** Where the list of captures was scrolled to, and which was opened, for coming back to. */
let left = { key: '', top: 0 };

function moved(): void {
  const key = openKey();
  fingerDown = false;
  done = '';
  problem = '';
  missing = false;
  notGiven = false;
  itemBox.value = key === null ? '' : drafts.take(key)?.text ?? '';
  if (key !== null) left = { key, top: $('scroll').scrollTop };
  lastTitle = '';
  render();
  if (key === null) {
    $('scroll').scrollTop = left.top;
    const from = [...$('recent').querySelectorAll('a')].find((a) => a.hash === `#${encodeURIComponent(left.key)}`);
    (from ?? $('name')).focus({ preventScroll: true });
    return;
  }
  $('scroll').scrollTop = 0;
  $(isShut(key) ? 'sign-in-name' : 'title').focus({ preventScroll: true });
  askFor(key);
}

/** The page opened, where the phone has none of it. */
function askFor(key: string): void {
  if (!locked() && !desk.open(key)) desk.fetch(key).then((found) => { missing = !found; render(); }, (err: unknown) => { log(`not opened: ${String(err)}`); notGiven = true; render(); });
}

function goBack(): void {
  if ((behind()?.state ?? history.state) === 'opened here') { history.back(); return; }
  history.replaceState(null, '', location.pathname);
  moved();
}

// ---- starting

/** iOS lays its keyboard over the page. Pinching to zoom shrinks the same view, and is not a keyboard. */
function liftDock(): void {
  const view = window.visualViewport;
  if (!view) return;
  const covered = view.scale > 1.01 ? 0 : Math.max(0, innerHeight - view.height - view.offsetTop);
  document.documentElement.style.setProperty('--kb', `${Math.round(covered)}px`);
}

function fillBox({ text, list }: Draft): void {
  box.value = text;
  asList.checked = list;
  drawBox();
}

function restoreDraft(): void {
  const draft = drafts.take('');
  if (!draft) return;
  const early = box.value;
  fillBox(draft);
  if (early === '') return;
  // words typed before this script arrived come after the draft, not instead of it
  box.value = draft.text ? `${draft.text}\n${early}` : early;
  keepDraft();
}

/** Asks which tabs are open, then fills an empty box with what one that is gone left for it. */
async function lookForDrafts(): Promise<void> {
  await drafts.look();
  const key = openKey();
  const note = box.value === '' && !saving ? drafts.take('') : null;
  if (note) fillBox(note);
  if (key !== null && itemBox.value === '') itemBox.value = drafts.take(key)?.text ?? '';
  render();
}

function openOther(): void {
  const key = openKey();
  const next = drafts.open(key ?? '');
  problem = next || drafts.others(key ?? '') === 0 ? '' : 'This phone has no room to put these words aside. Save them first, then open the other.';
  if (next && key === null) fillBox(next);
  if (next && key !== null) itemBox.value = next.text;
  render();
  (key === null ? box : itemBox).focus();
}

/** Shown again after a while: another tab may have taken these words for a closed tab's. */
function shownAgain(): void {
  session.spare('tab', tab);
  if (box.value !== '') keepDraft();
  if (itemBox.value !== '') typedItem();
  drawBox();
  lookForDrafts().catch(report);
}

const sync = () => { desk.sync().catch(report); };

/** After a check: everything as it was, but for what was typed in the box since. */
function unlocked(): void {
  const was = before;
  before = null;
  fingerDown = false; // the one on Unlock, which is no longer there to lift off
  render();
  const key = openKey();
  if (key !== null) askFor(key);
  sync();
  if (!was && key !== null) $('title').focus({ preventScroll: true });
  if (!was) return;
  problem ||= was.problem;
  done ||= was.done;
  render();
  if (document.activeElement === box) return;
  $('scroll').scrollTop = was.top;
  was.here.back();
}

function listen(): void {
  box.addEventListener('input', typed);
  asList.addEventListener('change', typed);
  $('compose').addEventListener('submit', (e) => { e.preventDefault(); saveBox().catch(report); });
  box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); saveBox().catch(report); } });
  $('scroll').addEventListener('pointerdown', touched);
  for (const name of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(name, lifted);
  $('lines').addEventListener('change', (e) => { ticked(e.target as HTMLInputElement); });
  $('dock-adding').addEventListener('submit', (e) => { e.preventDefault(); added(); });
  itemBox.addEventListener('input', typedItem);
  $('more-open').addEventListener('click', openOther);
  $('back').addEventListener('click', goBack);
  $('recent').addEventListener('click', () => { opening = true; });
  window.addEventListener('hashchange', () => {
    if (opening) history.replaceState('opened here', '');
    opening = false;
    moved();
  });
  window.addEventListener('online', sync);
  window.addEventListener('storage', render);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { shownAgain(); sync(); } });
  window.addEventListener('pageshow', (e) => { if (e.persisted) shownAgain(); });
  window.visualViewport?.addEventListener('resize', liftDock);
  window.visualViewport?.addEventListener('scroll', liftDock);
  window.addEventListener('error', (e) => { report(e.error ?? e.message); });
  window.addEventListener('unhandledrejection', (e) => { report(e.reason); });
}

/** Keeps the page's files on the phone. Only https and localhost have the means; plain http stays online only. */
function holdForOffline(): void {
  navigator.serviceWorker?.register('/capture-sw.js', { scope: '/capture' })
    .catch((err: unknown) => { report(new Error(`the quick note will not open offline: ${String(err)}`)); });
}

/** A row was tapped, so Back has somewhere on this page to go back to. */
let opening = false;

begun = true;
signIn.onOpen(unlocked);
listen();
restoreDraft();
liftDock();
drawBox();
if (openKey() === null) render(); else moved();
lookForDrafts().catch(report);
sync();
holdForOffline();
