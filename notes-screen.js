'use strict';

// The Notes screen: the vault's folders on the left, one note on the right, with no book open. It
// shares the shelf's place in the window, and the Books | Notes switch beside NEO's name goes
// between the two. A plugin fills both sides (plugins.js, notes()); with none to fill them there
// is no switch and NEO is as it was. This file holds the rules, which are plain functions that
// also run in Node (scripts/notes-screen.test.js), and the screen's behaviour in the window. Pocket
// does not load it; the page the server sends to a phone does (tools/web-www.mjs).
//
// A window too narrow for both sides shows one of them, the list or the note (web/web.css; the
// desktop's is never that narrow). Opening a note turns to it. All notes, Esc and what the plugin
// shows in the list turn back to the list, with the keyboard on the note's row. The side turned to is
// kept while the shelf or a book shows. In a wide window it changes nothing that is seen.
//
// ---- State machine (ui-state-design) ------------------------------------------------------
// Which place shows. Waiting is Notes before the plugins have said whether one fills it.
//   event                Books              Waiting              Notes                Book open
//   NEO starts, no books Waiting or Notes   stays                stays                -
//   a plugin fills it    the switch shows   Notes                no-op                the shelf gets its switch
//   none does, or it     no switch          Books; what waited   Books; what waited   no switch
//     fails, or 10 s                        for Books runs       for Books runs
//   choose Books         no-op              Books, kept          Books, kept; what    -
//                                                                was typed saves behind
//   choose Notes, or     Notes, kept, at    no-op                no-op                -
//     go to a note by    the note left there,
//     its name           or gone to
//   a book opens         Book open          Book open            Book open; the note  -
//                                                                keeps its place
//   Shelf                -                  -                    -                    Books
// "Kept" is written to this device, so NEO opens there next time. Repeats: the place shown is a
// no-op, and its button says so (aria-current). Each choice is undone by the other button, and the
// focus stays on the switch. The switch ends where the list does on Notes and is beside NEO's name on
// the shelf, so each choice moves it, and the rest of a double press goes nowhere.
// Nothing here waits for a save: the plugin hears "close" and saves as it would on leaving.

(() => {
  const LIST_MIN = 300; // px at Interface size 1, as every width here
  const LIST_USUAL = 344;
  const LIST_MAX = 480;
  const NOTE_MIN = 400;
  const STEP = 16;
  const STEP_LARGE = 64;

  // room is the window's width at Interface size 1. A window too narrow for both minimums, as one
  // at a large Interface size can be, is shared out between them.
  function limits(room) {
    const min = Math.min(LIST_MIN, room * LIST_MIN / (LIST_MIN + NOTE_MIN));
    return { min, max: Math.max(min, Math.min(LIST_MAX, room - NOTE_MIN)) };
  }

  // Not a number: the narrowest, which is always allowed.
  const clamp = (width, lim) => Math.min(lim.max, Math.max(lim.min, Number.isNaN(width) ? lim.min : width));

  // What a key does to the list's width, or null for a key the edge has no use for (Enter is the
  // screen's own: it forgets the kept width).
  function keyWidth({ key, shiftKey, width, limits: lim }) {
    const step = shiftKey ? STEP_LARGE : STEP;
    switch (key) {
      case 'ArrowLeft': return clamp(width - step, lim);
      case 'ArrowRight': return clamp(width + step, lim);
      case 'Home': return lim.min;
      case 'End': return lim.max;
      default: return null;
    }
  }

  // kept: the place last chosen on this device. books: how many the shelves hold, null until they
  // are read. filled: whether a plugin fills the screen, null until the plugins have loaded.
  function startPlace({ kept, books, filled }) {
    if (filled === false) return 'books';
    return books === 0 || kept === 'notes' ? 'notes' : 'books';
  }

  // The menu messages that act on NEO as a whole. Every other one acts on the open book, and there
  // is none while the notes show, so the window drops it (app/print.js) and the menu greys it (main.js).
  const WHOLE_APP = new Set(['fullScreen', 'plugin-command', 'help', 'about', 'whatsNew', 'checkUpdate', 'update', 'options',
    'markdownEmphasis', 'exportCustomChapterTitles', 'emailSettings', 'spellLanguage', 'pressHold', 'import', 'writingStyle',
    'uiLanguage', 'uiZoomStep', 'uiBright', 'pageTheme', 'bodyFont', 'bodyFontPick']);
  const forWholeApp = (type) => WHOLE_APP.has(type);

  const rules = { limits, clamp, keyWidth, startPlace, forWholeApp };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = rules;
    return;
  }

  // ---- the screen in the window ----
  const view = document.getElementById('notes-view');
  const shelf = document.getElementById('bookshelf-view');
  const places = document.getElementById('places');
  const list = document.getElementById('notes-list');
  const section = document.getElementById('notes-section'); // a plugin's, over the list
  const page = document.getElementById('notes-page');
  const edge = document.getElementById('notes-edge');
  const PLACE = 'neo.place'; // both kept per device, never in the library
  const WIDTH = 'neo.notesWidth';
  const GIVE_UP = 10_000; // a plugin that has not said by then that it fills the screen does not

  const stored = (key) => {
    try { return localStorage.getItem(key); } catch { return null; } // storage can be off: not remembered
  };
  const keep = (key, value) => {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch { /* as above */ }
  };

  const listeners = { open: new Set(), close: new Set(), list: new Set(), page: new Set() };
  let filled = null;
  let books = null;
  let settled = false; // the writer has chosen a place, or a book has opened: where NEO starts is over
  const waiting = []; // what runs once the shelf shows, as the first run's questions do

  const isOpen = () => filled === true && !view.hidden;
  let told = false; // the listeners were last told that it opened

  function show(place) {
    view.hidden = place !== 'notes';
    shelf.hidden = place === 'notes';
    // one switch, moved, so it is never two controls
    document.querySelector(place === 'notes' ? '#notes-top h1' : '#shelf-header h1').after(places);
    dress();
    if (place === 'books') for (const run of waiting.splice(0)) run();
  }
  function dress() {
    places.hidden = filled === false || (filled === null && view.hidden);
    for (const button of places.querySelectorAll('button')) {
      if ((button.dataset.place === 'notes') === !view.hidden) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    if (!view.hidden) layout();
    if (told === isOpen()) return;
    told = isOpen();
    tell(told ? 'open' : 'close');
  }
  function tell(name) {
    for (const fn of [...listeners[name]]) {
      try { fn(); } catch (err) { console.error(`NeoNotes ${name} listener failed`, err); }
    }
  }

  // Where NEO starts, looked at again as it learns more, until the writer has gone somewhere
  function start() {
    if (settled) return;
    const place = startPlace({ kept: stored(PLACE), books, filled });
    if ((place === 'notes') === view.hidden) show(place);
  }
  function setFilled(on) {
    filled = on;
    if (!on) settled = false; // whatever was chosen, there is only the shelf
    start();
    // the writer is on the shelf now: a plugin that fills the screen late adds the switch and moves nobody
    if (!on) settled = true;
    dress();
  }

  function choose(place) {
    settled = true;
    keep(PLACE, place);
    show(place);
  }
  let chosen = false; // by the press before this one
  places.addEventListener('click', (e) => {
    const button = e.target.closest('button');
    if (!button || button.getAttribute('aria-current')) return;
    choose(button.dataset.place);
    button.focus({ preventScroll: true });
    chosen = true;
  });
  // the other button, or one of the shelf's, can be under the pointer by the second press of a double one
  for (const part of ['mousedown', 'click']) {
    window.addEventListener(part, (e) => {
      if (e.detail < 2) chosen = false;
      else if (chosen) { e.preventDefault(); e.stopImmediatePropagation(); } // and the keyboard stays where it is
    }, true);
  }

  // ---- the edge between the two sides ----
  const zoom = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-zoom')) || 1;
  const room = () => window.innerWidth / zoom();
  let wanted = parseFloat(stored(WIDTH)) || null; // null: the usual width
  let width = LIST_USUAL;

  function layout() {
    const lim = limits(room());
    width = clamp(wanted ?? LIST_USUAL, lim);
    view.style.setProperty('--notes-list', `${width}px`);
    edge.setAttribute('aria-valuemin', String(Math.round(lim.min)));
    edge.setAttribute('aria-valuemax', String(Math.round(lim.max)));
    edge.setAttribute('aria-valuenow', String(Math.round(width)));
  }
  function resize(next) {
    wanted = next === null ? null : clamp(next, limits(room()));
    layout();
  }
  const keepWidth = () => keep(WIDTH, wanted === null ? null : String(Math.round(wanted)));

  // right to left the list is on the right, and its edge goes the other way
  const way = () => (getComputedStyle(view).direction === 'rtl' ? -1 : 1);
  const OTHER_ARROW = { ArrowLeft: 'ArrowRight', ArrowRight: 'ArrowLeft' };
  let grab = null; // where on the edge the pointer took hold, so it does not jump to its middle
  edge.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    edge.setPointerCapture(e.pointerId);
    grab = { pointer: e.pointerId, at: e.clientX - way() * width * zoom() };
  });
  edge.addEventListener('pointermove', (e) => {
    if (grab && e.pointerId === grab.pointer) resize(way() * (e.clientX - grab.at) / zoom());
  });
  for (const over of ['pointerup', 'pointercancel']) {
    edge.addEventListener(over, (e) => {
      if (!grab || e.pointerId !== grab.pointer) return;
      grab = null;
      keepWidth();
    });
  }
  const usual = () => { resize(null); keepWidth(); };
  edge.addEventListener('dblclick', usual);
  edge.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
    const key = (way() < 0 && OTHER_ARROW[e.key]) || e.key;
    const next = e.key === 'Enter' ? null : keyWidth({ key, shiftKey: e.shiftKey, width, limits: limits(room()) });
    if (next === null && e.key !== 'Enter') return;
    e.preventDefault();
    if (next === null) usual();
    else { resize(next); keepWidth(); }
  });
  const relayout = () => { if (!view.hidden) layout(); };
  window.addEventListener('resize', relayout);
  new MutationObserver(relayout).observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });

  // ---- the keyboard ----
  const last = new Map(); // where the focus was in each side when it left
  for (const side of [list, section, page]) {
    side.addEventListener('focusout', (e) => { if (!side.contains(e.relatedTarget)) last.set(side, e.target); });
  }
  // the list's side: the list, or the section over it
  const left = () => (section.hidden ? list : section);
  const enter = (side, spot) => {
    const to = spot && spot.isConnected && side.contains(spot) ? spot : side;
    to.focus({ preventScroll: to === side });
  };
  // ---- one side at a time ----
  const oneSide = window.matchMedia('(max-width: 699.98px)');
  const turned = () => (view.dataset.side === 'note' ? page : left());
  // The side turned to takes the keyboard from the one that goes out of sight, and from the button between them
  function turn(side, spot) {
    const had = view.contains(document.activeElement) && !side.contains(document.activeElement);
    view.dataset.side = side === page ? 'note' : 'list';
    if (oneSide.matches && had) enter(side, spot);
  }

  // the note's own row, else the row the list's Tab stop is on, or where the section was left
  const row = () => left().querySelector('[aria-current="page"]') || (section.hidden ? list.querySelector('[tabindex="0"]') : last.get(section));
  const back = () => {
    turn(left(), row());
    enter(left(), row());
  };
  // Esc in the note goes to its row and closes nothing. The plugin's handlers inside have it first:
  // one that takes it cancels it.
  page.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing) return;
    e.stopPropagation();
    if (e.defaultPrevented) return;
    e.preventDefault();
    back();
  });

  window.NeoNotes = Object.freeze({
    ...rules,
    // the two sides a plugin fills
    list, page,
    isOpen,
    // Whether the screen shows, a plugin having filled it yet or not
    showing: () => !view.hidden,
    // The shelves are read, and hold this many books
    start(count) { books = count; start(); },
    setFilled,
    // Every plugin has loaded: one that was going to fill the screen has said so
    pluginsLoaded() { if (filled === null) setFilled(false); },
    // A book is opening, from wherever it was opened
    leave() {
      settled = true;
      if (view.hidden) return;
      keep(PLACE, 'books');
      show('books');
    },
    // A note is gone to from the shelf, by its name: as choosing Notes, but for the keyboard
    arrive() { if (filled && !shelf.hidden) choose('notes'); },
    // Runs now if the shelf shows, else once it does
    onShelf(run) { if (view.hidden) run(); else waiting.push(run); },
    // F6: between the list's side and the note, the list's first from anywhere else
    step(backwards) {
      const here = [left(), page].find((side) => side.contains(document.activeElement));
      const to = here === left() || (!here && backwards) ? page : left();
      turn(to);
      enter(to, last.get(to) || (to === list ? row() : null));
    },
    // In a window with room for one side: the note, which one is opening in ('page'), or the list,
    // which has something to show ('list')
    showPage() { tell('page'); turn(page); },
    showList() { tell('list'); turn(list, row()); },
    // The way back from the note, to the list's side as it was left
    back,
    // Whether the note has the window to itself, so that Back has somewhere to go
    onlyPage: () => isOpen() && oneSide.matches && turned() === page,
    on(name, fn) {
      listeners[name].add(fn);
      return () => listeners[name].delete(fn);
    },
  });
  setTimeout(() => window.NeoNotes.pluginsLoaded(), GIVE_UP);
  start();
})();
