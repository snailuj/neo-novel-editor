'use strict';
// The menu as a list of commands, for the command palette (src/palette). main.js hands over the very
// template it builds the menu from, so an item added there is in the palette too, and what the menu
// greys is grey. Each command has:
//   id      its English place in the menu ("File/Export/PDF (.pdf)"), or the role of one of Electron's
//           own items ("undo"): the same in every language. An item given other words later says
//           `id: '<the old one>'` in the template, so a key or a history kept by the id still finds it
//   words   as the menu shows them, a submenu's name before its item's, and the Window menu's before
//           those of its own that don't say what they act on: "Window: Close"
//   place   'book' (one has to be open), 'books' (a book or the shelf), 'text' (the caret is in some), ''
//   key     the accelerator NEO gives it, or null; the writer may have given it another (withKeys)
//   run     what a click does (main process only)

// Electron's own items, which a click handler can't run: a Mac hands them to the system
const page = (method) => ({ win }) => win.webContents[method]();
const system = (action) => ({ Menu }) => Menu.sendActionToFirstResponder(action);
const ROLES = {
  undo: page('undo'), redo: page('redo'), cut: page('cut'), copy: page('copy'), paste: page('paste'),
  pasteAndMatchStyle: page('pasteAndMatchStyle'), selectAll: page('selectAll'),
  minimize: ({ win }) => win.minimize(),
  zoom: ({ win }) => (win.isMaximized() ? win.unmaximize() : win.maximize()),
  close: ({ win }) => win.close(),
  quit: ({ app }) => app.quit(),
  hide: ({ app }) => app.hide(), unhide: ({ app }) => app.show(),
  hideOthers: system('hideOtherApplications:'), front: system('arrangeInFront:')
};
const TEXT_ROLES = new Set(['undo', 'redo', 'cut', 'copy', 'paste', 'pasteAndMatchStyle', 'selectAll']);

// By their English names, as main.js's BOOK_ITEMS are: what does nothing until a book is open
const NEEDS_BOOK = new Set(['Export', 'Email Draft to Myself', 'Take Snapshot', 'Import Chapters…', 'Find & Replace',
  'Align Paragraph', 'Align Book Prose', 'Flush Paragraph', 'Poetry Paragraph',
  'Scene Heading', 'Action', 'Character', 'Parenthetical', 'Dialogue', 'Transition', 'Shot',
  'Underline Scene Headings', '(CONT\'D) for a Returning Speaker']);

const UNCLEAR = new Set(['close', 'zoom']);

const words = (item) => String(item.label || item.role || '').replace(/&&/g, '&');

function placeOf(role, path, bookItems) {
  if (TEXT_ROLES.has(role)) return 'text';
  if (NEEDS_BOOK.has(path[1])) return 'book';
  return bookItems.includes(path[1]) ? 'books' : '';
}

/** The template with an id and a place on every item, read from the same template in English. */
function named(items, english, bookItems, above = []) {
  return items.map((item, i) => {
    if (item.type === 'separator') return item;
    // the Mac keeps Options… in the app's own menu, and everything else in File
    const path = [...above, item.role === 'appMenu' ? 'File' : words(english[i])];
    if (item.submenu) return { ...item, submenu: named(item.submenu, english[i].submenu, bookItems, path) };
    return { id: item.role || path.join('/'), place: placeOf(item.role, path, bookItems), ...item };
  });
}

/** The template with the writer's keys, by id: an accelerator, or null where it was taken off. The window
    answers those itself (src/palette/own-keys.ts), so here they are only shown, and an old key goes. */
const withKeys = (items, keys) => items.map((item) => {
  if (item.submenu) return { ...item, submenu: withKeys(item.submenu, keys) };
  return Object.hasOwn(keys, item.id) ? { ...item, first: item.accelerator, accelerator: keys[item.id] || '', registerAccelerator: false } : item;
});
const keyOf = (item, built) => ('first' in item ? item.first : item.accelerator)
  || (built && built.getDefaultRoleAccelerator && built.getDefaultRoleAccelerator()) || null;

/** What the built menu offers, in its order. A role with no way to run it here is left out: a Mac's
    Services, and its own About, for Help has NEO's. */
function commandsOf(items, menu, { app, Menu }) {
  const list = (items, above, enabled, inWindow = false) => items
    .filter((item) => item.visible !== false && item.type !== 'separator' && (!item.role || item.submenu || ROLES[item.role]))
    .flatMap((item) => {
      const on = enabled && item.enabled !== false;
      if (item.submenu) return list(item.submenu, [...above, words(item)], on, item.role === 'windowMenu');
      return [{
        id: item.id, words: [...above.slice(inWindow && UNCLEAR.has(item.role) ? 0 : 1), words(item)].join(': '), place: item.place, enabled: on,
        key: keyOf(item, menu && menu.getMenuItemById && menu.getMenuItemById(item.id)), ...(item.role && { role: item.role }),
        run: (win) => (item.role ? ROLES[item.role]({ win, app, Menu }) : item.click({}, win, {}))
      }];
    });
  return list(items, [], true);
}

module.exports = { named, withKeys, commandsOf };
