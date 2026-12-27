// The marks channels: the window sends ids and words; the store adds the time, the commit and
// who made it, which from these channels is always the author.
import type { GitLayer } from '../../../server/history/layer.ts';
import {
  validateHoardMarksAddV1, validateHoardMarksListV1, validateHoardMarksReplyV1, validateHoardMarksStateV1,
} from '../../generated/validators.cjs';
import { checked } from '../checked.ts';
import type { ChannelHost } from '../host.ts';
import type { LibraryWriter } from '../writer.ts';
import { MarkStore, targeted } from './store.ts';

export function startMarks(host: ChannelHost, layer: Pick<GitLayer, 'head' | 'wrote'>, writer?: LibraryWriter, newId?: (prefix: 'm' | 'e') => string): MarkStore {
  const store = new MarkStore({
    newId,
    library: () => host.paths.library(),
    head: () => layer.head(),
    wrote: (name) => layer.wrote(name),
    writer,
    serves: host.paths.serves,
    log: host.log.bind(host),
  });
  host.handle('marks.list', (payload) => {
    const { page, bookId, stamp } = checked('marks.list', validateHoardMarksListV1, payload);
    if (page !== undefined) return store.list(page);
    return stamp !== undefined && store.unchangedSince(bookId as string, stamp) ? { unchanged: true } : store.listBook(bookId as string);
  });
  host.handle('marks.add', (payload) => store.add(targeted(checked('marks.add', validateHoardMarksAddV1, payload)), 'author'));
  host.handle('marks.reply', (payload) => store.reply(targeted(checked('marks.reply', validateHoardMarksReplyV1, payload)), 'author'));
  host.handle('marks.state', (payload) => store.setState(targeted(checked('marks.state', validateHoardMarksStateV1, payload)), 'author'));
  return store;
}
