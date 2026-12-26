// The wiki's main half: Import to Wiki asks for Markdown files, Import List for an import
// list naming them (import-list.ts), and both say what would come in and import on the
// writer's word; the window asks for the pages to follow links and for one page to show
// in the page column. The questions are OS message boxes, never while the writer types: the
// writer chose the command.
//
// Pages come in as page files (page-import.ts): Import to Wiki fills wiki/, and a list
// sends each page where its line says, to sources/ (the default) or wiki/.
import { BrowserWindow, dialog } from 'electron';
import { readFileSync } from 'node:fs';
import { validateHoardWikiImportV1 } from '../../generated/validators.cjs';
import { checked } from '../checked.ts';
import type { GitLayer } from '../../../server/history/layer.ts';
import { ListError, readImportList, type ImportList } from './import-list.ts';
import { ImportStopped, planImport, runPlan, Targets, type DestPick } from './import-run.ts';
import { PageImport, type PageImportOptions, type PageMarks } from './page-import.ts';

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

// The picks the writer chose, a list's rows left out (with why), or null for a cancel.
async function choose(from: 'pages' | 'list', host: NeoMainHost): Promise<{ picks: DestPick[]; left: ImportList['left'] } | { failed: string } | null> {
  if (from === 'pages') {
    const pick = await openDialog({
      title: 'Import to Wiki', buttonLabel: 'Import',
      properties: ['openFile', 'multiSelections'], filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    return pick.canceled || pick.filePaths.length === 0 ? null : { picks: pick.filePaths.map((path) => ({ path, to: 'wiki' as const })), left: [] };
  }
  const pick = await openDialog({
    title: 'Import List', buttonLabel: 'Import',
    properties: ['openFile'], filters: [{ name: 'Import list', extensions: ['txt', 'csv'] }],
  });
  const file = pick.filePaths[0];
  if (pick.canceled || !file) return null;
  try {
    const list = readImportList(file, readFileSync(file, 'utf8'));
    host.log('info', 'wiki.import-list', { file, entries: list.entries.length, left: list.left.length });
    return { picks: list.entries.map(({ path, name, folder, section, sha, to, lookIn }) => ({ path, name, folder, section, sha, to, lookIn })), left: list.left };
  } catch (err) {
    const why = err instanceof ListError ? `${file}, ${err.message}.` : `${file} does not read: ${String(err)}`;
    host.log('warn', 'wiki.import-list does not read', why);
    await messageBox({
      type: 'warning', message: 'The import list does not read, so nothing was imported.',
      detail: `${why}\n\nA list names one Markdown page a line, or is a keep/move .csv with path and verdict columns.`,
    });
    return { failed: why };
  }
}

async function runImport(host: NeoMainHost, targets: Targets, from: 'pages' | 'list') {
  const chosen = await choose(from, host);
  if (chosen === null) return { outcome: 'cancelled' };
  if ('failed' in chosen) return { outcome: 'failed', message: chosen.failed };
  const plan = planImport(chosen.picks, chosen.left, targets);
  if (plan.count === 0) {
    await messageBox({ type: 'info', message: plan.message, detail: plan.detail });
    return { outcome: 'nothing' };
  }
  const asked = await messageBox({
    type: 'question', message: plan.message, detail: plan.detail,
    buttons: [`Import ${plan.count} Page${plan.count === 1 ? '' : 's'}`, 'Cancel'], defaultId: 0, cancelId: 1, noLink: true,
  });
  if (asked.response !== 0) return { outcome: 'cancelled' };
  let said;
  try {
    said = await runPlan(plan, host.log.bind(host));
  } catch (err) {
    if (!(err instanceof ImportStopped)) throw err;
    await messageBox({ type: 'warning', message: 'The import stopped.', detail: `${err.why}${err.landed}\n\nWhat was written stays, and importing the same files again finishes it.` });
    return { outcome: 'failed', message: err.why };
  }
  await messageBox({
    type: 'info', message: said.message, detail: said.detail,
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
  const targets = new Targets((tree) => new PageImport({
    library: () => host.paths.library(),
    tree,
    ...(pageMarks ? { marks: pageMarks } : {}),
    ...(pageImported ? { imported: pageImported } : {}),
    head: () => layer.head(),
    wrote: (name) => layer.wrote(name),
    commit: (part) => layer.commitNow(part === 'author' ? 'import-author' : 'import'),
    log: host.log.bind(host),
  }), pagesWrote);
  host.handle('wiki.import', (payload) => {
    const { from = 'pages' } = checked('wiki.import', validateHoardWikiImportV1, payload);
    return runImport(host, targets, from);
  });
}
