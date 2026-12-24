// Rule: the app's note editor leaves a table region's bytes as they are through an edit
// elsewhere in the note, and what is typed into a cell there is what `tables` reads.
import { it, expect } from '../note-editor/kit.ts';
import { mount, press, select, type } from '../note-editor/mount.ts';
import { noteMarkdown } from '../../../src/librarian/html-note.ts';
import { DEFAULT_SCHEME, HOARD_LAYOUT } from '../../../src/librarian/scheme.ts';
import { refresh } from '../../../src/librarian/tables/refresh.ts';

const HUB = 'projects/Tide.html';
const EBB = 'writing/Ebb.html';
const note = (metas: Record<string, string>, ...body: string[]) => ['<!doctype html>', ...Object.entries(metas).map(([k, v]) => `<meta name="${k}" content="${v}">`), '<body>', ...body, '</body>', ''].join('\n');

/** A hub whose table the librarian wrote, the piece it shows, and a run over them as they stand. */
function filled() {
  const disk = new Map([
    [HUB, note({ type: 'project', project: 'tide' }, '<p>Before.</p>', '<!-- hoard-table\nwhere:\n  project: self\n  type: writing\ncolumns: [page, stage]\n-->\n\n<!-- /hoard-table -->', '<p>After.</p>')],
    [EBB, note({ type: 'writing', project: 'tide', stage: 'baby' }, '<p>Salt.</p>')],
  ]);
  // what git would have of the librarian's own write
  let saved = new Map<string, string>();
  const run = () => refresh({
    notes: [...disk].map(([rel, text]) => [rel, noteMarkdown(text)] as const), attachments: [], layout: HOARD_LAYOUT, scheme: DEFAULT_SCHEME, today: '2026-04-05', check: false,
    io: { read: (rel) => disk.get(rel)!, write: (rel, text) => { disk.set(rel, text); }, writable: () => {}, committed: (rel, digest) => (saved.get(rel)?.includes(digest) ? saved.get(rel)! : null) },
  });
  run();
  saved = new Map(disk);
  const hub = disk.get(HUB)!;
  const region = hub.slice(hub.indexOf('<!-- hoard-table'), hub.indexOf('<p>After.'));
  expect(region).toContain('<td>baby</td></tr>\n</tbody>\n</table>\n<!-- /hoard-table ');
  return { disk, run, hub, region };
}

it('typing and new lines around a table leave its markers and bytes alone', () => {
  const { hub, region } = filled();
  const editor = mount(hub);
  select(editor, hub.indexOf('Before.') + 'Before.'.length);
  press(editor, 'Enter');
  type(editor, 'More.');
  select(editor, editor.getDoc().indexOf('After.'));
  type(editor, 'Long ');
  press(editor, 'Enter');
  expect(editor.getDoc()).toContain('More.');
  expect(editor.getDoc()).toContain('<p>Long </p>');
  expect(editor.getDoc()).toContain(region);
});

it('a cell typed into the table there is written to its note', () => {
  const { disk, run, hub, region } = filled();
  const editor = mount(hub);
  editor.view.dom.querySelector<HTMLButtonElement>('.hne-block-edit')!.click();
  const from = hub.indexOf('>baby<') + 1;
  select(editor, from, from + 'baby'.length);
  type(editor, 'child');
  expect(editor.getDoc()).toBe(hub.replace('>baby<', '>child<'));
  disk.set(HUB, editor.getDoc());
  expect(run()).toEqual({ lines: [], dirty: false });
  expect(disk.get(EBB)).toContain('<meta name="stage" content="child">');
  expect(disk.get(HUB)).toContain(region.slice(0, region.indexOf('<table>')));
});

it('a table deleted in the editor, markers kept, is written again by the next run', () => {
  const { disk, run, hub } = filled();
  const editor = mount(hub);
  select(editor, hub.indexOf('After.'));
  press(editor, 'Backspace');
  expect(editor.getDoc()).not.toContain('<table>');
  disk.set(HUB, editor.getDoc());
  expect(run()).toEqual({ lines: [], dirty: false });
  expect(disk.get(HUB)).toBe(hub);
});
