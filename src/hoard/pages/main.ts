// The page store's channels on the main side. The window half asks for the list, a page,
// a write, a new page or a rename; each payload is checked against its schema (schemas/ipc)
// before the store sees it.
import {
  validateHoardPagesBacklinksV1, validateHoardPagesCreateV1, validateHoardPagesNamesV1, validateHoardPagesPointV1, validateHoardPagesReadV1,
  validateHoardPagesRenameV1, validateHoardPagesUnpointV1, validateHoardPagesWriteV1,
} from '../../generated/validators.cjs';
import { checked } from '../checked.ts';
import type { ChannelHost } from '../host.ts';
import type { LibraryWriter } from '../writer.ts';
import type { GitLayer } from '../../../server/history/layer.ts';
import { NoteIndex } from '../names/note-index.ts';
import { PageStore } from './store.ts';
import { typedNotes } from './typed.ts';

/**
 * Registers the channels and, once `ready` has settled (the library's history is open, so
 * the commit lands), finishes any rename the last run left part way. Recovery assumes no
 * book is open yet: the main half starts when the window first asks for its plugins, and
 * NEO opens on the shelf. What waits on a save is told through the store's onChange
 * (signals.ts), not from here.
 */
export function startPages(
  host: ChannelHost,
  layer: Pick<GitLayer, 'around' | 'wrote'> | undefined,
  ready: Promise<unknown> = Promise.resolve(),
  writer?: LibraryWriter,
): { store: PageStore; recovery: Promise<void> } {
  const store = new PageStore({ library: () => host.paths.library(), layer, writer, log: host.log.bind(host), serves: host.paths.serves });
  host.handle('pages.list', () => store.list());
  host.handle('pages.typed', typedNotes(store, host.log.bind(host)));
  const notes = new NoteIndex(store, host.log.bind(host));
  /** Looks for what a sync or another editor changed; the answers stay as they were when that fails. */
  const look = () => notes.refresh().catch((err: unknown) => host.log('warn', 'pages.names: the look for changes made outside NEO failed', String(err)));
  // after the answer, for the next question: these are asked as the writer types
  const thenLook = async <T>(answer: Promise<T>): Promise<T> => {
    const given = await answer;
    look();
    return given;
  };
  // no payload asks for every name
  host.handle('pages.names', async (payload) => thenLook(notes.names(checked('pages.names', validateHoardPagesNamesV1, payload ?? {}).since)));
  host.handle('pages.backlinks', async (payload) => thenLook(notes.backlinks(checked('pages.backlinks', validateHoardPagesBacklinksV1, payload).id)));
  host.handle('pages.dead-names', async (payload) => {
    const { since } = checked('pages.dead-names', validateHoardPagesNamesV1, payload ?? {});
    await look();
    return notes.deadNames(since);
  });
  host.handle('pages.read', (payload) => store.read(checked('pages.read', validateHoardPagesReadV1, payload).id));
  host.handle('pages.write', async (payload) => {
    const { id, before, after } = checked('pages.write', validateHoardPagesWriteV1, payload);
    return store.write(id, before, after);
  });
  host.handle('pages.create', (payload) => {
    const { tree, path, html } = checked('pages.create', validateHoardPagesCreateV1, payload);
    return store.create(tree, path, html);
  });
  host.handle('pages.rename', (payload) => {
    const { id, newPath, openBookId } = checked('pages.rename', validateHoardPagesRenameV1, payload);
    return store.rename(id, newPath, openBookId);
  });
  host.handle('pages.point', async (payload) => {
    const { name, id, undo } = checked('pages.point', validateHoardPagesPointV1, payload);
    await look();
    const done = await store.point(name, id, await notes.waiting(name), undo);
    return { ...done, left: (await notes.waiting(name)).size };
  });
  host.handle('pages.unpoint', (payload) => store.unpoint(checked('pages.unpoint', validateHoardPagesUnpointV1, payload).undo));
  const recovery = ready
    .then(() => store.recover(null))
    .then(() => undefined)
    .catch((err: unknown) => host.log('error', 'pages.recover failed, so a rename left part way waits for the next start', String(err)));
  return { store, recovery };
}
