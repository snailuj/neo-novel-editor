import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Command, Place } from '../../src/palette/commands.ts';
import { answer, fixed, keyed, pressed, refusal, wish, type Here, type OwnKeys } from '../../src/palette/keys.ts';
import { LAYOUTS, pressOn } from '../support/layouts.ts';

// Rules for the writer's own keys (src/palette/keys.ts):
// - a press goes by its letter, on every keyboard, or its place where it types no letter of ours;
// - where NEO reads a key by its place too, that name counts only when no command has, or had, the letter;
// - a key that types, edits, or is the computer's own is refused, however it comes: pressed, or from the file;
// - a command has the key the writer gave it, or none if it was taken off, or the one NEO gives it;
// - one whose own key no other can have keeps that key, whatever the file says;
// - a press while a key is being chosen is refused, or names each command that has the key where this
//   one works, or is the command's already, or is to be had; NEO's own key for it is always to be had;
// - a key NEO uses for what is no command can be had, and what it does is said first; it is the last to go by;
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
  no(['CmdOrCtrl+Left', 'CmdOrCtrl+Shift+End', 'Alt+Right', 'CmdOrCtrl+Backspace', 'CmdOrCtrl+Shift+PageDown', 'CmdOrCtrl+Delete'], false, /moves the caret or deletes/);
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

test('a press while choosing a key: refused, taken and by whom, the one it has, or free', () => {
  const choose = (own: OwnKeys, id: string, keys: string, over = {}) => {
    const all = keyed(LIST, own, false);
    const to = wish(press(keys, over), all.find((c) => c.id === id)!, all, false);
    return to && (to.to === 'taken' ? [to.key, ...to.by.map((c) => c.id)] : to.to === 'free' ? to.key : to.to === 'refused' ? to.why : to.to);
  };
  assert.equal(choose({}, 'goals', 'Alt+G'), 'Alt+G');
  assert.equal(choose({}, 'goals', 'Ctrl+,'), 'same');
  assert.equal(choose({}, 'goals', 'Alt+G', { key: 'Alt' }), null, 'nothing yet');
  assert.equal(choose({}, 'goals', 'Ctrl+C'), 'Ctrl+C is Copy everywhere in NEO, so it can’t be changed. Choose others.');
  assert.equal(choose({}, 'goals', 'Ctrl+Alt+E', { key: '€', altGraph: true }), 'AltGr+E is for typing. Choose others.');
  // all that have it where this one works, and never itself
  assert.deepEqual(choose({}, 'goals', 'Ctrl+E'), ['CmdOrCtrl+E', 'email', 'code']);
  assert.deepEqual(choose({}, 'underline', 'Ctrl+E'), ['CmdOrCtrl+E', 'email']);
  assert.deepEqual(choose({}, 'note bold', 'Ctrl+E'), ['CmdOrCtrl+E', 'code']);
  assert.deepEqual(choose({ about: 'Alt+B' }, 'code', 'Alt+B'), ['Alt+B', 'about']);
  assert.equal(choose({ about: 'Alt+B' }, 'about', 'Alt+B'), 'same');
  assert.deepEqual(choose({}, 'code', 'Ctrl+Shift+V'), ['CmdOrCtrl+Shift+V', 'paste plain']);
  assert.deepEqual(choose({}, 'about', 'Ctrl+Shift++'), ['CmdOrCtrl+Shift+Plus', 'larger'], 'as the page reads it');
  assert.deepEqual(choose({}, 'about', 'Ctrl+Shift+7', { key: '/' }), ['CmdOrCtrl+Shift+/', 'help'], 'a German Ctrl+/');
  assert.equal(choose({}, 'about', 'Ctrl+Shift+7'), 'CmdOrCtrl+Shift+7', 'the twin');
  // one taken off is free again, and NEO's own can be had back though it types, unless another has it
  assert.equal(choose({ email: null, code: null }, 'goals', 'Ctrl+E'), 'CmdOrCtrl+E');
  assert.equal(choose({ flush: 'Alt+F' }, 'flush', 'Shift+Enter'), 'Shift+Enter');
  assert.match(String(choose({}, 'goals', 'Shift+Enter')), /for typing\. Add Ctrl or Alt\.$/);
  assert.deepEqual(choose({ goals: 'CmdOrCtrl+U', underline: null }, 'underline', 'Ctrl+U'), ['CmdOrCtrl+U', 'goals']);
  assert.equal(choose({ larger: null }, 'larger', 'Ctrl+Shift++'), 'CmdOrCtrl-Plus', 'as NEO writes it, so it is NEO\'s again');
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

test('on each keyboard a press goes by the letter it types, and then by the place NEO reads it by', () => {
  for (const { layout, keys, names } of LAYOUTS) assert.deepEqual(pressed(pressOn(layout, keys), false), names, `${layout} ${keys}`);
});

test('the letter\'s command comes before the place\'s, whoever the letter is: NEO\'s, the writer\'s or taken away', () => {
  const list = [...LIST, command('snapshot', 'CmdOrCtrl+S', 'book'), command('spelling', 'CmdOrCtrl+;', 'book'), command('smaller', 'CmdOrCtrl--', 'books')];
  const asks = (own: OwnKeys, layout: string, keys: string) => {
    const said = answer(keyed(list, own, false), pressed(pressOn(layout, keys), false), 'words', false);
    return typeof said === 'string' || !said ? said : said.id;
  };
  const ABOUT = { about: 'CmdOrCtrl+;' };
  assert.equal(asks(ABOUT, 'Dvorak', 'Ctrl+S'), null, 'NEO\'s Snapshot');
  assert.equal(asks({ ...ABOUT, snapshot: null }, 'Dvorak', 'Ctrl+S'), 'dead');
  assert.equal(asks({ ...ABOUT, goals: 'CmdOrCtrl+S' }, 'Dvorak', 'Ctrl+S'), 'goals');
  assert.equal(asks({ spelling: null }, 'Dvorak', 'Ctrl+S'), null, 'a dead place is not the letter\'s');
  const inNote = keyed(list, ABOUT, false);
  assert.equal(answer(inNote, pressed(pressOn('Dvorak', 'Ctrl+S'), false), 'note', false), null, 'the letter is the book\'s, and in a note its place is still no one\'s');
  // the twins: the key itself, and a letter that no command has
  for (const layout of ['US', 'Dvorak', 'French']) assert.equal(asks(ABOUT, layout, 'Ctrl+;'), 'about', layout);
  assert.equal(asks(ABOUT, 'French', 'Ctrl+M'), 'about');
  assert.equal(asks({ ...ABOUT, goals: 'CmdOrCtrl+M' }, 'French', 'Ctrl+M'), 'goals');
  assert.equal(asks({ spelling: null }, 'German', 'Ctrl+Ö'), 'dead');
  assert.equal(asks({ about: 'CmdOrCtrl+ß' }, 'German', 'Ctrl+ß'), 'about');
  assert.equal(asks({ about: 'CmdOrCtrl+Shift+7' }, 'German', 'Ctrl+Shift+7'), null, 'Help, by its /');
  assert.equal(asks({ about: 'CmdOrCtrl+Shift+7', help: 'F9' }, 'German', 'Ctrl+Shift+7'), 'dead');
  assert.equal(asks({ about: 'CmdOrCtrl+Shift+7' }, 'US', 'Ctrl+Shift+7'), 'about');

  const choose = (own: OwnKeys, id: string, layout: string, keys: string) => {
    const all = keyed(list, own, false);
    const to = wish(pressOn(layout, keys), all.find((c) => c.id === id)!, all, false);
    return to && (to.to === 'taken' ? [to.key, ...to.by.map((c) => c.id)] : to.to === 'free' ? to.key : to.to);
  };
  assert.deepEqual(choose({}, 'goals', 'Dvorak', 'Ctrl+S'), ['CmdOrCtrl+S', 'snapshot'], 'not Spelling as well');
  assert.equal(choose({ snapshot: null }, 'goals', 'Dvorak', 'Ctrl+S'), 'CmdOrCtrl+S');
  assert.equal(choose({}, 'snapshot', 'Dvorak', 'Ctrl+S'), 'same');
  assert.deepEqual(choose({}, 'spelling', 'Dvorak', 'Ctrl+S'), ['CmdOrCtrl+S', 'snapshot'], 'its own by place, another\'s by letter');
  assert.deepEqual(choose({}, 'goals', 'Dvorak', 'Ctrl+;'), ['CmdOrCtrl+;', 'spelling']);
  assert.deepEqual(choose({}, 'goals', 'French', 'Ctrl+M'), ['CmdOrCtrl+M', 'spelling'], 'as the page reads it');
  assert.equal(choose({}, 'spelling', 'German', 'Ctrl+Ö'), 'same');
  assert.equal(choose({}, 'goals', 'German', 'Ctrl+Shift+-'), 'CmdOrCtrl+Shift+Minus', 'not Help');
  assert.deepEqual(choose({}, 'goals', 'German', 'Ctrl+Shift+7'), ['CmdOrCtrl+Shift+/', 'help']);
  assert.equal(choose({}, 'goals', 'French', 'Ctrl+,'), 'same');
});

test('a key NEO uses for no command of the list can be had, once the writer has heard what it does', () => {
  const list = [...LIST, command('scene', 'CmdOrCtrl+2', 'book')];
  const choose = (keys: string, { id = 'goals', own = {}, vim = false, mac = false, over = {} } = {}) => {
    const all = keyed(list, own, mac);
    const to = wish(press(keys, over), all.find((c) => c.id === id)!, all, mac, vim);
    return to && (to.to === 'taken' ? [to.key, to.use, ...to.by.map((c) => c.id)] : to.to);
  };
  const USES: [string, string, string][] = [
    ['Ctrl+Shift+Enter', 'CmdOrCtrl+Shift+Enter', 'Ctrl+Shift+Enter is for poetry, once it is turned on in Options.'], ['Alt+Enter', 'Alt+Enter', 'Alt+Enter adds a card in the Outline.'],
    ['Ctrl+1', 'CmdOrCtrl+1', 'Ctrl+1 sets what a line of a script is.'], ['Ctrl+7', 'CmdOrCtrl+7', 'Ctrl+7 sets what a line of a script is.'],
    ['Ctrl+PageDown', 'CmdOrCtrl+PageDown', 'Ctrl+Page Down goes to the next chapter.'], ['Ctrl+PageUp', 'CmdOrCtrl+PageUp', 'Ctrl+Page Up goes to the previous chapter.'],
  ];
  for (const [keys, key, use] of USES) assert.deepEqual(choose(keys), [key, use], keys);
  assert.deepEqual(choose('Ctrl+4', { over: { key: "'" } }), ["CmdOrCtrl+'", 'Ctrl+4 sets what a line of a script is.'], 'a French 4, by its place');
  assert.deepEqual(choose('Ctrl+D', { vim: true }), ['CmdOrCtrl+D', 'Ctrl+D moves half a screen with Vim keys on.']);
  assert.deepEqual(choose('Ctrl+U', { vim: true }), ['CmdOrCtrl+U', 'Ctrl+U moves half a screen with Vim keys on.', 'underline']);
  assert.deepEqual(choose('Ctrl+D', { vim: true, mac: true }), ['Ctrl+D', '⌃D moves half a screen with Vim keys on.']);
  // the twins: not one of them, not with those keys off, its own already, or gone to another of the writer's
  for (const keys of ['Ctrl+8', 'Ctrl+D', 'Ctrl+Shift+1', 'Ctrl+Alt+Enter']) assert.equal(choose(keys), 'free', keys);
  assert.equal(choose('Ctrl+1', { own: { goals: 'CmdOrCtrl+1' } }), 'same');
  assert.deepEqual(choose('Ctrl+1', { own: { about: 'CmdOrCtrl+1' } }), ['CmdOrCtrl+1', null, 'about']);
  assert.deepEqual(choose('Ctrl+D', { own: { about: 'CmdOrCtrl+D' }, vim: true }), ['CmdOrCtrl+D', null, 'about']);
  assert.deepEqual(choose('Ctrl+2'), ['CmdOrCtrl+2', null, 'scene'], 'its command says it all');
  assert.equal(choose('Ctrl+U', { id: 'underline', own: { underline: null }, vim: true }), 'free', 'NEO\'s own key for it');
  assert.equal(choose('Ctrl+PageDown', { mac: true }), 'refused', 'a Mac\'s ⌃ and Page Down move the caret');
  assert.equal(keysOf({ goals: 'CmdOrCtrl+PageDown' }).goals, 'CmdOrCtrl+PageDown');
});
