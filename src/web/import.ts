// Files brought into the browser's page: chosen in the browser's picker or dropped on it, and read by
// the same code as the desktop reads them with. The app asks for a file by its path, and a page is
// told none, so each file gets a made-up one that ends in its name.
import { MANUSCRIPT_FILE, readManuscript, type Imported, type Unzipper } from '../store/manuscript-import.ts';

const held = new Map<string, { file: File; folder: boolean }>();
/** The names of the folders in the drop being handled: a folder arrives looking like a file. */
const folders = new Set<string>();
let handles = 0;

export function pathForFile(file: File, folder = folders.has(file.name)): string {
  const handle = `picked:${++handles}/${file.name}`;
  held.set(handle, { file, folder });
  return handle;
}

/** The file behind a handle, which is then done with. */
export function take(handle: string): { file: File; folder: boolean } | null {
  const got = held.get(handle) ?? null;
  held.delete(handle);
  return got;
}

/** The browser's file picker; nothing chosen is an empty list. */
export function pickFiles(accept: string, multiple: boolean): Promise<File[]> {
  document.querySelector('input[data-neo-pick]')?.remove(); // one a browser never told us was shut
  const input = document.createElement('input');
  Object.assign(input, { type: 'file', accept, multiple, hidden: true });
  input.dataset.neoPick = '';
  document.body.appendChild(input);
  return new Promise((resolve) => {
    const done = (files: File[]) => { input.remove(); resolve(files); };
    input.addEventListener('change', () => done([...(input.files ?? [])]), { once: true });
    input.addEventListener('cancel', () => done([]), { once: true });
    input.click();
  });
}

const hasFiles = (event: DragEvent) => !!event.dataTransfer?.types.includes('Files');

/**
 * Notes which of a drop's files are folders, before the app asks for them. And a file let go where
 * the app has no use for it must not open in the page's place.
 */
export function watchDrops(target: Window): void {
  target.addEventListener('drop', (event) => {
    folders.clear();
    for (const item of event.dataTransfer?.items ?? []) {
      const entry = item.webkitGetAsEntry?.();
      if (entry?.isDirectory) folders.add(entry.name);
    }
  }, true);
  // after the app's own handlers: what they took is already prevented. A note's editor takes files itself
  target.addEventListener('dragover', (event) => {
    if (!hasFiles(event) || event.defaultPrevented || (event.target as Element).closest?.('.cm-content')) return;
    event.preventDefault();
    event.dataTransfer!.dropEffect = 'none';
  });
  target.addEventListener('drop', (event) => { if (hasFiles(event)) event.preventDefault(); });
}

interface Host {
  t(text: string): string;
  /** Says what is going on, for as long as given. */
  toast(message: string, ms: number): void;
  zip(): Unzipper;
}

const LONG_MS = 10 * 60_000;

type Result = Imported | { name: string; error: string };

async function readOne(handle: string, { t, zip }: Host): Promise<Result> {
  const got = take(handle);
  const name = got?.file.name ?? handle;
  if (got?.folder) return { name, error: t('that is a folder. Drop the files inside it instead') };
  if (!MANUSCRIPT_FILE.test(name)) return { name, error: t('only Word, text, Markdown, Fountain and Final Draft files can be brought in') };
  try {
    return await readManuscript(name, new Uint8Array(await got!.file.arrayBuffer()), zip());
  } catch (err) {
    console.error('import: not read', name, err);
    return { name, error: t('the file could not be read') };
  }
}

export function importCalls(host: Host) {
  const { t } = host; // by this name, so the translation scan finds the strings
  async function importFiles(paths: string[]): Promise<Result[]> {
    if (!paths.length) return [];
    host.toast(t('Importing…'), LONG_MS);
    const out: Result[] = [];
    for (const path of paths) {
      // a long book is read in one piece: the message is drawn before it starts
      await new Promise((resolve) => { setTimeout(resolve, 20); });
      out.push(await readOne(path, host));
    }
    return out;
  }
  return {
    pathForFile: (file: File) => pathForFile(file),
    importFiles,
    async importPick(opts?: { chapters?: boolean }): Promise<Result[]> {
      const files = await pickFiles(opts?.chapters ? '.docx,.txt,.md' : '.docx,.txt,.md,.fountain,.fdx', true);
      return importFiles(files.map((file) => pathForFile(file, false)));
    },
  };
}
