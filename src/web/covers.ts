// A writer's own picture for a cover, chosen or dropped in the browser. Kept as the desktop keeps it:
// the file as it is, beside the book, under a name of its own.
import { listPath, readText, type Shelf } from './shared.ts';
import { pathForFile, pickFiles, take } from './import.ts';

const PICTURE = /\.(png|jpe?g|webp)$/i;
/** The names the covers chosen here go by. A painted cover (art-…) is none of them. */
const CHOSEN = /^cover-\d+\./;
/** As much as the server takes in one file. */
const MOST = 50 * 1024 * 1024;

interface Host {
  files: Shelf['files'];
  t(text: string): string;
  /** Says why a picture was not taken. */
  say(message: string): void;
  create(path: string, bytes: Uint8Array): Promise<void>;
}

const folderOf = (bookId: string) => listPath(bookId, 'book').slice(0, -'book.json'.length);

/** Takes the chosen covers out of a book's folder, but for those named. */
async function clear({ files }: Host, folder: string, keep: string[]): Promise<void> {
  await files.refresh();
  for (const path of files.list(folder)) {
    const name = path.slice(folder.length);
    if (!CHOSEN.test(name) || keep.includes(name)) continue;
    const got = await files.remove(path, files.version(path)!);
    if (!got.ok) throw new Error(`${path}: the server would not delete it (${got.status} ${got.code})`);
  }
}

async function save(host: Host, bookId: string, file: File): Promise<string | null> {
  const { t, say } = host; // by these names, so the translation scan finds the strings
  const folder = folderOf(bookId);
  const listed = await readText(host.files, `${folder}book.json`);
  if (listed === null) { say(t('That book is not there any more.')); return null; }
  const ext = file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase().replace('jpeg', 'jpg');
  const name = `cover-${Date.now()}.${ext}`;
  await host.create(folder + name, new Uint8Array(await file.arrayBuffer()));
  // the one the book names now stays until the new name is written into it
  const named = (JSON.parse(listed) as { coverImage?: string }).coverImage;
  await clear(host, folder, named ? [name, named] : [name])
    .catch((err) => console.warn('cover: an old picture was left', bookId, err));
  return name;
}

export function coverCalls(host: Host) {
  const { t, say } = host;
  return {
    async pickCover(): Promise<string | null> {
      const [file] = await pickFiles('.png,.jpg,.jpeg,.webp', false);
      return file ? pathForFile(file, false) : null;
    },
    /** The new picture's name, or null with the reason said. */
    async setCover(bookId: string, path: string): Promise<string | null> {
      const got = take(path);
      if (!got || got.folder || !PICTURE.test(got.file.name)) { say(t('A cover is a PNG, JPEG or WebP picture.')); return null; }
      if (got.file.size > MOST) { say(t('That picture is over 50 MB. A smaller copy of it will work.')); return null; }
      try {
        return await save(host, bookId, got.file);
      } catch (err) {
        console.error('cover: not saved', bookId, err);
        say(t('The picture could not be saved. The cover is as it was.'));
        return null;
      }
    },
    async removeCover(bookId: string): Promise<boolean> {
      try {
        await clear(host, folderOf(bookId), []);
        return true;
      } catch (err) {
        console.error('cover: not removed', bookId, err);
        return false;
      }
    },
  };
}
