// The window model repeats what these functions of the app do. Each is named with the model code
// that repeats it and a hash of its source, so an edit of one shows up as a red test here, and
// not as a history that proves nothing. Comments and spacing do not count.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '../../..');

/** One app function, and the function of the model written after it. */
export interface Copied { app: string; name: string; model: string; hash: string }

const WINDOW = 'lib/window.ts';
const SIDES = 'lib/window-sides.ts';
const LEAVE = 'lib/window-leave.ts';
const NOTES = 'lib/footnotes.ts';
const UNDO = 'lib/steps-undo.ts';
const of = (app: string, name: string, model: string, hash: string): Copied => ({ app: `app/${app}`, name, model, hash });
export const COPIED: Copied[] = [
  of('saving.js', 'saveMeta', `${WINDOW} putMeta`, '60061509bc16'),
  of('saving.js', 'noteRemovedChapters', `${WINDOW} noteRemoved`, '9ca3fc36ed85'),
  of('saving.js', 'metaSig', `${WINDOW} sigOf`, 'a4f571fa6de5'),
  of('saving.js', 'refreshFromDisk', `${WINDOW} look`, 'c8afaccdc708'),
  of('saving.js', 'lookAtDisk', `${WINDOW} takeInDisk`, 'a4147d2a2eb8'),
  of('saving.js', 'lookBeforeUndo', `${WINDOW} takeInDisk`, '2567194cf57c'),
  of('saving.js', 'scheduleMetaSave', `${WINDOW} look`, '2f8281bc65c6'),
  of('saving.js', 'onlyDrops', `${WINDOW} onlyDrops`, '3da380a3207c'),
  of('saving.js', 'wordsBeyond', `${WINDOW} wordsBeyond`, '4549b0a72cae'),
  of('saving.js', 'deleteChapterFile', `${WINDOW} deleteFile`, '46dd4a2c37c0'),
  of('saving.js', 'persistChapter', `${WINDOW} putPage`, '1b44f958cc13'),
  of('saving.js', 'worthKeeping', `${WINDOW} worthKeeping`, '30ea9102c092'),
  of('saving.js', 'keepOtherDeviceVersion', `${WINDOW} addTwin`, '9e23b1de54f6'),
  of('saving.js', 'scheduleChapterSave', `${WINDOW} typeAhead`, '625ac5cfd568'),
  of('saving.js', 'flushAllSaves', `${WINDOW} savePlace`, '028ba410d9ce'),
  of('saving.js', 'keepUnsavedWords', `${LEAVE} closes`, '7c3f4651e4f3'),
  of('saving.js', 'keepOneChapter', `${LEAVE} closes`, 'b1f0316af49a'),
  of('saving.js', 'backToShelf', `${LEAVE} closes`, '54f5d5081fac'),
  of('core.js', 'loadChapter', `${WINDOW} readChapter`, 'aefc7338d9fb'),
  of('core.js', 'readNewChapter', `${WINDOW} isBlank`, 'e0a9cef9b383'),
  of('core.js', 'chapterOnItsWay', `${WINDOW} isLate`, '8412f9327754'),
  of('core.js', 'refuseNotLoaded', `${UNDO} refuses`, '47b1cfaec4c4'),
  of('core.js', 'tookMeta', `${WINDOW} openWindow`, 'e2997add0d0d'),
  of('editor.js', 'openBook', `${WINDOW} openWindow`, '1b276b93ba00'),
  of('editor.js', 'deleteChapterToDarlings', `${WINDOW} deleteToDarlings`, 'adddf113099c'),
  of('vim.js', 'deleteChapterQuiet', `${WINDOW} deleteChapter`, '1b15adba338d'),
  of('vim.js', 'createChapterAt', `${WINDOW} addBlank`, '322fbc25fbac'),
  of('typing.js', 'splitChapterAt', `${WINDOW} split`, '667bef4ecd05'),
  of('typing.js', 'chapterStartBackspace', `${WINDOW} mergeUp`, '1263a8e54c6f'),
  of('undo.js', 'sealUndo', `${WINDOW} seal`, '9fc08da3607e'),
  of('undo.js', 'sealUndoOnEdit', `${WINDOW} input`, 'f2e722681f5f'),
  of('undo.js', 'captureStructure', `${WINDOW} capture`, 'de62a33f5349'),
  of('undo.js', 'snapshotStructure', `${WINDOW} snapshot`, '94aed6dfddc0'),
  of('undo.js', 'undoAfresh', `${WINDOW} afresh`, '156d03cd9e67'),
  of('undo.js', 'undoTakesInList', `${SIDES} undoTakesIn`, '8bc68cdb2853'),
  of('undo.js', 'planTakeBack', `${WINDOW} putBack`, '693650d77cef'),
  of('undo.js', 'putInDarlings', `${WINDOW} putInDarlings`, '275fbdc01a11'),
  of('undo.js', 'takeBack', `${WINDOW} turnBack`, '60a8ee9611a5'),
  of('undo.js', 'structuralUndo', `${WINDOW} turnBack`, '5604cef04683'),
  of('undo.js', 'structuralRedo', `${WINDOW} redo`, 'cf3d1c6b0a02'),
  of('footnotes.js', 'footnoteToDarlings', `${WINDOW} footnoteOut`, 'ffeffa23fbe5'),
  of('footnotes.js', 'insertPlaceholder', `${WINDOW} stick`, 'a98075dd66d3'),
  of('footnotes.js', 'footnoteMark', `${NOTES} footnoteMark`, 'd5ee943951d8'),
  of('footnotes.js', 'insertFootnote', `${NOTES} withNewNote`, '46990a6b36c0'),
  of('footnotes.js', 'openFootnote', `${NOTES} wordedAnew`, '6e84ad59117a'),
  of('cards.js', 'renderDarlings', `${WINDOW} throwAway`, 'e7b621f5403f'),
  of('cards.js', 'moveChapterCard', `${WINDOW} moveTo`, 'eb7456764411'),
  of('cards.js', 'mergeSidecar', `${SIDES} mergeSidecar`, 'e36ccee3dbc6'),
  of('cards.js', 'writeSidecar', `${SIDES} writeSide`, '3a14e0e041c8'),
  of('cards.js', 'runSidecar', `${SIDES} writeSide`, '9a5c8fbf3d80'),
  of('cards.js', 'flushSidecars', `${SIDES} flushSides`, 'b0da96af873b'),
];

/** The source of a function declared at the start of a line, up to the line that closes it; null when there is none. */
export function functionSource(text: string, name: string): string | null {
  const lines = text.split('\n');
  const from = lines.findIndex((l) => new RegExp(`^(?:(?:async )?function\\*? ${name}\\(|(?:const|let) ${name} = )`).test(l));
  if (from < 0) return null;
  // a one-line arrow ends with its statement, anything else with a bracket at the start of a line
  const ends = lines[from].endsWith('{') ? /^\}/ : /;(?:\s*\/\/.*)?$/;
  const to = lines.findIndex((l, i) => i >= from && ends.test(l));
  return to < 0 ? null : lines.slice(from, to + 1).join('\n');
}

/** A hash of the code alone. */
export const hashOf = (source: string): string => createHash('sha256')
  .update(source.replace(/(^|\s)\/\/.*$/gm, '').replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 12);

const fileText = (p: string): string => fs.readFileSync(path.join(ROOT, p), 'utf8');

/** What no longer matches: an app function that changed or went, and a model function that is not there. */
export function drifted(copied: readonly Copied[], read: (p: string) => string = fileText): string[] {
  return copied.flatMap(({ app, name, model, hash }) => {
    const [file, fn] = model.split(' ');
    if (!new RegExp(`(?:function|const) ${fn}\\b`).test(read(`tests/fuzz/${file}`))) return [`tests/fuzz/${file} has no ${fn}, which was written after ${name} in ${app}`];
    const source = functionSource(read(app), name);
    if (source === null) return [`${app} has no function ${name}, which ${fn} in tests/fuzz/${file} was written after`];
    const is = hashOf(source);
    return is === hash ? [] : [`${name} in ${app} changed. Read it beside ${fn} in tests/fuzz/${file}, bring the model in line, then put ${is} in tests/fuzz/lib/model-guard.ts`];
  });
}
