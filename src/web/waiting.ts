// The waiting tray's page: the texts scribe has made, and one of them opened beside its
// recording or photo. This file is the page itself; what is held, sent and asked is
// waiting-desk.ts, and the wording is waiting-text.ts.
//
// What each control does, by what is there already. Every state looks different.
//
// THE LIST          says                                   Try again       a row            looks again
//   looking         Looking for what is waiting            --              --               every 15 s
//   shown           the rows, newest first, by state       --              opens it         every 60 s, or 15 s
//                                                                                           while one is worked on
//   nothing         why it is empty, what to do            --              --               every 60 s
//   off             not turned on, and how to              asks again      --               every 15 s
//   no answer yet   nothing can be shown yet               asks again      --               every 15 s
//   old list        what was here when it last answered    asks again      opens it         every 15 s
//   It also looks on showing the page, on coming back online and on coming back to the list.
//   Try again is off, and says so, from a press until the answer.
//
// AN OPEN ITEM   type              Keep                    Keep again      Set aside / Put back    Next word
//   waiting      held on device    Keeping, fields locked  off: nothing    the button turns about  selects it, wraps
//     all blank  held on device    asks for words          the same        the same                none left
//   keeping      locked            off: nothing            nothing         off                     selects it
//   refused      message cleared   sends again             --              works                   selects it
//   no answer    held on device    sends again: one note   --              works                   selects it
//   set aside    held on device    keeps it                off: nothing    Put back                selects it
//   working      no fields         no button               --              works                   --
//   failed       no fields         no button               --              works                   --
//   kept         no fields         no button: kept is final                no button               --
//     and words changed here that the note may not have: shown, to copy
//     and a Keep that found a note made from another version: says so, and shows these to copy
//   gone         no fields         no button               --              no button               --
//
//   Back goes to the list and drops nothing. A reload comes back to the same item and the same
//   words. A list that says otherwise (kept elsewhere, the text has come) changes what shows.
//   Words typed in another tab show here too. Setting aside is undone by Put back. A Keep is
//   not undone here: the note is changed or deleted in Neohoard, and the original stays.
import { createStore } from './capture-store.ts';
import { createDesk, type Item } from './waiting-desk.ts';
import { startSignIn } from './sign-in.ts';
import { dayWords, factsOf, lengthWords, listProblem, marksCount, marksIn, noteName, remarksShown, suggestTitle } from './waiting-text.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const box = $<HTMLTextAreaElement>('text');
const titleBox = $<HTMLInputElement>('note-title');
const audio = $<HTMLAudioElement>('audio');
const image = $<HTMLImageElement>('image');
const pane = $('pane');
const scroll = $('scroll');

/** The phone has no console to read, so what should not have happened goes to the server's log too. */
function report(err: unknown): void {
  const message = err instanceof Error ? err.stack ?? err.message : String(err);
  console.error(message);
  fetch('/v1/log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: message.slice(0, 4000) }) })
    .catch((e: unknown) => { console.info(`not reported: ${String(e)}`); });
}

function openStorage(): Storage | null {
  try { return window.localStorage; } catch (err) {
    console.info(`no localStorage: ${String(err)}`);
    return null;
  }
}

const log = (message: string) => { console.info(message); };
const signIn = startSignIn({ t: (text) => text, kind: 'page', holds: () => true, shown: 'Waiting in Neohoard' });
const desk = createDesk({
  url: location.origin, fetch: signIn.fetch, store: createStore(openStorage(), log), log, changed: () => { render(); },
});

// ---- drawing

/** Changes text only when it differs, so a screen reader is not told the same thing twice. */
function write(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

/** Sets a field only when it differs: setting it moves the caret. */
function fill(field: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  if (field.value !== value) field.value = value;
}

/** Draws one child per row and keeps the ones already there, so focus and a finger's target stay put. */
function draw<T>(parent: Element, rows: readonly T[], key: (row: T) => string, make: () => HTMLElement, filled: (el: HTMLElement, row: T) => void): void {
  const names = rows.map(key);
  const old = new Map([...parent.children].map((el) => [(el as HTMLElement).dataset.key, el as HTMLElement]));
  for (const [name, el] of old) if (!names.includes(name ?? '')) el.remove();
  rows.forEach((row, i) => {
    const el = old.get(names[i]) ?? make();
    el.dataset.key = names[i];
    filled(el, row);
    if (parent.children[i] !== el) parent.insertBefore(el, parent.children[i] ?? null);
  });
}

// ---- the list

const GROUPS: Item['state'][] = ['waiting', 'working', 'failed', 'set-aside', 'kept'];

function rowElement(): HTMLElement {
  const li = document.createElement('li');
  const link = li.appendChild(document.createElement('a'));
  for (const name of ['row-title', 'row-facts', 'row-text', 'row-note']) {
    const span = link.appendChild(document.createElement('span'));
    span.className = name;
    span.dir = 'auto';
  }
  return li;
}

/** What a row says: what the item is called, what it is, how it starts, and what is special about it. */
function rowWords(item: Item): string[] {
  const facts = factsOf(item, new Date());
  if (item.keptAs !== null) return [noteName(item.keptAs), facts, '', desk.leftover(item.id) ? 'Has words that may not be in the note' : ''];
  if (item.text === null) return [item.name, facts, item.state === 'failed' ? item.reason ?? '' : '', ''];
  const { title, text, changed } = desk.words(item.id);
  return [title || item.name, facts, text.replace(/\s+/g, ' ').slice(0, 160), changed ? 'Changed on this device, not kept yet' : ''];
}

function fillRow(li: HTMLElement, item: Item): void {
  const link = li.firstElementChild as HTMLAnchorElement;
  link.href = `#${item.id}`;
  rowWords(item).forEach((text, i) => {
    const part = link.children[i] as HTMLElement;
    write(part, text);
    part.hidden = text === '';
  });
}

function emptyText(items: readonly Item[]): string {
  if (items.some((i) => i.state === 'waiting')) return '';
  if (items.length > 0) return 'Nothing is waiting for you.';
  return 'Nothing here yet. Drop a recording or a photo into your folder and its text shows up here.';
}

function drawTray(): void {
  const { items, unreadable, problem } = desk.listing();
  const looking = items ? emptyText(items) : 'Looking for what is waiting\u2026';
  write($('tray-wrong'), problem ? listProblem(problem, items !== null) : '');
  write($('tray-about'), problem ? '' : looking);
  $('again').hidden = problem === null;
  for (const state of GROUPS) {
    const rows = items?.filter((item) => item.state === state) ?? [];
    $(`in-${state}`).hidden = rows.length === 0;
    if (!fingerDown) draw($(`in-${state}`).querySelector('ul')!, rows, (item) => item.id, rowElement, fillRow);
  }
  const some = unreadable === 1 ? '1 item cannot be read, so it is not shown.' : `${unreadable} items cannot be read, so they are not shown.`;
  write($('unreadable'), unreadable === 0 ? '' : some);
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

// ---- the recording or the photo

/** The item whose file is loaded, so that a redraw does not start a recording again. */
let loaded = '';
/** The browser could not play or show the file. */
let unshown = false;
let zoom = 1;
const ZOOMS = [1, 1.5, 2, 3, 4, 6, 8];

function load(item: Item | undefined): void {
  const id = item?.id ?? '';
  if (id === loaded) return;
  loaded = id;
  unshown = false;
  zoomTo(1);
  pane.scrollTo(0, 0);
  audio.removeAttribute('src');
  image.removeAttribute('src');
  if (!item) { audio.load(); return; }
  const src = `/v1/waiting/${item.id}/original`;
  if (item.kind === 'photo') {
    image.alt = `Photo of handwriting, ${item.name}`;
    image.src = src;
  } else audio.src = src;
}

/** How far the recording had got when its file stopped coming. */
let stoppedAt = 0;

/** The browser cannot show the file, or a check is due: then the cover says so, and the file is asked for again after it. */
function notShown(): void {
  unshown = true;
  stoppedAt = audio.currentTime;
  signIn.look().catch(report);
  render();
}

function loadAgain(): void {
  if (!unshown) return;
  loaded = '';
  render();
  if (stoppedAt && audio.src) audio.addEventListener('loadedmetadata', () => { audio.currentTime = stoppedAt; }, { once: true });
}

function drawMedia(item: Item | undefined): void {
  load(item);
  $('media').hidden = !item;
  if (!item) return;
  const photo = item.kind === 'photo';
  $('photo').hidden = !photo || unshown;
  audio.hidden = photo || unshown;
  $('cannot').hidden = !unshown;
  write($('cannot-about'), `This browser cannot ${photo ? 'show this photo' : 'play this recording'}.`);
  const file = $<HTMLAnchorElement>('file');
  file.href = `/v1/waiting/${item.id}/original`;
  write(file, photo ? 'Open the photo file' : 'Open the recording file');
}

/** Keeps the middle of what was in view in the middle. */
function zoomTo(next: number): void {
  const [x, y] = [(pane.scrollLeft + pane.clientWidth / 2) / (pane.scrollWidth || 1), (pane.scrollTop + pane.clientHeight / 2) / (pane.scrollHeight || 1)];
  zoom = next;
  pane.style.setProperty('--zoom', String(zoom));
  pane.scrollTo(x * pane.scrollWidth - pane.clientWidth / 2, y * pane.scrollHeight - pane.clientHeight / 2);
  $<HTMLButtonElement>('smaller').disabled = zoom === ZOOMS[0];
  $<HTMLButtonElement>('whole').disabled = zoom === ZOOMS[0];
  $<HTMLButtonElement>('bigger').disabled = zoom === ZOOMS.at(-1);
}

const zoomBy = (steps: number) => zoomTo(ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, ZOOMS.indexOf(zoom) + steps))]!);

// ---- the words

/** What the margin was last drawn from. */
let margined: string | null = null;

/** The same words behind the box: they give it its height, and light each word to check. */
function drawMargin(text: string): void {
  if (text === margined) return;
  margined = text;
  const parts: (string | Node)[] = [];
  let at = 0;
  for (const { from, to } of marksIn(text)) {
    const mark = document.createElement('mark');
    mark.textContent = text.slice(from, to);
    parts.push(text.slice(at, from), mark);
    at = to;
  }
  const margin = $('margin');
  margin.replaceChildren(...parts, `${text.slice(at)}\u200b`);
  margin.dir = getComputedStyle(box).direction;
}

/** Items that have had a word to check, so that the last one done is said. */
const marked = new Set<string>();

function drawCheck(id: string, text: string): void {
  const count = marksIn(text).length;
  if (count > 0) marked.add(id);
  $('check').hidden = !marked.has(id);
  write($('marked'), marked.has(id) ? marksCount(count) : '');
  $('next').hidden = count === 0;
}

/** Selects the next word to check after the caret, and brings it out from under the photo. */
function nextMark(): void {
  const marks = marksIn(box.value);
  const next = marks.findIndex((m) => m.from >= box.selectionEnd);
  const at = Math.max(0, next);
  if (!marks[at]) return;
  box.focus({ preventScroll: true });
  box.setSelectionRange(marks[at].from, marks[at].to);
  const lit = $('margin').querySelectorAll('mark')[at]!.getBoundingClientRect();
  const view = scroll.getBoundingClientRect();
  // the photo is over the words only where it is held above them: not beside them, and not on a very short screen
  const over = !matchMedia('(min-width: 62rem)').matches && getComputedStyle($('media')).position === 'sticky';
  const under = over ? Math.max(view.top, $('media').getBoundingClientRect().bottom) : view.top;
  if (lit.top < under || lit.bottom > view.bottom) scroll.scrollBy(0, lit.top - under - 24);
}

function titleAbout(title: string, suggested: string): string {
  if (title === '') return 'With no title, the note is named by its date.';
  return title === suggested ? 'Suggested from the first words. Change it if you like.' : '';
}

function drawForm(item: Item): void {
  const editable = item.text !== null && item.state !== 'kept';
  $('compose').hidden = !editable;
  if (!editable) return;
  const { title, text, changed } = desk.words(item.id);
  const busy = desk.busy(item.id) !== null;
  fill(titleBox, title);
  fill(box, text);
  titleBox.readOnly = busy;
  box.readOnly = busy;
  drawMargin(text);
  drawCheck(item.id, text);
  write($('title-about'), titleAbout(title, suggestTitle(text)));
  write($('text-about'), changed ? 'Your changes stay on this device until you press Keep.' : '');
  const blank = desk.said(item.id)?.blank === true;
  $('sheet').classList.toggle('wrong', blank);
  for (const [field, about] of [[titleBox, 'title-about'], [box, 'text-about']] as const) {
    if (blank) field.setAttribute('aria-invalid', 'true'); else field.removeAttribute('aria-invalid');
    field.setAttribute('aria-describedby', blank ? `${about} wrong` : about);
  }
}

// ---- one item

function noteText(item: Item | undefined): string {
  if (!item) return desk.listing().items ? 'This one is no longer here. Go back to the list.' : 'Opening\u2026';
  if (item.state === 'working') return 'Still being worked on. Its text shows here when it is ready.';
  if (item.state === 'failed') return ['No text could be made from this one.', item.reason, 'To try again, delete the .failed.txt note beside the file in your folder.'].filter(Boolean).join(' ');
  if (item.state === 'set-aside') return 'Set aside. Put it back to have it wait with the others.';
  return item.keptAs === null ? '' : `This one is a note now, in your inbox: "${noteName(item.keptAs)}".`;
}

function drawLeftover(left: { title: string; text: string } | null): void {
  $('left').hidden = left === null;
  write($('left-title'), left?.title ?? '');
  write($('left-text'), left?.text ?? '');
}

function drawRemarks(item: Item | undefined): void {
  const lines = remarksShown(item?.remarks ?? []);
  $('remarks').hidden = lines.length === 0;
  draw($('remarks').querySelector('ul')!, lines.map((line, i) => `${i} ${line}`), (line) => line, () => document.createElement('li'), (el, line) => { write(el, line.replace(/^\d+ /, '')); });
}

function headingOf(item: Item | undefined): string {
  if (!item) return 'Waiting';
  const what = item.kind === 'photo' ? 'Photo' : 'Recording';
  return `${what}, ${dayWords(item.date, new Date())}`;
}

function drawDock(item: Item | undefined): void {
  $('dock-one').hidden = !item || item.state === 'kept';
  if (!item) return;
  const busy = desk.busy(item.id);
  const keep = $<HTMLButtonElement>('keep');
  keep.hidden = item.text === null;
  keep.disabled = busy !== null;
  write(keep, busy === 'keep' ? 'Keeping\u2026' : 'Keep');
  const aside = $<HTMLButtonElement>('aside');
  aside.disabled = busy !== null;
  const resting = item.state === 'set-aside' ? 'Put back' : 'Set aside';
  write(aside, busy === 'aside' ? 'Setting aside\u2026' : busy === 'back' ? 'Putting back\u2026' : resting);
}

function drawItem(id: string): void {
  const item = desk.find(id);
  write($('heading'), headingOf(item));
  write($('facts'), item ? [item.name, item.lengthMs === null ? '' : lengthWords(item.lengthMs)].filter(Boolean).join(' \u00b7 ') : '');
  write($('note'), noteText(item));
  const open = $<HTMLAnchorElement>('open-note');
  open.hidden = !item?.keptAs;
  if (item?.keptAs) open.href = `/capture#${encodeURIComponent(item.keptAs)}`;
  drawMedia(item);
  if (item) drawForm(item); else $('compose').hidden = true;
  // with the item gone, what was typed for it is still on the device
  const stray = !item && desk.listing().items && desk.words(id).changed ? desk.words(id) : null;
  drawLeftover(stray ?? desk.leftover(id));
  drawRemarks(item);
  drawDock(item);
  document.body.classList.toggle('wide', item?.kind === 'photo');
}

// ---- what is said at the foot

function wrongText(id: string | null): string {
  const said = id === null ? null : desk.said(id);
  if (said && !said.ok) return said.text;
  return desk.loose() ? 'This device will not keep your changes: its storage is full or blocked. Keep this page open until you press Keep.' : '';
}

function saidText(id: string | null): string {
  if (id === null) return '';
  const said = desk.said(id);
  if (said) return said.ok ? said.text : '';
  const { items, problem } = desk.listing();
  return problem && items ? 'No connection to the server just now. What you type stays on this device.' : '';
}

// ---- the page

/** The item the address asks for, or null for the list. */
function openId(): string | null {
  return /^#([0-9a-f]{64})$/.exec(location.hash)?.[1] ?? null;
}

function render(): void {
  const id = openId();
  $('tray').hidden = id !== null;
  $('name').hidden = id !== null;
  $('one').hidden = id === null;
  $('back').hidden = id === null;
  if (id === null) {
    drawTray();
    load(undefined);
    $('dock-one').hidden = true;
    document.body.classList.remove('wide');
  } else drawItem(id);
  write($('wrong'), wrongText(id));
  write($('said'), saidText(id));
  document.title = id === null ? 'Waiting in Neohoard' : `${$('heading').textContent} in Neohoard`;
}

/** Which item was opened and how far down the list was, for coming back to. */
let left = { id: '', top: 0 };

function moved(): void {
  const id = openId();
  fingerDown = false;
  margined = null;
  if (id !== null) left = { id, top: scroll.scrollTop };
  render();
  if (id === null) {
    scroll.scrollTop = left.top;
    const from = [...$('tray').querySelectorAll('a')].find((a) => a.hash === `#${left.id}`);
    (from ?? $('name')).focus({ preventScroll: true });
    look();
    return;
  }
  scroll.scrollTop = 0;
  $('heading').focus({ preventScroll: true });
}

function goBack(): void {
  if (history.state === 'opened here') { history.back(); return; }
  history.replaceState(null, '', location.pathname);
  moved();
}

const look = () => { desk.refresh().catch(report); };

/** A press on Try again: off until the answer, so that it is seen to be asking. */
async function tryAgain(): Promise<void> {
  const button = $<HTMLButtonElement>('again');
  button.disabled = true;
  write(button, 'Trying\u2026');
  try {
    await desk.refresh();
  } finally {
    button.disabled = false;
    write(button, 'Try again');
  }
}

/** A press on Keep or Set aside: the desk says what came of it. */
function pressed(run: (id: string) => Promise<void>): void {
  const id = openId();
  if (id !== null) run(id).catch(report);
}

async function keep(id: string): Promise<void> {
  await desk.keep(id);
  if (desk.said(id)?.blank) box.focus();
  // the button has gone with the fields, so the focus moves to where it went
  else if (desk.find(id)?.state === 'kept' && openId() === id) $('open-note').focus();
}

/** iOS lays its keyboard over the page. Pinching to zoom shrinks the same view, and is not a keyboard. */
function liftDock(): void {
  const view = window.visualViewport;
  if (!view) return;
  const covered = view.scale > 1.01 ? 0 : Math.max(0, innerHeight - view.height - view.offsetTop);
  document.documentElement.style.setProperty('--kb', `${Math.round(covered)}px`);
}

/** A row was tapped, so Back has somewhere on this page to go back to. */
let opening = false;

function listenWords(): void {
  const typed = (change: { title?: string; text?: string }) => {
    const id = openId();
    if (id !== null) desk.type(id, change);
  };
  titleBox.addEventListener('input', () => { typed({ title: titleBox.value }); });
  box.addEventListener('input', () => { typed({ text: box.value }); });
  $('compose').addEventListener('submit', (e) => { e.preventDefault(); pressed(keep); });
  box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); pressed(keep); } });
  $('next').addEventListener('click', nextMark);
  $('aside').addEventListener('click', () => { pressed((id) => desk.setAside(id, desk.find(id)?.state !== 'set-aside')); });
}

function listenMedia(): void {
  for (const el of [audio, image]) el.addEventListener('error', () => { if (el.getAttribute('src')) notShown(); });
  $('smaller').addEventListener('click', () => { zoomBy(-1); });
  $('bigger').addEventListener('click', () => { zoomBy(1); });
  $('whole').addEventListener('click', () => { zoomTo(1); });
}

function listen(): void {
  listenWords();
  listenMedia();
  $('again').addEventListener('click', () => { tryAgain().catch(report); });
  $('back').addEventListener('click', goBack);
  $('tray').addEventListener('click', (e) => { if ((e.target as Element).closest('a')) opening = true; });
  scroll.addEventListener('pointerdown', touched);
  for (const name of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(name, lifted);
  window.addEventListener('hashchange', () => {
    if (opening) history.replaceState('opened here', '');
    opening = false;
    moved();
  });
  window.addEventListener('online', look);
  window.addEventListener('storage', render);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') look(); });
  window.visualViewport?.addEventListener('resize', liftDock);
  window.visualViewport?.addEventListener('scroll', liftDock);
  window.addEventListener('error', (e) => { report(e.error ?? e.message); });
  window.addEventListener('unhandledrejection', (e) => { report(e.reason); });
}

signIn.onOpen(loadAgain);
listen();
liftDock();
if (openId() === null) render(); else moved();
look();
