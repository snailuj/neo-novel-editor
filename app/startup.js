'use strict';

/* ================================================================== */
/*  SAFETY NET — errors get logged, never eaten silently               */
/* ================================================================== */

let errorToastShown = false;
function reportError(msg) {
  window.neo.logError(msg);
  if (!errorToastShown) {
    errorToastShown = true;
    toast(t('Something hiccuped — your words are safe, and the details were logged'));
  }
}
window.addEventListener('error', (e) => reportError(`${e.message} @ ${e.filename}:${e.lineno}`));
window.addEventListener('unhandledrejection', (e) => reportError('Unhandled: ' + (e.reason && e.reason.stack || e.reason)));

/* ================================================================== */
/*  Linux body fonts                                                   */
/*  Georgia, Palatino, Baskerville, Hoefler Text, and Iowan Old Style  */
/*  are not on Linux. The bundled faces below are what the Format menu */
/*  and the first-run picker offer instead. Old libraries still resolve */
/*  the macOS names, but those names stay out of the picker.           */
/* ================================================================== */

const LINUX_BODY_FONTS = {
  'Gelasio': '"Gelasio", Georgia, "Times New Roman", serif',
  'TeX Gyre Pagella': '"TeX Gyre Pagella", Palatino, "Palatino Linotype", serif',
  'Libre Baskerville': '"Libre Baskerville", Baskerville, Georgia, serif',
  'Alegreya': '"Alegreya", "Hoefler Text", Georgia, serif',
  'Source Serif Pro': '"Source Serif Pro", "Iowan Old Style", Georgia, serif',
  'Jost': '"Jost", "Avenir Next", "Helvetica Neue", Arial, sans-serif',
  'iA Writer Quattro': '"iA Writer Quattro", "Helvetica Neue", Arial, sans-serif'
};

function installLinuxBodyFonts() {
  if (IS_MAC || /win/i.test(navigator.platform)) return;
  const legacy = {
    Georgia: LINUX_BODY_FONTS.Gelasio,
    Palatino: LINUX_BODY_FONTS['TeX Gyre Pagella'],
    Baskerville: LINUX_BODY_FONTS['Libre Baskerville'],
    'Hoefler Text': LINUX_BODY_FONTS.Alegreya,
    'Iowan Old Style': LINUX_BODY_FONTS['Source Serif Pro'],
    Cambria: LINUX_BODY_FONTS['Source Serif Pro'],
    Constantia: LINUX_BODY_FONTS['Libre Baskerville']
  };
  for (const key of Object.keys(BODY_FONTS)) delete BODY_FONTS[key];
  Object.assign(BODY_FONTS, LINUX_BODY_FONTS);
  for (const [key, stack] of Object.entries(legacy)) {
    Object.defineProperty(BODY_FONTS, key, {
      value: stack, enumerable: false, writable: true, configurable: true
    });
  }
  DROPCAP_FONTS.literary = '"Libre Bodoni", "Didot", "Bodoni 72", Georgia, serif';
  DROPCAP_FONTS.fantasy = '"TeX Gyre Chorus", "Apple Chancery", "Snell Roundhand", cursive';
  DROPCAP_FONTS.scifi = '"Jost", Futura, "Avenir Next", "Helvetica Neue", sans-serif';
  // A shared choice list, when the renderer defines one, has to name these
  // bundled faces on Linux rather than fonts the machine does not have.
  if (typeof BODY_FONT_CHOICES !== 'undefined') {
    BODY_FONT_CHOICES.splice(0, BODY_FONT_CHOICES.length, ...Object.keys(LINUX_BODY_FONTS));
  }
}
installLinuxBodyFonts();

/* ================================================================== */
/*  ACCESSIBILITY: keyboard, screen readers, system settings           */
/* ================================================================== */
// NEO stays quiet by design; these make the quiet parts reachable. The
// system's own settings decide the rest: "Increase contrast" turns on the
// Brighter Interface, "Reduce motion" stills the fades and slides.

const SYSTEM_CONTRAST = window.matchMedia('(prefers-contrast: more)');
const SYSTEM_STILL = window.matchMedia('(prefers-reduced-motion: reduce)');
SYSTEM_CONTRAST.addEventListener('change', () => applyFonts());
function scrollBehavior() { return SYSTEM_STILL.matches ? 'auto' : 'smooth'; }

// Something clickable that isn't a <button>: Tab reaches it, Enter or Space
// presses it, and a screen reader hears its name.
function pressable(el, label) {
  el.tabIndex = 0;
  if (!el.getAttribute('role')) el.setAttribute('role', 'button');
  if (label) el.setAttribute('aria-label', label);
  el.addEventListener('keydown', (e) => {
    if (e.target !== el || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.click(); }
  });
}
for (const id of ['#author-chip', '#goal-counter', '#word-counter', '#pos-counter', '#zoom-level']) pressable($(id));

// The mouse leaves nothing focused in the quiet chrome, as before these were
// focusable: after a click on a book, a chapter row, a tab, a counter or a
// button there, the writer's next keys don't press it again, wake the bottom
// bar or slide a pane open. (Text fields keep focus; they always show it.)
// A button in the page column, or in the note on the Notes screen, hands the keyboard to
// the card it is on, or to that side itself, not to nowhere: from there Esc still goes back
// to the book or the list, and the page's keys go on working. So does one the keyboard had
// reached before the pointer pressed it.
const PAGE_BUTTON = ':is(#split-column, #notes-page) button';
document.addEventListener('mouseup', (e) => {
  const el = document.activeElement;
  if (!el || el === document.body || el.closest('.modal-backdrop')) return;
  if (el.matches(':focus-visible') && !(el.matches(PAGE_BUTTON) && el.contains(e.target))) return;
  if (el.closest('#bottombar, #nav-pane, #side-pane, #shelf-header, #shelves')) el.blur();
  else if (el.matches(PAGE_BUTTON)) el.parentElement.closest('[tabindex="-1"]').focus({ preventScroll: true });
}, true);

// the tabs: Enter or Space opens one, ← → move along the row
$$('.tab').forEach((tab, i, all) => {
  tab.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); tab.click(); }
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      all[(i + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length].focus();
    }
  });
});

// Dialogs: announced as dialogs, keyboard focus moves inside (so Esc and
// Enter reach them) and comes back to where it was when they close.
let focusBeforeDialog = null;
document.addEventListener('focusin', (e) => {
  if (e.target.closest('.modal-backdrop')) return;
  // only what the keyboard reached gets focus back when a dialog closes; after
  // a click, the next Space the writer types must not press that control again
  focusBeforeDialog = e.target.matches(':focus-visible') ? e.target : null;
}, true);
function dialogify(bd) {
  const box = bd.querySelector('.modal');
  if (!box || box.getAttribute('role')) return;
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  const h = box.querySelector('h2');
  if (h) {
    h.id = h.id || 'dlg-' + Math.random().toString(36).slice(2, 9);
    box.setAttribute('aria-labelledby', h.id);
  }
  bd._returnFocus = focusBeforeDialog;
  requestAnimationFrame(() => {
    if (bd.hidden || bd.contains(document.activeElement)) return;
    const first = box.querySelector('input:not([type=hidden]), select, textarea, .m-ok, button, [tabindex="0"]');
    if (first) first.focus({ preventScroll: true });
  });
}
new MutationObserver((muts) => {
  for (const m of muts) {
    m.addedNodes.forEach((n) => { if (n.nodeType === 1 && n.classList.contains('modal-backdrop')) dialogify(n); });
    m.removedNodes.forEach((n) => {
      const back = n._returnFocus;
      if (!back || !back.isConnected || back.isContentEditable) return; // the page restores its own caret
      if (document.activeElement && document.activeElement !== document.body) return;
      back.focus({ preventScroll: true });
    });
  }
}).observe(document.body, { childList: true });
$$('.modal-backdrop').forEach(dialogify);

// F6 walks the regions a mouse finds by hovering: the page, the chapters
// pane, the notes pane, the bottom bar. ⇧F6 walks back; Esc returns to
// the page from any of them. A pane opened this way closes when the
// keyboard leaves it, unless it is pinned.
let pagePlace = null; // where the caret was when the keyboard left the page
$('#paper-scroll').addEventListener('focusout', (e) => {
  if ($('#paper-scroll').contains(e.relatedTarget)) return;
  const sel = window.getSelection();
  if (sel.rangeCount && e.target.isContentEditable) pagePlace = { el: e.target, range: sel.getRangeAt(0).cloneRange() };
});
function focusPage() {
  // a card of the Outline put down since takes no caret
  if (pagePlace && pagePlace.el.isConnected && pagePlace.el.isContentEditable && !pagePlace.el.closest('[hidden]')) {
    pagePlace.el.focus({ preventScroll: true });
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(pagePlace.range);
    return;
  }
  if (currentTab === 'manuscript' && book && book.chapterOrder.length) {
    focusChapter(currentChapterId || book.chapterOrder[0]);
    return;
  }
  const aux = $('#aux-paper');
  const target = aux.querySelector('[contenteditable="true"]:not([hidden] *), button');
  if (target) target.focus();
}
function openPaneFromKeyboard(pane, first) {
  if (!pane.classList.contains('open')) { pane.classList.add('open'); pane.dataset.kbd = '1'; }
  if (first) first.focus();
}
for (const pane of [$('#nav-pane'), $('#side-pane')]) {
  pane.addEventListener('focusout', (e) => {
    if (pane.contains(e.relatedTarget) || pane.dataset.kbd !== '1') return;
    // a list rebuilt under the keyboard hands focus straight back: wait a beat
    setTimeout(() => {
      if (pane.contains(document.activeElement) || pane.dataset.kbd !== '1') return;
      pane.dataset.kbd = '0';
      if (!pinnedOpen(pane) && !chapterDragActive) pane.classList.remove('open');
    }, 0);
  });
}
// Pocket has no page column (split-column.js is not on its page)
const pageColumn = window.NeoSplit && window.NeoSplit.region ? window.NeoSplit : null;
const REGIONS = [
  { box: () => $('#paper-scroll'), enter: focusPage },
  // the page column, second, when a plugin has opened it (split-column.js). Esc is its own:
  // the plugin may have a menu open to close first, so the Esc below waits for the bubble.
  ...(pageColumn ? [{ box: () => pageColumn.region, enter: () => pageColumn.focus(), when: () => pageColumn.isOpen(), ownEsc: true }] : []),
  {
    box: () => $('#nav-pane'),
    enter: () => {
      if (!navTabs.isOwnSelected()) {
        // a plugin's tab is showing: the keyboard goes to its tab, from which Tab reaches its panel
        openPaneFromKeyboard($('#nav-pane'), $('#nav-tabs [aria-selected="true"]'));
        return;
      }
      const rows = $$('#nav-list .n-row');
      const cur = $('#nav-list .nav-item.current .n-row');
      openPaneFromKeyboard($('#nav-pane'), cur || rows[0] || $('#nav-add'));
    }
  },
  {
    box: () => $('#side-pane'),
    enter: () => openPaneFromKeyboard($('#side-pane'), $('#sticky-list textarea') || $('#side-pin'))
  },
  { box: () => $('#bottombar'), enter: () => ($('.tab.active') || $('#back-to-shelf')).focus() }
];
// F6, or ⌃Tab: on a Mac the F-keys drive brightness and sound unless fn is
// held, so F6 alone would do nothing there.
const regionKey = (e) => e.key === 'F6' || (e.key === 'Tab' && e.ctrlKey && !e.metaKey && !e.altKey);
// On the shelf: the books, then the header (author, Import, + Shelf).
const SHELF_REGIONS = [
  { box: () => $('#shelves'), enter: () => { const b = $('#shelves .book') || $('#shelves .new-book'); if (b) b.focus(); } },
  { box: () => $('#shelf-header'), enter: () => $('#author-chip').focus() }
];
document.addEventListener('keydown', (e) => {
  if (document.querySelector('.modal-backdrop:not([hidden])')) return;
  if ($('#editor-view').hidden) {
    if (!regionKey(e)) return;
    e.preventDefault();
    if (notesShowing()) { NeoNotes.step(e.shiftKey); return; }
    const at = SHELF_REGIONS.findIndex((r) => r.box().contains(document.activeElement));
    SHELF_REGIONS[at < 0 ? 0 : (at + 1) % SHELF_REGIONS.length].enter();
    return;
  }
  const regions = REGIONS.filter((r) => !r.when || r.when());
  const here = regions.findIndex((r) => r.box().contains(document.activeElement));
  if (regionKey(e)) {
    e.preventDefault();
    // from nowhere in particular (a book just opened), forward starts at the page
    if (here < 0) { regions[e.shiftKey ? regions.length - 1 : 0].enter(); return; }
    regions[(here + (e.shiftKey ? regions.length - 1 : 1)) % regions.length].enter();
    return;
  }
  // Esc from a pane or the bottom bar: back to the words, not to the shelf
  if (e.key === 'Escape' && !e.isComposing && here > 0 && !regions[here].ownEsc && $('#searchbar').hidden) {
    e.preventDefault();
    e.stopPropagation();
    focusPage();
  }
}, true);
// Esc in the page column: back to the book's caret, the column staying open. The column's own
// element listens, so the plugin's handlers inside it have the event first: a menu or form it has
// open takes the Esc and says so by cancelling the event. Either way the Esc stops here, for the
// document's Esc (above) would send the book back to the shelf.
if (pageColumn) {
  pageColumn.region.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing || !$('#searchbar').hidden || document.querySelector('.modal-backdrop:not([hidden])')) return;
    e.stopPropagation();
    if (e.defaultPrevented) return;
    e.preventDefault();
    focusPage();
  });
}
// Ctrl+Backslash (Cmd on a Mac) opens or closes the page column, wherever the keyboard is in the
// book. With no plugin in the column there is nothing to open: the key is left alone.
window.addEventListener('keydown', (e) => {
  if (e.key !== '\\' || e.altKey || e.shiftKey || e.isComposing || !(IS_MAC ? e.metaKey : e.ctrlKey)) return;
  if ($('#editor-view').hidden || document.querySelector('.modal-backdrop:not([hidden])')) return;
  if (!pageColumn || !pageColumn.toggle()) return;
  e.preventDefault();
  e.stopPropagation();
}, true);
// up and down the chapter list
$('#nav-list').addEventListener('keydown', (e) => {
  if (!e.target.classList.contains('n-row') || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
  e.preventDefault();
  const rows = $$('#nav-list .n-row');
  const i = rows.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : -1);
  if (rows[i]) rows[i].focus();
});

loadLibrary().then(() => {
  applyLook();
  typewriterEnabled = !!library.typewriter;
  applyTypewriter();
  // the voices load on the first ask, which on Linux can take a moment: ask
  // now, so they are there by the time Read Aloud is (#378)
  try { if (window.speechSynthesis) window.speechSynthesis.getVoices(); } catch { /* none to ask */ }
  askForServer().catch((err) => console.error('server setup', err));
});

// SERVER ADDRESS — the library lives on a hoard server and this computer keeps a full copy.
// Until an address is set, writing goes on and the edits wait on this computer; the question
// comes back at each launch. Connect checks that a hoard server answers before it is kept.
const SERVER_ERRORS = {
  bad_address: 'That is not a web address. Enter one that starts with http:// or https://, then choose Connect.',
  unreachable: 'No server answered at that address. Check that the server is running and that this computer can reach it, then choose Connect again.',
  not_hoard: 'Something answered at that address, but it is not a hoard server. Check the address and its port, then choose Connect again.',
  not_added: 'Type the code from the server first, then choose Connect.',
  bad_code: 'That code did not work. Check it, or run the command again for a new one, then choose Connect.'
};
async function askForServer() {
  if (IS_POCKET || !window.neo.syncStatus) return;
  const status = await window.neo.syncStatus();
  if (!status.server) { showServerSetup(); return; }
  const out = await window.neo.syncCheck();
  if (out && out.reason === 'not_added') showServerSetup(out.server);
}
// `locked`: the address of a server that asks for a code before it lets this computer in
function showServerSetup(locked) {
  const opener = document.activeElement;
  const bd = document.createElement('div');
  bd.className = 'modal-backdrop server-setup';
  bd.innerHTML = `
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="ss-title" aria-describedby="ss-about">
      <h2 id="ss-title"></h2>
      <p id="ss-about"></p>
      <form novalidate>
        <label for="ss-url"></label>
        <input id="ss-url" type="url" autocomplete="url" spellcheck="false" aria-describedby="ss-hint">
        <p class="ss-hint" id="ss-hint"></p>
        <div class="ss-code" hidden>
          <p id="ss-code-about"></p>
          <p><code>npm run devices -- add --app</code></p>
          <label for="ss-code"></label>
          <input id="ss-code" type="text" autocomplete="off" spellcheck="false" placeholder="XXXXX-XXXXX" aria-describedby="ss-code-about">
        </div>
        <p class="ss-error" id="ss-error" role="alert" hidden></p>
        <p class="ss-status" id="ss-status" role="status"></p>
        <div class="ss-buttons">
          <button type="button" class="ss-later"></button>
          <button type="submit" class="ss-connect btn-gold"></button>
        </div>
      </form>
    </div>`;
  // text goes in as text, never as markup
  bd.querySelector('#ss-title').textContent = t('Connect to your library server');
  bd.querySelector('#ss-about').textContent = t('NEO keeps your library on a hoard server and a full copy on this computer. You can write while it is not connected: your edits wait here and go up once it is.');
  bd.querySelector('label[for=ss-url]').textContent = t('Server address');
  bd.querySelector('#ss-code-about').textContent = t('This server lets in only computers it knows. On the computer it runs on, open a terminal in the Neohoard folder and run this command. It shows a code that works for 10 minutes.');
  bd.querySelector('label[for=ss-code]').textContent = t('Code');
  bd.querySelector('#ss-hint').textContent = t('For example http://argos:8417');
  bd.querySelector('.ss-later').textContent = t('Not now');
  bd.querySelector('.ss-connect').textContent = t('Connect');
  document.body.appendChild(bd);
  const input = bd.querySelector('#ss-url');
  const error = bd.querySelector('#ss-error');
  const status = bd.querySelector('#ss-status');
  const connect = bd.querySelector('.ss-connect');
  const code = bd.querySelector('#ss-code');
  const codePart = bd.querySelector('.ss-code');
  const askCode = () => { codePart.hidden = false; code.focus(); };
  let busy = false;
  const close = () => {
    bd.remove();
    if (opener && opener.focus) opener.focus();
  };
  const clearErrors = () => {
    error.hidden = true;
    for (const [field, about] of [[input, 'ss-hint'], [code, 'ss-code-about']]) {
      field.removeAttribute('aria-invalid');
      field.setAttribute('aria-describedby', about);
    }
  };
  const showError = (reason) => {
    // the first time a code is asked for, nothing has gone wrong
    if (reason === 'not_added' && codePart.hidden) { askCode(); return; }
    const field = reason === 'not_added' || reason === 'bad_code' ? code : input;
    error.textContent = t(SERVER_ERRORS[reason] || SERVER_ERRORS.unreachable);
    error.hidden = false;
    field.setAttribute('aria-invalid', 'true');
    field.setAttribute('aria-describedby', `ss-error ${field.getAttribute('aria-describedby')}`);
    field.focus();
  };
  bd.querySelector('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    busy = true;
    connect.disabled = true;
    clearErrors();
    status.textContent = t('Checking the server…');
    let out;
    try { out = await window.neo.syncConnect(input.value.trim(), code.value.trim()); } catch { out = { ok: false, reason: 'unreachable' }; }
    busy = false;
    connect.disabled = false;
    status.textContent = '';
    if (!out.ok) { showError(out.reason); return; }
    close();
    if (out.kept === false) toast(t('Connected to {server}. This computer has no safe place to keep its key, so NEO asks for a new code the next time it starts.', { server: out.server }), 12000);
    else toast(t('Connected to {server}. Your library is syncing.', { server: out.server }));
  });
  bd.querySelector('.ss-later').onclick = close;
  bd.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
    if (e.key !== 'Tab') return;
    // the keys stay in the dialog while it is open
    const stops = [input, ...(codePart.hidden ? [] : [code]), bd.querySelector('.ss-later'), connect].filter((el) => !el.disabled);
    const i = stops.indexOf(document.activeElement);
    const next = e.shiftKey ? (i <= 0 ? stops.length - 1 : i - 1) : (i === stops.length - 1 ? 0 : i + 1);
    e.preventDefault();
    stops[next].focus();
  });
  if (locked) { input.value = locked; askCode(); } else input.focus();
}

// The look the features and settings govern: at launch, and again whenever
// Options turns a feature on or off. A feature that's off takes NEO's
// defaults and leaves the writer's own choices in the library for its return.
function applyLook() {
  applyFonts(); // the interface size and brightness
  nbspMarksEnabled = !!library.nbspMarks;
  applyNbspMarks();
  applyPageWidth();
  pagedEnabled = featureOn('pages') && !!library.pagedView;
  twoPageEnabled = featureOn('pages') && !!library.twoPageView;
  applyPageZoom(); // the page zoom's range depends on the pages
  applyPaged();
  vimEnabled = featureOn('vim');
  applyVim();
  focusLevel = featureOn('focus') && FOCUS_LEVELS.includes(library.focus) ? library.focus : 'off';
  applyFocus();
}

// the page column keeps the reader's place as it opens, closes and resizes, and gives the keyboard
// back to the page when it goes (split-column.js)
if (window.NeoSplit && NeoSplit.attach) NeoSplit.attach({ focusBook: focusPage, keepPlace: keepReadingPlace });

// The shelf comes back as the library now is, and the menu bar follows which of the two shows
if (window.NeoNotes) {
  NeoNotes.on('open', () => {
    spReportState();
    mdJustSet = dashJustSet = capJustSet = null; // the next ⌘Z is the note's (app/typing-rules.js)
  });
  NeoNotes.on('close', () => { spReportState(); if (!book) refreshFromDisk(); });
}

// Plugins (plugins.js) come last, once all of NEO is defined. Getters,
// because book, chapterHTML and currentTab are reassigned. book is handed
// over as it stands, a book a shelf export borrowed included: plugins.js
// decides what a plugin reads (openedBook), only the book the plugins heard
// open. typewriterRest ends the page's following of the caret by keyboard
// (until the next key), for an edit that moved the selection and put it back.
if (window.NeoPlugins) NeoPlugins.attach({ navTabs, book: () => book, chapterHTML: (id) => chapterHTML[id], currentTab: () => currentTab, switchTab, captureCaret, restoreCaret, resumePosition, typewriterRest: () => { typewriterByKeyboard = false; }, openBook: openForPlugin, addBook: addBookForPlugin, setHub: setHubForPlugin, saveChapter: saveChapterNow });
