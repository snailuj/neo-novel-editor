# Neohoard

A word processor for novels that keeps your notes beside the book. A librarian reads each chapter when it saves, and tells you when you have named something you already have a page about.

Neohoard is built on [NEO](https://github.com/hughhowey/neo), Hugh Howey's free word processor for authors. The app still says NEO on screen.

> [!WARNING]
> **Neohoard is in alpha. Don't use it for real writing yet.** It has known faults that can lose words you have typed, and some of the fixes are still to come. Try it with a made-up book.

![A film of the notes screen. A new note is made by typing its name. A hash and a space turn into a heading, a dash into a list, stars into bold and square brackets into a tick box, while the outline beside the note fills in. A square bracket and four letters link to the note called Bell signals, and the link is given other words. A link to a note nobody has written is paler, and its name joins a list at the side. Another note is then found by its old name, and times are typed into its table.](docs/readme/notes.gif)

*The notes screen being built now. This is a working mock, and it is not in the app yet. Everything under "Works today" is.*

## Works today

### It notices the names

![A chapter with the words Gull Rock marked, and a comment from the librarian beside it with a link to the Gull Rock page](docs/readme/librarian.png)

Write "Gull Rock" in a chapter. If you have a page about Gull Rock, the librarian leaves a comment in the margin with a link to it. It matches titles and other names by their letters, so no AI is involved and nothing leaves your computer. If one page comes up too often, choose **Plugins > Stop Flagging This Page**. Ctrl+Shift+M hides every comment.

### Your words stay yours

<img src="docs/readme/suggestions.png" width="408" alt="A page about the harbour with two suggestions. Timber is struck out and stone, with twelve iron rings, is added. Below are cards with Accept and Decline.">

A change to something you wrote arrives as a suggestion with Accept and Decline. Until you accept it, your sentence stands. Comments you add are kept in files of their own, apart from your text.

### Notes format as you type

<img src="docs/readme/typing.png" width="408" alt="The note editor in the app today, with a heading, a list with a bold word, and a tick box">

Open a page beside the book and choose Edit this note. `# ` becomes a heading, `- ` a list, `[ ] ` a tick box, `**dusk**` turns bold, and `[[` offers your other pages to link to. Tables show, but you can't type in them yet.

### Keep writing without a connection

On one computer you never need a connection, because your library is a folder on it. If you write on several, a server of your own can keep them in step. Each computer has a full copy, so when the server is out of reach you can still write chapters, and edit, rename and make notes. Your changes go up when it is back.

There is a gap. If you change the same chapter or note on two computers while they are apart, only one version stays on the page. The other is set aside in a hidden folder, `.neo-sync`, inside your library folder, and **no message tells you**. The fix is being tested.

The server comes with the source, but it has no setup guide yet.

### And the rest

- **Follow a link.** Ctrl+click a `[[link]]` in a chapter and its page opens beside the book. Rename a page and the links to it follow.
- **Search everything.** One box looks through every book and every page.
- **See who wrote what.** With [git](https://git-scm.com) installed, Neohoard can save your library's history whenever you pause. It then shows who last changed the paragraph you are in, you or the librarian.
- **Bring your old notes.** Import Markdown files you pick, or a whole list of them from anywhere on your disk.
- **Chase a change through your notes.** Ripple lists the other pages a change may affect, and proposes edits for you to apply, reject or leave for later. This one needs an AI agent of your own to do the reading.
- **Plain files.** Books and notes are web pages in a folder. Any browser can open them.

You also get [all of NEO](docs/neo-readme.md): the bookshelf, outline cards, Darlings, screenplays, word goals, and export to EPUB, Word and PDF.

## Coming next

These pictures come from the mock too. The design is agreed and building has started.

![A chapter on the left and the book's hub on the right, with the book's stage, word goal and submission, and a table of its pieces with the draft status of each](docs/readme/book-hub.png)

**A hub for each book.** Its stage, word goal, submissions and every piece that belongs to it, open beside the chapter. Change a draft status in the table and the piece's own note changes with it.

![A note with links to the harbour and the boy. A link to the drowned bell, which has no note, is paler and dashed, and the name is in a list called Not written yet. Below, a square bracket and the word bell open a list of notes to link to.](docs/readme/links.png)

**Links as fast as you type.** `[` and a few letters find the note. Enter links it, or `|` lets you choose the words it shows. You can link to a note you haven't written: the link stays paler, and the name waits in a list until you write it. Links to web pages work the same way.

![Three phone screens: reading a note, finding one by a few letters, and typing in a table](docs/readme/phone.png)

**Your library on your phone.** The same books and notes in a phone's browser, served from your own computer.

- **Notes without a book.** Open, edit and file notes on a screen of their own.
- **Two keys to anywhere.** Ctrl+O goes to any note or book, Ctrl+P runs any command, and you can set your own keys.
- **Tables you can type in,** with properties, an outline and a list of what links here.
- **One page changed on two computers.** Changes to different paragraphs are joined. If both changed the same paragraph, one version comes back as a suggestion to accept or decline.

## Added lately

- 25 December 2026: Keep writing when your own server is out of reach.
- 25 December 2026: Undo no longer loses words when a save is refused.
- 23 December 2026: Accept or decline suggestions typed in a note.
- 22 December 2026: Edit, make, rename and move ordinary web-page notes.
- 19 November 2026: NEO 2.0, with its new Options window.

## Try it

If you already write in NEO, do this first: close it, and copy your library folder somewhere safe. It is `Documents/NEO Library` unless you moved it, and Neohoard opens the same one.

There is no installer yet, so you run it from the source. You need [Node.js](https://nodejs.org) 22.18 or newer.

```
git clone https://github.com/snailuj/neo-novel-editor.git
cd neo-novel-editor
npm install
npm start
```

When Neohoard opens, it asks for the address of a library server. Choose **Not now**: it works without one, and your library stays on your computer. It asks again each time you open it.

Make a new book to play with, then look in the **Plugins** menu.

There is no phone app yet either. The NEO Pocket file under Releases here is an old build of NEO's own phone app, not Neohoard.

## Thanks and licence

NEO is by [Hugh Howey](https://github.com/hughhowey), and [his own introduction to it](docs/neo-readme.md) is worth reading. Neohoard and NEO are both under the [MIT licence](LICENSE).
