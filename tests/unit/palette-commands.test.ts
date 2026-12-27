import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { asKeyPress, lately, listed, withKeys, type Command } from '../../src/palette/commands.ts';

// Rules for the list the command palette shows (src/palette/commands.ts), over a menu's worth of commands:
// - with nothing typed every command stands once: used lately, or in the alphabet;
// - with letters typed, what is shown holds them in order, and what is spelt out comes first;
// - of two commands in the same words, only the one that works here is offered;
// - a key is written as the platform writes it, and pressed as a keyboard would press it.

const command = (words: string, over: Partial<Command> = {}): Command => ({ id: words, words, key: null, place: '', blocked: null, run: () => {}, ...over });
const names = readFileSync(new URL('../fixtures/menu-command-ids.txt', import.meta.url), 'utf8').trim().split(/\r?\n/).map((id) => id.split('/').slice(1).join(': ') || id);
const menu = [...new Set(names)].map((words) => command(words));
const wordsOf = (groups: ReturnType<typeof listed>) => groups.map((group) => group.rows.map((row) => row.command.words));

test('with nothing typed, every command stands once: used lately in that order, and the rest by the alphabet', () => {
  assert.ok(menu.length > 80, `${menu.length} commands`);
  for (const ids of [[], ['quit'], ['Goals…', 'quit', 'undo'], ['a command gone since', 'copy']]) {
    const groups = listed(menu, '', ids);
    const [all, used = []] = wordsOf(groups).reverse() as [string[], string[]?];
    assert.deepEqual(used, ids.filter((id) => menu.some((c) => c.id === id)));
    assert.deepEqual([...used, ...all].sort(), menu.map((c) => c.words).sort());
    assert.deepEqual(all, [...all].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })));
    assert.deepEqual(groups.map((group) => group.name), used.length ? ['lately', 'all'] : ['all']);
  }
});

test('letters typed: each row holds them in order, marked, and a command spelt out is the first', () => {
  for (const { words } of menu) {
    const [found] = wordsOf(listed(menu, words, ['quit', 'undo'])) as [string[]];
    assert.equal(found[0], words, `typing all of ${words}`);
  }
  for (const typed of ['pdf', 'exp', 'fmc', 'spell', 'zz']) {
    const groups = listed(menu, typed, ['quit']);
    const holds = (text: string) => new RegExp([...typed].join('.*'), 'i').test(text);
    assert.deepEqual(new Set(wordsOf(groups).flat()), new Set(menu.map((c) => c.words).filter(holds)), typed);
    for (const { command: c, ranges } of groups.flatMap((g) => g.rows)) assert.equal(ranges.map(([a, b]) => c.words.slice(a, b)).join('').toLowerCase(), typed);
  }
  assert.deepEqual(listed(menu, 'qqqq', []), []);
});

// The words a letter or two might mean, in the order the palette is handed them.
test('of commands that match equally well, those that can run come first, and then the order they were handed over in', () => {
  const first = (commands: Command[], typed: string, recent: string[] = []) => wordsOf(listed(commands, typed, recent)).flat();
  const table = ['Add a row below', 'Add a column after', 'Remove row', 'Remove table', 'Remove column', 'Add a row above', 'Add a column before'].map((w) => command(w));
  assert.deepEqual(first(table, 'row'), ['Add a row below', 'Remove row', 'Add a row above']);
  assert.deepEqual(first(table, 'column'), ['Add a column after', 'Remove column', 'Add a column before']);
  assert.deepEqual(first(table, 'row', ['Add a row above']), ['Add a row above', 'Add a row below', 'Remove row'], 'one used lately is before the others');
  const [starts, holds] = [command('Comment on selection', { blocked: 'Open a note first.' }), command('Add Comment')];
  // one that starts a later word of its name with what was typed matches as well as one that starts its name
  assert.deepEqual(first([starts, holds], 'comment'), ['Add Comment', 'Comment on selection']);
  assert.deepEqual(first([holds, { ...starts, blocked: null }], 'comment'), ['Comment on selection', 'Add Comment']);
  // but a worse match that can run is no answer to what was spelt out
  assert.deepEqual(first([command('Bring out old ledgers'), command('Bold', { blocked: 'Open a book first.' })], 'bold'), ['Bold', 'Bring out old ledgers']);
  assert.deepEqual(first([command('Undone and Undo All'), command('Undo', { blocked: 'Put the caret in some text first.' })], 'undo'), ['Undo', 'Undone and Undo All']);
  // over the menu itself, what a writer would mean by a few letters
  const MEANT = { export: 'Export: Plain Text (.txt)', 'exp pdf': 'Export: PDF (.pdf)', import: 'Import Manuscripts…', find: 'Find & Replace', full: 'Full Screen', paste: 'paste', snap: 'Take Snapshot' };
  for (const [typed, meant] of Object.entries(MEANT)) assert.equal(first(menu, typed)[0], meant, typed);
});

test('of two commands in the same words the one that cannot run here is left out, and both stay where neither can', () => {
  const [book, note] = [command('Bold', { id: 'a', blocked: 'Open a book first.' }), command('Bold', { id: 'b' })];
  const ids = (commands: Command[]) => listed(commands, '', []).flatMap((g) => g.rows.map((r) => r.command.id));
  assert.deepEqual(ids([book, note]), ['b']);
  assert.deepEqual(ids([book, { ...note, blocked: 'Open a note first.' }]).sort(), ['a', 'b']);
  assert.deepEqual(ids([{ ...book, blocked: null }, note]).sort(), ['a', 'b']);
});

test('used lately holds the last five, the latest first and none twice', () => {
  let kept: string[] = [];
  for (const id of ['a', 'b', 'c', 'b', 'd', 'e', 'f', 'g', 'f']) kept = lately(kept, id);
  assert.deepEqual(kept, ['f', 'g', 'e', 'd', 'b']);
});

test('a key reads as the platform writes it, and pressing it is that key on that platform', () => {
  const KEYS: [string, string, string, string][] = [
    ['CmdOrCtrl+Shift+F', '⇧⌘F', 'Ctrl+Shift+F', 'f'], ['CmdOrCtrl-Plus', '⌘+', 'Ctrl++', '+'], ['CmdOrCtrl-Minus', '⌘−', 'Ctrl+−', '-'],
    ['CmdOrCtrl+,', '⌘,', 'Ctrl+,', ','], ['CommandOrControl+Z', '⌘Z', 'Ctrl+Z', 'z'], ['Shift+Enter', '⇧↩', 'Shift+Enter', 'Enter'],
    ['CmdOrCtrl+Alt+Down', '⌥⌘↓', 'Ctrl+Alt+↓', 'ArrowDown'], ['CmdOrCtrl+Shift+.', '⇧⌘.', 'Ctrl+Shift+.', '.'], ['CmdOrCtrl+\\', '⌘\\', 'Ctrl+\\', '\\'],
    ['Cmd+Option+Shift+V', '⌥⇧⌘V', '', 'v'], ['F6', 'F6', 'F6', 'F6'],
  ];
  for (const [accelerator, mac, other, key] of KEYS) {
    const onlyMac = accelerator.startsWith('Cmd+');
    assert.equal(withKeys(accelerator, true), mac);
    if (!onlyMac) assert.equal(withKeys(accelerator, false), other);
    for (const onMac of onlyMac ? [true] : [true, false]) {
      const press = asKeyPress(accelerator, onMac);
      const cmd = /^(?:Cmd|Command)/.test(accelerator);
      assert.deepEqual([press.key, press.metaKey, press.ctrlKey, press.shiftKey, press.altKey],
        [key, cmd && onMac, cmd && !onMac, accelerator.includes('Shift'), /Alt|Option/.test(accelerator)], accelerator);
    }
  }
});
