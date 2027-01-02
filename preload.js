const { contextBridge, ipcRenderer, webUtils } = require('electron');

let heard = null; // onMenu's listener

contextBridge.exposeInMainWorld('neo', {
  platform: process.platform,
  // macOS: the system dictionary panel for the selected word (#179)
  lookUpText: () => ipcRenderer.invoke('app:lookUp'),

  readLibrary: () => ipcRenderer.invoke('library:read'),
  // the hoard server the library syncs with: what sync is doing and what needs a look (src/store/sync/view.ts), and setting its address
  syncStatus: () => ipcRenderer.invoke('sync:status'),
  // calls fn with that state after each change; returns the unsubscribe
  onSyncChanged: (fn) => {
    const heard = (_e, state) => fn(state);
    ipcRenderer.on('sync:changed', heard);
    return () => ipcRenderer.removeListener('sync:changed', heard);
  },
  syncSeen: (ids) => ipcRenderer.invoke('sync:seen', ids),
  syncUnseen: (id) => ipcRenderer.invoke('sync:unseen', id),
  syncTryNow: () => ipcRenderer.invoke('sync:try-now'),
  syncKeptCopy: (id) => ipcRenderer.invoke('sync:kept-copy', id),
  syncStaying: (id) => ipcRenderer.invoke('sync:staying', id),
  syncUpload: (id) => ipcRenderer.invoke('sync:upload', id),
  syncConnect: (url, code) => ipcRenderer.invoke('sync:connect', url, code),
  // whether the server set lets this computer in: null with none set, else as syncConnect answers
  syncCheck: () => ipcRenderer.invoke('sync:check'),
  writeLibrary: (data) => ipcRenderer.invoke('library:write', data),

  createBook: (meta) => ipcRenderer.invoke('book:create', meta),
  duplicateBook: (bookId, title) => ipcRenderer.invoke('book:duplicate', bookId, title),
  makeBook: (draft) => ipcRenderer.invoke('book:make', draft),
  listBooks: () => ipcRenderer.invoke('library:listBooks'),
  readBookMeta: (bookId) => ipcRenderer.invoke('book:readMeta', bookId),
  writeBookMeta: (bookId, meta, known, taken) => ipcRenderer.invoke('book:writeMeta', bookId, meta, known, taken),
  deleteBook: (bookId, title) => ipcRenderer.invoke('book:delete', bookId, title),

  readChapter: (bookId, chId) => ipcRenderer.invoke('chapter:read', bookId, chId),
  chapterStamps: (bookId) => ipcRenderer.invoke('chapter:stamps', bookId),
  writeChapter: (bookId, chId, html, expected) => ipcRenderer.invoke('chapter:write', bookId, chId, html, expected),
  deleteChapter: (bookId, chId, seen) => ipcRenderer.invoke('chapter:delete', bookId, chId, seen),
  keepUnsaved: (bookId, chId, html) => ipcRenderer.sendSync('chapter:keepUnsaved', { bookId, chId, html }),
  keepUnsavedList: (bookId, name, data) => ipcRenderer.sendSync('list:keepUnsaved', { bookId, name, data }),
  dropUnsaved: (file) => ipcRenderer.invoke('unsaved:drop', file),

  readAux: (bookId, name) => ipcRenderer.invoke('aux:read', bookId, name),
  writeAux: (bookId, name, html, expected) => ipcRenderer.invoke('aux:write', bookId, name, html, expected),
  snapshotList: (bookId) => ipcRenderer.invoke('snapshot:list', bookId),
  snapshotRead: (bookId, name, file) => ipcRenderer.invoke('snapshot:read', bookId, name, file),
  snapshotWrite: (bookId, name, file, text) => ipcRenderer.invoke('snapshot:write', bookId, name, file, text),
  snapshotRemove: (bookId, name) => ipcRenderer.invoke('snapshot:remove', bookId, name),

  readJSON: (bookId, name, fallback) => ipcRenderer.invoke('json:read', bookId, name, fallback),
  writeJSON: (bookId, name, data) => ipcRenderer.invoke('json:write', bookId, name, data),

  exportSave: (payload) => ipcRenderer.invoke('export:save', payload),
  emailDraft: (payload) => ipcRenderer.invoke('email:draft', payload),
  logError: (msg) => ipcRenderer.invoke('log:error', msg),
  importPick: (opts) => ipcRenderer.invoke('import:pick', opts),
  libraryPath: () => ipcRenderer.invoke('library:path'),
  pickCover: () => ipcRenderer.invoke('cover:pick'),
  setCover: (bookId, srcPath) => ipcRenderer.invoke('cover:set', bookId, srcPath),
  removeCover: (bookId) => ipcRenderer.invoke('cover:remove', bookId),
  readCover: (bookId, fname) => ipcRenderer.invoke('cover:read', bookId, fname),
  paintCover: (bookId, text, options) => ipcRenderer.invoke('cover:paint', bookId, text, options),
  setSecret: (name, value) => ipcRenderer.invoke('secret:set', name, value),
  hasSecret: (name) => ipcRenderer.invoke('secret:has', name),
  importFiles: (paths) => ipcRenderer.invoke('import:files', paths),
  pathForFile: (file) => webUtils.getPathForFile(file),
  fullscreenEscape: () => ipcRenderer.invoke('fullscreen:escape'),
  fullscreenToggle: () => ipcRenderer.invoke('fullscreen:toggle'),
  checkForUpdate: () => ipcRenderer.invoke('update:check'),
  pocketLibrary: () => ipcRenderer.invoke('library:pocket'),
  usePocketLibrary: () => ipcRenderer.invoke('library:usePocket'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  spellCheckWords: (words) => ipcRenderer.invoke('spell:check', words),
  spellSuggest: (word) => ipcRenderer.invoke('spell:suggest', word),
  spellLearn: (word) => ipcRenderer.invoke('spell:learn', word),
  setSpellLanguage: (code) => ipcRenderer.invoke('spell:setLanguage', code),
  appVersion: () => ipcRenderer.invoke('app:version'),
  isPackaged: () => ipcRenderer.sendSync('app:packaged'),
  openRelease: () => ipcRenderer.invoke('update:openRelease'),

  poetryState: (on) => ipcRenderer.send('poetry:state', on),
  flushState: (on) => ipcRenderer.send('flush:state', on),
  scriptState: (st) => ipcRenderer.send('script:state', st),
  printPaperback: (job) => ipcRenderer.invoke('print:paperback', job),
  printManuscript: (job) => ipcRenderer.invoke('print:manuscript', job), // File → Export → Manuscript Format… as a PDF
  // sent (and waited for) as a script line is right-clicked, so the menu
  // that opens next can offer Page Break Here
  scriptContext: (st) => ipcRenderer.sendSync('script:context', st),
  typewriterState: (st) => ipcRenderer.send('typewriter:state', st),
  nbspMarksState: (on) => ipcRenderer.send('nbspmarks:state', on),
  pagesState: (st) => ipcRenderer.send('pages:state', st),
  pageWidthState: (v) => ipcRenderer.send('pagewidth:state', v),
  pressHold: () => ipcRenderer.sendSync('pressHold:get'),
  vimState: (on) => ipcRenderer.send('vim:state', on),
  uiZoomState: (z) => ipcRenderer.send('uizoom:state', z),
  // interface language, fetched once before the page's scripts run
  i18n: ipcRenderer.sendSync('i18n:get'),
  paper: ipcRenderer.sendSync('paper:get'), // 'Letter' or 'A4', from the computer's region
  plugins: ipcRenderer.sendSync('plugins:list'), // the plugin folders found at launch (plugins-main.js)
  // a plugin's call to a main half: plugins.js fills in the calling plugin's
  // id, but any script in the page can name any id (see plugins-main.js).
  // The answer is { result } or { error }, since main.js would log a
  // rejection again and might call it a refused save
  pluginInvoke: async (id, channel, payload) => {
    const answer = await ipcRenderer.invoke('plugin:invoke', id, channel, payload);
    if ('error' in answer) throw new Error(answer.error);
    return answer.result;
  },
  reloadForLanguage: () => ipcRenderer.invoke('i18n:reload'),

  writingStyleState: (st) => ipcRenderer.send('style:state', st),
  featuresState: (on) => ipcRenderer.send('features:state', on),
  uiLanguages: () => ipcRenderer.invoke('i18n:languages'),
  setUiLanguage: (code) => ipcRenderer.send('i18n:set', code),
  setPressHold: (on) => ipcRenderer.send('pressHold:set', on),
  viewState: (st) => ipcRenderer.send('view:state', st),
  // the menu's items as commands, for the command palette (menu-commands.js). Running one hands onMenu
  // what a click on it would have, and answers once that is done, or fails as it did
  menuCommands: () => ipcRenderer.sendSync('menu:commands'),
  menuKeys: (keys) => ipcRenderer.send('menu:keys', keys),
  runMenuCommand: async (id) => { for (const msg of await ipcRenderer.invoke('menu:run', id)) await heard(msg); },
  onMenu: (cb) => { heard = cb; ipcRenderer.on('menu', (_e, msg) => cb(msg)); }
});
