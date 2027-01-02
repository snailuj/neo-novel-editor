// Made-up manuscripts, and the desktop app's own reading of them: main.js run in a sandbox, as
// scripts/import.test.js runs it, so a spec can hold the browser's result against the desktop's.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import JSZip from 'jszip';

const root = path.resolve(import.meta.dirname, '../..');

export const para = (words, style = '') => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t>${words}</w:t></w:r></w:p>`;

export async function docx(body) {
  const zip = new JSZip();
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="w"><w:body>${body}</w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

/** In a process of its own: a test runner's own loading of modules is not the app's. */
export function desktopImport(paths) {
  return JSON.parse(execFileSync(process.execPath, [import.meta.filename, ...paths], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
}

async function readAsTheDesktop(paths) {
  const localRequire = createRequire(path.join(root, 'main.js'));
  const handlers = new Map();
  const electron = {
    app: { commandLine: { appendSwitch() {} }, getPath: () => os.tmpdir(), getLocale: () => 'en', requestSingleInstanceLock: () => true, whenReady: () => ({ then() {} }), on() {} },
    ipcMain: { on() {}, handle: (name, fn) => handlers.set(name, fn) },
    BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
    Menu: { buildFromTemplate: (items) => items, setApplicationMenu() {} },
    dialog: { showMessageBox: () => Promise.resolve({}) },
    utilityProcess: { fork: () => ({ on() {}, postMessage() {} }) },
    screen: {},
  };
  vm.runInContext(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), vm.createContext({
    require: (name) => (name === 'electron' ? electron : localRequire(name)),
    __dirname: root, process: { platform: process.platform, on() {} }, console,
  }), { filename: path.join(root, 'main.js') });
  return handlers.get('import:files')(null, paths);
}

if (process.argv[1] === import.meta.filename) console.log(JSON.stringify(await readAsTheDesktop(process.argv.slice(2))));
