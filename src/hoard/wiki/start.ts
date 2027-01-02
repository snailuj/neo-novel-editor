// The wiki's main half: Import to Wiki asks for Markdown files, says what would come in and
// imports them into wiki/ as page files (page-import.ts) on the writer's word. The questions
// are OS message boxes, never while the writer types: the writer chose the command.
import { BrowserWindow, dialog } from 'electron';
import type { GitLayer } from '../../../server/history/layer.ts';
import { PageImport, type PageImportOptions, type PageMarks } from './page-import.ts';
import { describeApplied, describeSort } from './summary.ts';

function parentWindow() {
  return BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
}

function messageBox(options: Electron.MessageBoxOptions) {
  const parent = parentWindow();
  return parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options);
}

function openDialog(options: Electron.OpenDialogOptions) {
  const parent = parentWindow();
  return parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options);
}

async function runImport(host: NeoMainHost, into: PageImport, wrote: () => Promise<unknown>) {
  const pick = await openDialog({
    title: 'Import to Wiki', buttonLabel: 'Import',
    properties: ['openFile', 'multiSelections'], filters: [{ name: 'Markdown', extensions: ['md'] }],
  });
  if (pick.canceled || pick.filePaths.length === 0) return { outcome: 'cancelled' };
  const sorted = into.sort(pick.filePaths);
  const { count, message, detail } = describeSort(sorted);
  if (count === 0) {
    await messageBox({ type: 'info', message, detail });
    return { outcome: 'nothing' };
  }
  const asked = await messageBox({
    type: 'question', message, detail,
    buttons: [`Import ${count} Page${count === 1 ? '' : 's'}`, 'Cancel'], defaultId: 0, cancelId: 1, noLink: true,
  });
  if (asked.response !== 0) return { outcome: 'cancelled' };
  let applied;
  try {
    applied = await into.apply(sorted);
    await wrote();
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    host.log('error', 'wiki.import failed', why);
    await messageBox({ type: 'warning', message: 'The import stopped.', detail: `${why}\n\nWhat was written stays, and importing the same files again finishes it.` });
    return { outcome: 'failed', message: why };
  }
  await messageBox({
    type: 'info', ...describeApplied(applied),
    buttons: ['Close'], defaultId: 0, cancelId: 0, noLink: true,
  });
  return { outcome: 'imported' };
}

/**
 * `pageMarks` holds the marks of imported pages; `pagesWrote` is told when an import has
 * written page files, so the page store reads its trees again (pages/store.ts);
 * `pageImported` is told of each page file an import wrote (page-import.ts).
 */
export function startWiki(host: NeoMainHost, layer: GitLayer, o: { pageMarks?: PageMarks; pagesWrote?: () => Promise<unknown>; pageImported?: PageImportOptions['imported'] } = {}): void {
  const { pageMarks, pagesWrote = () => Promise.resolve(), pageImported } = o;
  const into = new PageImport({
    library: () => host.paths.library(),
    tree: 'wiki',
    ...(pageMarks ? { marks: pageMarks } : {}),
    ...(pageImported ? { imported: pageImported } : {}),
    head: () => layer.head(),
    wrote: (name) => layer.wrote(name),
    commit: (part) => layer.commitNow(part === 'author' ? 'import-author' : 'import'),
    log: host.log.bind(host),
  });
  host.handle('wiki.import', () => runImport(host, into, pagesWrote));
}
