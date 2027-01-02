// The one door the desktop's specs launch NEO by. With NEO_TESTS=browser, which tests/browser/playwright.config.mjs
// sets, NEO is the page server/main.ts serves, in Chromium (browser-profile.mjs); else it is the desktop app. What a
// spec would ask of Electron's main process it asks a driver here, so that the same spec runs on either.
import { expect } from '@playwright/test';
import * as browser from './browser-profile.mjs';
import * as electron from './electron-profile.mjs';

const SAVED = [['library:write', 'library.json'], ['book:writeMeta', '$0/book.json'], ['chapter:write', '$0/chapters/$1.html'], ['aux:write', '$0/$1.html'], ['json:write', '$0/$1.json']];

const desktop = {
  launchProfile: electron.launchProfile,
  async resize(app, page, width, height) {
    await app.evaluate(({ BrowserWindow }, [w, h]) => { const win = BrowserWindow.getAllWindows()[0]; win.setMinimumSize(300, 300); win.setContentSize(w, h); }, [width, height])
      // on a busy machine Electron can lose the answer to a call it has carried out; the width is asked for next
      .catch((err) => { if (!/promise was garbage collected/.test(err.message)) throw err; });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
  },
  sendMenu: (app, msg) => app.evaluate(({ BrowserWindow }, msg) => { BrowserWindow.getAllWindows()[0].webContents.send('menu', msg); }, msg),
  editCommand: (app, name) => app.evaluate(({ BrowserWindow }, name) => { BrowserWindow.getAllWindows()[0].webContents[name](); }, name),
  writeClipboard: (app, data) => app.evaluate(({ clipboard }, data) => { clipboard.clear(); clipboard.write(data); }, data),
  readClipboard: (app) => app.evaluate(({ clipboard }) => ({ text: clipboard.readText(), html: clipboard.readHTML() })),
  clearClipboard: (app) => app.evaluate(({ clipboard }) => clipboard.clear()),
  // the plugin's calls to its main half, by channel
  answers: (app, how) => app.evaluate(({ ipcMain }, how) => {
    const handlers = ipcMain._invokeHandlers; // Electron keeps them in ipcMain's own map
    const real = (globalThis.__real ??= handlers.get('plugin:invoke'));
    handlers.set('plugin:invoke', (e, id, channel, payload) => {
      if (how.only && !(payload?.page ?? payload?.id)?.startsWith(how.only)) return real(e, id, channel, payload);
      // held on to, for Electron answers an invoke whose promise is garbage
      if (how[channel] === 'hang') return new Promise((resolve) => { (globalThis.__hanging ??= []).push(resolve); });
      if (how[channel] === 'fail') throw new Error('the disk could not be reached');
      if (how[channel] === 'refuse') return Promise.resolve({ result: { ok: false, reason: 'refused', findings: [{ message: 'A tag is left open.' }] } });
      if (how[channel] === 'fail late') return new Promise((_resolve, reject) => { (globalThis.__held ??= []).push(() => reject(new Error('the disk could not be reached'))); });
      if (how[channel] === 'made late') return Promise.resolve(real(e, id, channel, payload)).then((answer) => new Promise((resolve) => { (globalThis.__held ??= []).push(() => resolve(answer)); }));
      if (how[channel] === 'lost') return Promise.resolve(real(e, id, channel, payload)).then(() => { throw new Error('the disk could not be reached'); });
      if (typeof how[channel] === 'object') return Promise.resolve(real(e, id, channel, payload)).then(({ result }) => ({ result: { ...result, ...how[channel] } }));
      if (how[channel] === 'hold') return new Promise((resolve) => { (globalThis.__held ??= []).push(() => resolve(real(e, id, channel, payload))); });
      return real(e, id, channel, payload);
    });
  }, how),
  // the saves of the books' files, by the path the page in a browser would put each at
  fileAnswers: (app, how) => app.evaluate(({ ipcMain }, { saved, ways }) => {
    const handlers = ipcMain._invokeHandlers;
    const real = (globalThis.__neoSaves ??= new Map(saved.map(([channel]) => [channel, handlers.get(channel)])));
    for (const [channel, path] of saved) {
      handlers.set(channel, (e, ...args) => {
        const file = path.replace(/\$(\d)/g, (_, n) => args[n]);
        const way = ways.find(([source]) => new RegExp(source).test(file))?.[1];
        const make = () => real.get(channel)(e, ...args);
        const fail = () => new Error('the disk could not be reached');
        const held = (then) => new Promise((resolve, reject) => { (globalThis.__held ??= []).push(() => then(resolve, reject)); });
        if (way === 'hang') return new Promise((resolve) => { (globalThis.__hanging ??= []).push(resolve); });
        if (way === 'fail') throw fail();
        if (way === 'hold') return held((resolve) => resolve(make()));
        if (way === 'fail late') return held((_resolve, reject) => reject(fail()));
        if (way === 'made late') return Promise.resolve(make()).then((answer) => held((resolve) => resolve(answer)));
        if (way === 'lost') return Promise.resolve(make()).then(() => { throw fail(); });
        return make();
      });
    }
  }, { saved: SAVED, ways: Object.entries(how).map(([pattern, way]) => [browser.globSource(pattern), way]) }),
  /** The calls held so far, made. */
  release: (app) => app.evaluate(() => { for (const make of globalThis.__held.splice(0)) make(); }),
  /** How many calls wait to be made. */
  holding: (app) => app.evaluate(() => globalThis.__held?.length ?? 0),
  async closeWindow(app, page) {
    if (app.windows().length > 1) {
      const gone = page.waitForEvent('close');
      await (await app.browserWindow(page)).evaluate((win) => win.close());
      await gone;
      return;
    }
    const gone = app.waitForEvent('close');
    await app.evaluate(({ app, BrowserWindow }) => {
      // on a Mac NEO stays open with no window; the test ends it either way
      app.once('window-all-closed', () => app.quit());
      setImmediate(() => BrowserWindow.getAllWindows()[0].close());
    });
    await gone;
  },
  async quit(app) {
    const gone = app.waitForEvent('close');
    await app.evaluate(({ app }) => { setImmediate(() => app.quit()); });
    await gone;
  },
  secondWindow() { throw new Error('the desktop app has one window'); },
};

const side = process.env.NEO_TESTS === 'browser' ? browser : desktop;

export const seedBook = electron.seedBook;
export const { launchProfile, resize, sendMenu, editCommand, writeClipboard, readClipboard, clearClipboard, answers, fileAnswers, release, holding, closeWindow, quit, secondWindow } = side;
