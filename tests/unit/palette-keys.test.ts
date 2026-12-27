import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Command, Place } from '../../src/palette/commands.ts';
import { answer, fixed, holders, keyed, pressed, refusal, type Here, type OwnKeys } from '../../src/palette/keys.ts';

// Rules for the writer's own keys (src/palette/keys.ts):
// - a press goes by one name on every keyboard: its letter, or its place where it types no letter of ours;
// - a key that types, edits, or is the computer's own is refused, however it comes: pressed, or from the file;
// - a command has the key the writer gave it, or none if it was taken off, or the one NEO gives it;
// - one whose own key no other can have keeps that key, whatever the file says;
// - of a key pressed: the writer's runs its command, one taken away does nothing, and any other is NEO's.

const US: Record<string, string> = { Minus: '-_', Equal: '=+', Comma: ',<', Period: '.>', Slash: '/?', Semicolon: ';:', Quote: '\'"', BracketLeft: '[{', BracketRight: ']}', Backslash: '\\|', Backquote: '`~' };
const DIGITS = ')!@#$%^&*(';
/** A key press as Chromium tells of it on a US keyboard: "Ctrl+Shift+8". */
function press(keys: string, over: Partial<KeyboardEvent> & { altGraph?: boolean } = {}) {
  const parts = keys.split(/\+(?=.)/);
  const name = parts.pop()!;
  const [ctrlKey, altKey, shiftKey, metaKey] = ['Ctrl', 'Alt', 'Shift', 'Cmd'].map((mod) => parts.includes(mod)) as [boolean, boolean, boolean, boolean];
  const place = Object.keys(US).find((code) => US[code]!.includes(name));
  const { altGraph = false, ...rest } = over;
  return {
    key: /^[A-Z]$/.test(name) ? (shiftKey ? name : name.toLowerCase()) : /^\d$/.test(name) ? (shiftKey ? DIGITS[+name]! : name) : place ? US[place]![shiftKey ? 1 : 0]! : name === 'Space' ? ' ' : name,
    code: /^[A-Z]$/.test(name) ? `Key${name}` : /^\d$/.test(name) ? `Digit${name}` : place ?? name,
    ctrlKey, altKey, shiftKey, metaKey, getModifierState: (state: string) => state === 'AltGraph' && altGraph, ...rest,
  };
}

test('a press goes by its letter, or by its place on the keyboard where that types something else', () => {
  const PC: [string, string][] = [
    ['Ctrl+B', 'CmdOrCtrl+B'], ['Ctrl+Shift+S', 'CmdOrCtrl+Shift+S'], ['Ctrl+Alt+2', 'CmdOrCtrl+Alt+2'], ['Ctrl+Shift+8', 'CmdOrCtrl+Shift+8'],
    ['Ctrl+Shift+.', 'CmdOrCtrl+Shift+.'], ['Ctrl+,', 'CmdOrCtrl+,'], ['Ctrl+\\', 'CmdOrCtrl+\\'], ['Alt+K', 'Alt+K'], ['F9', 'F9'], ['Shift+F9', 'Shift+F9'],
    ['Ctrl+Alt+ArrowDown', 'CmdOrCtrl+Alt+Down'], ['Ctrl+Alt+PageUp', 'CmdOrCtrl+Alt+PageUp'], ['Ctrl+Shift+Enter', 'CmdOrCtrl+Shift+Enter'], ['Alt+Space', 'Alt+Space'],
  ];
  for (const [keys, name] of PC) assert.equal(pressed(press(keys), false)[0], name, keys);
  assert.equal(pressed(press('Cmd+Shift+F'), true)[0], 'CmdOrCtrl+Shift+F');
  assert.equal(pressed(press('Ctrl+Alt+F'), true)[0], 'Ctrl+Alt+F');
  // other keyboards: Cyrillic, a French digit, and a letter whose place is another's
  assert.equal(pressed(press('Ctrl+B', { key: 'и' }), false)[0], 'CmdOrCtrl+B');
  assert.equal(pressed(press('Ctrl+1', { key: '&' }), false)[0], 'CmdOrCtrl+1');
  assert.equal(pressed(press('Ctrl+B', { key: 'x' }), false)[0], 'CmdOrCtrl+X');
  assert.equal(pressed(press('Ctrl+7', { key: '7', code: 'Numpad7' }), false)[0], 'CmdOrCtrl+7');
  // a modifier alone is no key yet, and what AltGr types is none
  for (const key of ['Control', 'Shift', 'Alt', 'Meta', 'AltGraph']) assert.deepEqual(pressed(press('Ctrl+B', { key }), false), []);
  assert.deepEqual(pressed(press('Ctrl+Alt+E', { key: '€', altGraph: true }), false), []);
  assert.equal(pressed(press('Ctrl+Alt+E'), false)[0], 'CmdOrCtrl+Alt+E', 'the twin: both keys held, with no AltGr');
});

test('a key that types, edits or belongs to the computer is refused, with its name in the reason', () => {
  const no = (keys: string[], mac: boolean, reason: RegExp) => {
    for (const key of keys) {
      const said = refusal(key, mac);
      assert.match(said ?? 'nothing', reason, `${key} on ${mac ? 'a Mac' : 'a PC'}`);
    }
  };
  no(['CmdOrCtrl+C', 'CmdOrCtrl+X', 'CmdOrCtrl+V', 'CmdOrCtrl+Z', 'CmdOrCtrl+Shift+Z', 'CmdOrCtrl+Y', 'CmdOrCtrl+A', 'CmdOrCtrl+P', 'CmdOrCtrl+Enter', 'F11', 'F2'], false, /^(?:Ctrl|F2|F11).* everywhere in NEO, so it can’t be changed\. Choose others\.$/);
  no(['CmdOrCtrl+C', 'CmdOrCtrl+Shift+Z', 'CmdOrCtrl+P'], true, /everywhere in NEO/);
  no(['Alt+F4', 'Alt+Tab', 'Alt+Shift+Tab', 'Alt+Space', 'CmdOrCtrl+Escape', 'CmdOrCtrl+Shift+Escape', 'CmdOrCtrl+Alt+Delete', 'CmdOrCtrl+Alt+F3', 'Cmd+E', 'Cmd+CmdOrCtrl+E'], false, /^Your computer uses (?:Win|Ctrl|Alt)\+.* itself/);
  no(['CmdOrCtrl+Q', 'CmdOrCtrl+Tab', 'CmdOrCtrl+H', 'CmdOrCtrl+Alt+H', 'CmdOrCtrl+M', 'CmdOrCtrl+Space', 'CmdOrCtrl+`', 'CmdOrCtrl+Alt+Escape', 'CmdOrCtrl+Shift+4', 'F11'], true, /^Your computer uses .* itself/);
  no(['F6', 'Shift+F6', 'CmdOrCtrl+Tab', 'CmdOrCtrl+Shift+Tab'], false, /about the window/);
  no(['Ctrl+Tab', 'F6'], true, /about the window/);
  no(['CmdOrCtrl+Left', 'CmdOrCtrl+Shift+End', 'Alt+Right', 'CmdOrCtrl+Backspace', 'CmdOrCtrl+PageDown', 'CmdOrCtrl+Delete'], false, /moves the caret or deletes/);
  no(['Alt+Left', 'CmdOrCtrl+Up', 'Alt+Backspace'], true, /moves the caret or deletes/);
  no(['A', 'Shift+A', '7', 'Shift+7', 'Enter', 'Shift+Enter', 'Space', 'Up', '.'], false, /is for typing\. Add Ctrl or Alt\.$/);
  no(['A', 'Alt+A', 'Alt+Shift+8'], true, /is for typing\. Add ⌘ or ⌃\.$/);
  // the twins, which are free
  for (const key of ['CmdOrCtrl+Shift+C', 'CmdOrCtrl+Q', 'CmdOrCtrl+O', 'Alt+K', 'F9', 'Shift+F9', 'CmdOrCtrl+Alt+Down', 'CmdOrCtrl+Alt+E', 'CmdOrCtrl+Shift+Enter', 'CmdOrCtrl+Shift+4']) assert.equal(refusal(key, false), null, key);
  for (const key of ['CmdOrCtrl+Y', 'Ctrl+C', 'Ctrl+Alt+K', 'F9', 'CmdOrCtrl+3', 'CmdOrCtrl+Shift+E']) assert.equal(refusal(key, true), null, key);
});

const command = (id: string, key: string | null, place: Place, blocked: string | null = null): Command => ({ id, words: id, key, place, blocked, run: () => {} });
const LIST = [
  command('goals', 'CmdOrCtrl+,', ''), command('email', 'CmdOrCtrl+E', 'book'), command('code', 'CmdOrCtrl+E', 'note'), command('about', null, ''),
  command('bold', 'CmdOrCtrl+B', 'book'), command('note bold', 'CmdOrCtrl+B', 'note'), command('underline', 'CmdOrCtrl+U', 'book'),
  command('flush', 'Shift+Enter', 'book'), command('larger', 'CmdOrCtrl-Plus', 'books'), command('help', 'CmdOrCtrl+/', ''), command('paste plain', 'Shift+CommandOrControl+V', 'text'), command('undo', 'CommandOrControl+Z', 'text'), command('quit', 'CmdOrCtrl+Q', ''),
];
const keysOf = (own: OwnKeys, mac = false) => Object.fromEntries(keyed(LIST, own, mac).map((c) => [c.id, c.key]));
const FIRST = keysOf({});

test('each command has the writer\'s key, or none if it was taken off, or NEO\'s; what does not read changes nothing', () => {
  assert.deepEqual(FIRST, Object.fromEntries(LIST.map((c) => [c.id, c.key])));
  assert.deepEqual(keysOf({ goals: 'Alt+G', email: null }), { ...FIRST, goals: 'Alt+G', email: null });
  const junk = { gone: 'Alt+G', goals: 7, email: '', bold: 'CmdOrCtrl+C', underline: { key: 'Alt+U' }, larger: 'Cmd+L', help: 'CmdOrCtrl+Ctrl+G', code: 'wat', flush: ['Alt+F'] } as unknown as OwnKeys;
  assert.deepEqual(keysOf(junk), FIRST);
  assert.equal(keysOf(junk, true).help, 'CmdOrCtrl+Ctrl+G', 'the same is a key on a Mac');
  // Ctrl+C on a Mac is free, and Copy everywhere else
  assert.equal(keysOf({ about: 'Ctrl+C' }, true).about, 'Ctrl+C');
  assert.equal(keysOf({ about: 'Ctrl+C' }).about, null);
  // a key NEO gives to one, that the writer gave to another where both work
  assert.deepEqual(keysOf({ about: 'CmdOrCtrl+E' }), { ...FIRST, about: 'CmdOrCtrl+E', email: null, code: null });
  assert.deepEqual(keysOf({ 'note bold': 'CmdOrCtrl+E', code: null }), { ...FIRST, 'note bold': 'CmdOrCtrl+E', code: null }, 'the book keeps its own');
  for (const c of keyed(LIST, { goals: 'Alt+G', email: null, about: 'CmdOrCtrl+E' }, false)) {
    assert.equal(c.first, FIRST[c.id]);
    assert.equal(c.own, ['goals', 'email', 'about'].includes(c.id), c.id);
  }
});

test('Undo, Copy and their like keep the key that no other command can have; what the file says of them is passed over', () => {
  const kept = (mac: boolean) => LIST.filter((c) => fixed(c, mac)).map((c) => c.id);
  assert.deepEqual(kept(false), ['undo']);
  assert.deepEqual(kept(true), ['undo', 'quit']);
  assert.equal(fixed(LIST.find((c) => c.id === 'undo')!, false), 'Ctrl+Z is Undo everywhere in NEO, so it can’t be changed.');
  assert.equal(fixed(LIST.find((c) => c.id === 'quit')!, true), 'Your computer uses ⌘Q itself.');
  for (const own of [{ undo: 'Alt+U' }, { undo: null }]) {
    assert.deepEqual(keyed(LIST, own, false).filter((c) => c.own || c.key !== c.first), []);
    assert.equal(answer(keyed(LIST, own, false), ['CmdOrCtrl+Z'], 'words', false), null);
    assert.equal(answer(keyed(LIST, own, false), ['Alt+U'], 'words', false), null);
  }
  assert.equal(keysOf({ quit: null }).quit, null, 'the twin: Ctrl+Q is NEO\'s off the Mac');
  assert.equal(keysOf({ quit: null }, true).quit, 'CmdOrCtrl+Q');
});

test('who has a key: the commands that work where this one does, and never itself', () => {
  const all = keyed(LIST, { about: 'Alt+B' }, false);
  const by = (key: string, id: string) => holders(all, key, all.find((c) => c.id === id)!, false).map((c) => c.id);
  assert.deepEqual(by('CmdOrCtrl+E', 'goals'), ['email', 'code']);
  assert.deepEqual(by('CmdOrCtrl+E', 'underline'), ['email']);
  assert.deepEqual(by('CmdOrCtrl+E', 'note bold'), ['code']);
  assert.deepEqual(by('CmdOrCtrl+E', 'code'), []);
  assert.deepEqual(by('Alt+B', 'code'), ['about']);
  assert.deepEqual(by('CmdOrCtrl+Shift+V', 'code'), ['paste plain']);
  assert.deepEqual(by('CmdOrCtrl+Plus', 'about'), ['larger']);
  assert.deepEqual(by('Alt+G', 'about'), []);
});

test('a key pressed: the writer\'s runs its command, one taken away does nothing, any other is NEO\'s', () => {
  const asks = (own: OwnKeys, keys: string, here: Here, blocked: string[] = [], over = {}) => {
    const list = LIST.map((c) => (blocked.includes(c.id) ? { ...c, blocked: 'not here' } : c));
    const said = answer(keyed(list, own, false), pressed(press(keys, over), false), here, false);
    return typeof said === 'string' || !said ? said : said.id;
  };
  const HERE: Here[] = ['words', 'note', 'elsewhere'];
  for (const here of HERE) {
    for (const keys of ['Ctrl+B', 'Ctrl+E', 'Ctrl+,', 'Shift+Enter', 'Ctrl+=', 'A', 'Alt+G']) assert.equal(asks({}, keys, here), null, `${keys}, nothing set`);
    assert.equal(asks({ goals: 'Alt+G' }, 'Alt+G', here), 'goals');
    assert.equal(asks({ goals: 'Alt+G' }, 'Ctrl+,', here), 'dead');
    assert.equal(asks({ goals: null }, 'Ctrl+,', here), 'dead');
    assert.equal(asks({ goals: 'Alt+G' }, 'Ctrl+Alt+G', here), null);
    assert.equal(asks({ about: 'CmdOrCtrl+,', goals: null }, 'Ctrl+,', here), 'about', 'taken by another');
    assert.equal(asks({ underline: null }, 'Ctrl+U', here), 'dead', 'a browser underlines by it');
    assert.equal(asks({ goals: 'Alt+G' }, 'Alt+G', here, ['goals']), 'goals', 'to say why not');
  }
  // NEO gives one key to a command of a book and one of a note: each loses it where it works
  assert.deepEqual(HERE.map((here) => asks({ 'note bold': null }, 'Ctrl+B', here)), [null, 'dead', null]);
  assert.deepEqual(HERE.map((here) => asks({ bold: 'Alt+B' }, 'Ctrl+B', here)), ['dead', null, 'dead']);
  assert.deepEqual(HERE.map((here) => asks({ bold: null, 'note bold': null }, 'Ctrl+B', here)), ['dead', 'dead', 'dead']);
  // the writer's own for a note, over NEO's for a book
  assert.deepEqual(HERE.map((here) => asks({ 'note bold': 'CmdOrCtrl+E', code: null }, 'Ctrl+E', here, here === 'note' ? ['email'] : ['note bold'])), [null, 'note bold', null]);
  // two of the writer's on one key: the one that works
  assert.equal(asks({ email: 'Alt+M', code: 'Alt+M' }, 'Alt+M', 'note', ['email']), 'code');
  assert.equal(asks({ email: 'Alt+M', code: 'Alt+M' }, 'Alt+M', 'note', ['email', 'code']), 'code', 'and of none, the one for this place');
  // a key that types is taken away only in the book's text
  assert.deepEqual(HERE.map((here) => asks({ flush: 'Alt+F' }, 'Shift+Enter', here)), ['dead', null, null]);
  // as the page reads them: + and =, / and ?, with Shift or not, and / where Shift+7 types it
  for (const keys of ['Ctrl+=', 'Ctrl+Shift++']) assert.equal(asks({ larger: null }, keys, 'words'), 'dead', keys);
  for (const keys of ['Ctrl+/', 'Ctrl+Shift+/']) assert.equal(asks({ help: null }, keys, 'words'), 'dead', keys);
  assert.equal(asks({ help: null }, 'Ctrl+Shift+7', 'words', [], { key: '/' }), 'dead');
  assert.equal(asks({ help: null }, 'Ctrl+Shift+7', 'words'), null, 'the twin, on a US keyboard');
});
