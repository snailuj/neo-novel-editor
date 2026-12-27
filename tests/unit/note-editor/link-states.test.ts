// Every state of a link being typed against every event, as the table of the plan has them.
// "^" is the caret, or either end of a selection. Each case is played in a paragraph and in a
// table's cell, whose own small editor has to do the same.
import { describe, expect, it } from './kit.ts';
import { keys, offered, PLACES, stateOf, writeAt, written } from './link-draft.ts';

const KEEPER = '<a href="Keeper.html">Keeper</a>';
const GUILD = '<a href="Lantern%20Guild%20(Tidewake).html">Lantern Guild</a>';
const MASTER = 'href="Harbour%20Master.html"';

type State = ReturnType<typeof stateOf>;
/** What is there, what is pressed, what is there then, and the state after. */
type Case = [name: string, before: string, pressed: string, after: string, state: State];

function table(cases: readonly Case[], places = PLACES): void {
  for (const place of places) {
    describe(place[0], () => {
      for (const [name, before, pressed, after, state] of cases) {
        it(name, () => {
          const { editor } = writeAt(before, place);
          keys(editor, pressed);
          expect(written(editor, place)).toBe(after);
          expect(stateOf(editor)).toBe(state);
        });
      }
    });
  }
}

const NONE = "no draft";
const NAME = "choosing a note";
const WORDS = "typing words";

describe("no draft x [", () => {
  table([
    ["opens a draft", "See ^.", "[", "See [^.", NAME],
    ["keeps selected words, which are the name looked for first", "See ^the keeper^ now", "[", "See [^the keeper^|the keeper now", NAME],
    ["goes round words with their formatting", "See ^the <em>old</em> keeper^", "[", "See [^the old keeper^|the <em>old</em> keeper", NAME],
    ["keeps formatting that the words cross balanced", "<strong>Old ^salt</strong> road^", "[", "<strong>Old </strong>[^salt road^|<strong>salt</strong> road", NAME],
    ["is an ordinary character in code", "<code>a^b</code>", "[", "<code>a[^b</code>", NONE],
    ["is an ordinary character over selected code", "<code>a^bc^</code>", "[", "<code>a[^</code>", NONE],
    ["signs that no name holds are left out of the name", "^see a|b [sic]^", "[", "[^see a b sic^|see a|b [sic]", NAME],
    ["takes the place of whole links in the words", `^Ask ${KEEPER} now^`, "[", "[^Ask Keeper now^|Ask Keeper now", NAME],
  ]);

  it("across paragraphs is an ordinary character", () => {
    const { editor } = writeAt("one ^two</p>\n<p>three^ four");
    keys(editor, "[");
    expect(written(editor)).toBe("one [^ four");
    expect(stateOf(editor)).toBe(NONE);
  });

  it("offers the notes opened last, the first of them highlighted", () => {
    const { editor } = writeAt("See ^.");
    keys(editor, "[");
    expect(offered(editor)).toEqual(["*Harbour Master", "Keeper", "Lantern Guild (Tidewake)", "Tide Tables"]);
  });
});

describe("choosing a note x [", () => {
  table([
    ["with nothing typed is absorbed", "See ^", "[[", "See [[^", NAME],
    ["a third time leaves the first as a plain character", "See ^", "[[[", "See [[[^", NAME],
    ["over a name still selected is absorbed", "See ^this^", "[[", "See [[^this^|this", NAME],
    ["a third time over a selected name leaves the first plain, outside the words' tags", "<b>x ^a</b> b^", "[[[", "<b>x [</b>[[^a b^|<b>a</b> b", NAME],
    ["in a begun name starts a new draft there", "See ^", "[sic[", "See [sic[^", NAME],
    ["in a begun name does nothing to a draft of selected words", "See ^this^", "[k[", "See [k^|this", NAME],
    ["in a begun name does nothing to a reopened link", `See Ke^eper`.replace("Ke^eper", '<a href="Keeper.html">Ke^eper</a>'), "<Mod-k>k[", "See [k^|Keeper", NAME],
  ]);

  it("in a begun name of a typed draft: the draft is the new one", () => {
    const { editor } = writeAt("See ^");
    keys(editor, "[sic[Kee<Enter>");
    expect(written(editor)).toBe(`See [sic${KEEPER}^`);
  });
});

describe("choosing a note x a letter", () => {
  table([
    ["goes in the name", "See ^", "[Kee", "See [Kee^", NAME],
    ["goes in the place of a selected name", "See ^this^", "[k", "See [k^|this", NAME],
    ["is written as the file needs it", "See ^", "[a<b&", "See [a&lt;b&amp;^", NAME],
    ["after the first ] of a [[ draft closes it, and all characters stay", "See ^", "[[Kee]p", "See [[Kee]p^", NONE],
  ]);

  it("filters the list, and the highlight goes back to the first", () => {
    const { editor } = writeAt("See ^");
    keys(editor, "[<Down><Down>");
    expect(offered(editor)[2]).toBe("*Lantern Guild (Tidewake)");
    keys(editor, "t");
    expect(offered(editor)).toEqual(["*Tide Tables", "Harbour Master", "Lantern Guild (Tidewake)", "none t"]);
  });

  it("makes a note that was taken no longer taken, even if the name is put back", () => {
    const { editor } = writeAt("See ^");
    keys(editor, "[tollen|<Mod-k>");
    expect(offered(editor)[0]).toBe("*Harbour Master");
    keys(editor, "x<Backspace>");
    expect(written(editor)).toBe("See [Harbour Master^|");
    // taken by its other name, it showed that name; now it is a note found by its title
    keys(editor, "<Enter>");
    expect(written(editor)).toBe(`See <a ${MASTER}>Harbour Master</a>^`);
  });
});

describe("choosing a note x space", () => {
  table([
    ["first closes a typed draft, and stays", "See ^", "[ ", "See [ ^", NONE],
    ["first in a [[ draft too", "See ^", "[[ ", "See [[ ^", NONE],
    ["first does nothing to a draft of selected words", "See ^this^", "[ ", "See [^this^|this", NAME],
    ["first does nothing to a reopened link", '<a href="Keeper.html">Ke^eper</a>', "<Mod-k> ", "[^Keeper^|Keeper", NAME],
    ["first with the name emptied does nothing to selected words either", "See ^this^", "[<Backspace> ", "See [^|this", NAME],
    ["later in the name is an ordinary character", "See ^", "[tide t", "See [tide t^", NAME],
  ]);
});

describe("choosing a note x |", () => {
  table([
    ["takes the highlighted row, completes its name and goes to the words", "See ^", "[kee|", "See [Keeper|^", WORDS],
    ["takes a note found by another name under its title", "See ^", "[tollen|", "See [Harbour Master|^", WORDS],
    ["takes a name with no note as it is typed", "See ^", "[Quay|", "See [Quay|^", WORDS],
    ["is not doubled where there is one", "See ^this^", "[kee|", "See [Keeper|this^", WORDS],
    ["with nothing typed takes the note opened last", "See ^", "[|", "See [Harbour Master|^", WORDS],
  ]);
});

describe("choosing a note x ]", () => {
  table([
    ["after one [ closes, and all characters stay", "Then ^", "[sic]", "Then [sic]^", NONE],
    ["after one [ with nothing typed closes", "Then ^", "[]", "Then []^", NONE],
    ["the first after [[ stays", "See ^", "[[Keeper]", "See [[Keeper]^", NAME],
    ["the second finishes with the note of that title", "See ^", "[[keeper]]", `See ${KEEPER}^`, NONE],
    ["the second finishes with the only note of that other name", "See ^", "[[old tollen]]", `See <a ${MASTER}>Old Tollen</a>^`, NONE],
    ["the second finishes with no note yet, whatever is highlighted", "See ^", "[[Keep]]", "See [[Keep]]^", NONE],
    ["the second gives a name with a world its short words", "See ^", "[[Quay (Tidewake)]]", "See [[Quay (Tidewake)|Quay]]^", NONE],
    ["with a | there finishes, as Enter does", "See ^", "[kee|the old one<Mod-k>]", 'See <a href="Keeper.html">the old one</a>^', NONE],
    ["in a draft of selected words finishes", "See ^the keeper^", "[kee]", 'See <a href="Keeper.html">the keeper</a>^', NONE],
    ["in a reopened link finishes", '<a href="Keeper.html">Ke^eper</a> x', "<Mod-k>tide]", '<a href="Tide%20Tables.html">Keeper</a>^ x', NONE],
    ["in the middle of a name closes, and all characters stay", "See ^", "[[Keeper<Left><Left>]", "See [[Keep]^er", NONE],
  ]);
});

describe("choosing a note x Enter", () => {
  table([
    ["finishes with the highlighted row", "See ^.", "[kee<Enter>", `See ${KEEPER}^.`, NONE],
    ["with nothing typed finishes with the note opened last", "See ^", "[<Enter>", `See <a ${MASTER}>Harbour Master</a>^`, NONE],
    ["finishes with the row the arrows went to", "See ^", "[<Down><Enter>", `See ${KEEPER}^`, NONE],
    ["finishes a name with no note as typed", "See ^", "[The Quay<Enter>", "See [[The Quay]]^", NONE],
    ["shows the other name a note was found by", "See ^", "[tollen<Enter>", `See <a ${MASTER}>Old Tollen</a>^`, NONE],
    ["shows a name without its world", "See ^", "[lantern<Enter>", `See ${GUILD}^`, NONE],
    ["shows a web address by its host and path", "See ^", "[www.example.org/tides?x=1&y=2<Enter>", 'See <a href="https://www.example.org/tides?x=1&amp;y=2">example.org/tides</a>^', NONE],
    ["keeps selected words", "See ^the <em>old</em> one^", "[kee<Enter>", 'See <a href="Keeper.html">the <em>old</em> one</a>^', NONE],
    ["leaves spaces at the ends of the words outside", "See^ the keeper ^now", "[kee<Enter>", 'See <a href="Keeper.html">the keeper</a> ^now', NONE],
    ["on a reopened link whose name was emptied takes the link away and keeps the words", 'See <a href="Keeper.html">the ^old</a> one', "<Mod-k><Backspace><Enter>", "See the old^ one", NONE],
    ["on a reopened link nothing was done to leaves its bytes", 'See <a class="x" href="Keeper.html#early" title="T"> the ^old</a> one', "<Mod-k><Enter>", 'See <a class="x" href="Keeper.html#early" title="T"> the old</a>^ one', NONE],
    ["on a reopened link sent to another note keeps what else its tag holds", 'See <a class="x" href="Keeper.html#early" title="T">the ^old</a> one', "<Mod-k>tide<Enter>", 'See <a class="x" href="Tide%20Tables.html" title="T">the old</a>^ one', NONE],
  ]);
});

describe("choosing a note x Tab", () => {
  table([
    ["completes the highlighted name and stays", "See ^", "[kee<Tab>", "See [Keeper^", NAME],
    ["again changes nothing", "See ^", "[tollen<Tab><Tab>", "See [Harbour Master^", NAME],
    ["with words there stays in the name", "See ^this^", "[kee<Tab>", "See [Keeper^|this", NAME],
  ]);

  it("keeps the other name the note was found by, and its row on top", () => {
    const { editor } = writeAt("See ^");
    keys(editor, "[tollen<Tab>");
    expect(offered(editor)[0]).toBe("*Harbour Master");
    keys(editor, "<Enter>");
    expect(written(editor)).toBe(`See <a ${MASTER}>Old Tollen</a>^`);
  });
});

describe("choosing a note x Esc", () => {
  table([
    ["keeps the name of a typed draft", "See ^.", "[Kee<Escape>", "See Kee^.", NONE],
    ["keeps the words of a typed draft, if it has any", "See ^.", "[kee|the old one<Mod-k><Escape>", "See the old one^.", NONE],
    ["drops both brackets", "See ^.", "[[Kee<Escape>", "See Kee^.", NONE],
    ["puts selected words back, selected", "<b>Old ^salt</b> road^", "[k<Escape>", "<b>Old ^salt</b> road^", NONE],
    ["puts a reopened link back byte for byte, the caret where it was", 'See <a  href="Keeper.html" >the ^old</a> one', "<Mod-k>tide|x<Mod-k><Escape>", 'See <a  href="Keeper.html" >the ^old</a> one', NONE],
  ]);
});

describe("choosing a note x Backspace", () => {
  table([
    ["deletes a letter of the name", "See ^", "[Kee<Backspace>", "See [Ke^", NAME],
    ["over the opening [ keeps the name as text", "See ^", "[Kee<Left><Left><Left><Backspace>", "See Kee^", NONE],
    ["over the opening [ of an empty name leaves nothing", "See ^.", "[<Backspace>", "See ^.", NONE],
    ["over an empty [[ goes back to [ first", "See ^", "[[<Backspace>", "See [^", NAME],
    ["over an empty [[ goes back to [ first with Ctrl too", "See ^", "[[<Mod-Backspace>", "See [^", NAME],
    ["over the opening [ keeps selected words", "See ^the <em>old</em> one^", "[<Backspace><Backspace>", "See the <em>old</em> one^", NONE],
    ["over the opening [ leaves words that crossed formatting as they were", "<b>Old ^salt</b> road^", "[<Backspace><Backspace>", "<b>Old salt</b> road^", NONE],
    ["over the opening [ takes a reopened link away and keeps its words", 'See <a href="Keeper.html">the ^old</a> one', "<Mod-k><Backspace><Backspace>", "See the old^ one", NONE],
  ]);
});

describe("choosing a note x Left or Right", () => {
  table([
    ["Right past the | goes to the words and takes the highlighted row", "See ^this^", "[kee<Right>", "See [Keeper|^this", WORDS],
    ["Left before the name leaves", "See ^.", "[Kee<Left><Left><Left><Left>", "See ^[Kee.", NONE],
    ["Left before the name puts selected words back", "See ^this^ one", "[k<Left><Left>", "See ^this one", NONE],
    ["Right past the end with no | leaves", "See ^.", "[Kee<Right>", "See [Kee^.", NONE],
    ["Left and Right among the letters only move", "See ^", "[Kee<Left><Left><Right>", "See [Ke^e", NAME],
  ]);
});

describe("choosing a note x Up and Down", () => {
  it("move the highlight, and go round at both ends", () => {
    const { editor } = writeAt("See ^");
    keys(editor, "[<Up>");
    expect(offered(editor).findIndex((row) => row.startsWith("*"))).toBe(3);
    keys(editor, "<Down><Down>");
    expect(offered(editor)[1]).toBe("*Keeper");
    expect(written(editor)).toBe("See [^");
  });
});

describe("choosing a note x Ctrl+K", () => {
  table([["does nothing: the list is open already", "See ^", "[Kee<Mod-k>", "See [Kee^", NAME]]);
});

describe("typing words x", () => {
  table([
    ["[: an ordinary character", "See ^", "[kee|a[", "See [Keeper|a[^", WORDS],
    ["a letter: goes in the words", "See ^", "[kee|the", "See [Keeper|the^", WORDS],
    ["space: an ordinary character", "See ^", "[kee| ", "See [Keeper| ^", WORDS],
    ["space at either end lands outside the link", "See ^", "[kee| the old one <Enter>", 'See  <a href="Keeper.html">the old one</a> ^', NONE],
    ["|: an ordinary character", "See ^", "[kee|a|", "See [Keeper|a|^", WORDS],
    ["]: finishes", "See ^", "[kee|the old one]", 'See <a href="Keeper.html">the old one</a>^', NONE],
    ["Left past the |: back to the name, words kept", "See ^", "[kee|a<Left><Left>", "See [Keeper^|a", NAME],
    ["Right past the end: finishes, the caret just after the link", "See ^.", "[kee|a<Right>", 'See <a href="Keeper.html">a</a>^.', NONE],
    ["Enter: finishes", "See ^.", "[kee|a<Enter>", 'See <a href="Keeper.html">a</a>^.', NONE],
    ["Enter with no words: shows the note's name", "See ^.", "[kee|<Enter>", `See ${KEEPER}^.`, NONE],
    ["Tab: nothing", "See ^", "[kee|a<Tab>", "See [Keeper|a^", WORDS],
    ["Esc: keeps the words", "See ^.", "[kee|the old one<Escape>", "See the old one^.", NONE],
    ["Esc with no words: keeps the name", "See ^.", "[kee|<Escape>", "See Keeper^.", NONE],
    ["Esc: puts selected words back", "See ^this^.", "[kee|er<Escape>", "See ^this^.", NONE],
    ["Backspace: deletes a letter", "See ^", "[kee|ab<Backspace>", "See [Keeper|a^", WORDS],
    ["Backspace just after the | with words: only moves into the name", "See ^", "[kee|a<Left><Backspace>", "See [Keeper^|a", NAME],
    ["Shift+Backspace there: the same", "See ^", "[kee|a<Left><Shift-Backspace>", "See [Keeper^|a", NAME],
    ["Ctrl+Backspace there: the same", "See ^", "[kee|a<Left><Mod-Backspace>", "See [Keeper^|a", NAME],
    ["Backspace just after the | with no words: removes it", "See ^", "[kee|<Backspace>", "See [Keeper^", NAME],
    ["Ctrl+Backspace there: the same", "See ^", "[kee|<Mod-Backspace>", "See [Keeper^", NAME],
    ["Ctrl+K: back to the name, words kept", "See ^", "[kee|a<Mod-k>", "See [Keeper^|a", NAME],
  ]);
});

describe("no draft x ]", () => {
  table([
    ["is an ordinary character", "See ^", "a]", "See a]^", NONE],
    ["straight after one that finished a [[ draft is swallowed, once", "See ^", "[[kee|a]]]", 'See <a href="Keeper.html">a</a>]^', NONE],
    ["after a [ draft is an ordinary character", "See ^", "[kee|a]]", 'See <a href="Keeper.html">a</a>]^', NONE],
    ["after a letter is an ordinary character again", "See ^", "[[kee|a]b]", 'See <a href="Keeper.html">a</a>b]^', NONE],
    ["after a link typed whole is an ordinary character", "^", "[see [[Keeper]]]", `[see ${KEEPER}]^`, NONE],
  ]);
});
