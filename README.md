# Neohoard

A word processor for novels that keeps your notes beside the book. A librarian reads each chapter when it saves, and tells you when you have named something you already have a page about.

Neohoard is built on [NEO](https://github.com/hughhowey/neo), Hugh Howey's free word processor for authors. The app still says NEO on screen.

> [!WARNING]
> **Neohoard is in alpha. Don't use it for real writing yet.** It has known faults that can lose words you have typed, and some of the fixes are still to come. Try it with a made-up book.

![A chapter on the left and a note called Ferry timetable open beside it. A cell of the note's table is being typed in, and buttons under the table add and remove rows and columns.](docs/readme/beside.png)

## Works today

### Your notes, beside the book or on their own

A note opens in a column beside your chapter, so you can check the ferry times without leaving the scene. Drag the edge to give either side more room.

![The notes screen, with folders of notes on the left and the ferry timetable open on the right](docs/readme/notes.png)

Choose **Notes** at the top of the shelf to work on them with no book open. Next time, Neohoard opens on the side you used last.

### Notes format as you type

A note opens to read. Choose **Edit this note**, and `# ` becomes a heading, `- ` a list, `[ ] ` a tick box, and `**dusk**` turns bold. It saves as you type.

- **Type straight into tables.** Tab goes to the next cell, and Tab in the last one starts a new row. When you stop editing, the cells show as a plain list for now.
- **Link to other notes.** `[[` offers their names. Click a link to open its note. A name with no note yet is paler. Web links open in your browser.

### It notices the names

![A chapter with the words Gull Rock marked, and a comment from the librarian beside it with a link to the Gull Rock page](docs/readme/librarian.png)

Write "Gull Rock" in a chapter. If you have a page about Gull Rock, the librarian leaves a comment in the margin with a link to it. It matches titles and other names by their letters, so no AI is involved and nothing leaves your computer. If one page comes up too often, choose **Plugins > Stop Flagging This Page**. Ctrl+Shift+M hides every comment.

### Your words stay yours

<img src="docs/readme/suggestions.png" width="408" alt="A page about the harbour with two suggestions. Timber is struck out and stone, with twelve iron rings, is added. Below are cards with Accept and Decline.">

A change to something you wrote arrives as a suggestion with Accept and Decline. Until you accept it, your sentence stands. Comments you add are kept in files of their own, apart from your text.

### Keep writing without a connection

On one computer you never need a connection, because your library is a folder on it. If you write on several, a server of your own can keep them in step. Each computer has a full copy, so when the server is out of reach you can still write chapters, and edit, rename and make notes. Your changes go up when it is back.

![A chapter with one paragraph marked. A panel says that the chapter was changed on another device too, and that your paragraphs are in it as suggestions.](docs/readme/sync.png)

If you change one chapter on two computers while they are apart, changes to different paragraphs are joined. Where both changed the same paragraph, one version stays and the other becomes a suggestion for you to accept or reject.

A small mark at the foot of the window says whether your words have reached the server. Click it to see what is waiting, and to read any version that couldn't be joined and was kept aside.

### Your books and notes on your phone

![Three phone screens: a cell of the ferry timetable being typed in, a search for the word tide with results from several notes, and Quick note with a thought typed in](docs/readme/phone-today.png)

The same server opens your books and notes in your phone's browser. Read a note, follow its links and write in it. **Search** looks through every note and book, and you can accept or decline the librarian's suggestions. **Quick note** is a page of its own for a thought or a tick list, saved to your inbox.

Your books and notes need a connection to open. If it drops while you write, your words wait in the browser and go up when it is back.

[The phone guide](docs/guides/phone-browser.md) sets up the server on Windows 11, step by step. The server has no password, so the guide keeps it inside your own private network. These pages have been tested in a browser set up like a phone, not yet on a real one.

### And the rest

- **Follow a link.** Ctrl+click a `[[link]]` in a chapter and its page opens beside the book. Rename a page and the links to it follow.
- **Search everything.** One box looks through every book and every page.
- **See who wrote what.** With [git](https://git-scm.com) installed, Neohoard can save your library's history whenever you pause. It then shows who last changed the paragraph you are in, you or the librarian.
- **Bring your old notes.** Import the Markdown files you pick, and each becomes a page.
- **Turn a page into a book.** A long page in your `writing` folder can be copied into a new book. You choose which headings start a chapter, and the page stays as it is.
- **Chase a change through your notes.** Ripple lists the other pages a change may affect, and proposes edits for you to apply, reject or leave for later. This one needs an AI agent of your own to do the reading.
- **Plain files.** Books and notes are web pages in a folder. Any browser can open them.

You also get [all of NEO](docs/neo-readme.md): the bookshelf, outline cards, Darlings, screenplays, word goals, and export to EPUB, Word and PDF.

## Coming next

![A film of the notes screen. A new note is made by typing its name. A hash and a space turn into a heading, a dash into a list, stars into bold and square brackets into a tick box, while the outline beside the note fills in. A square bracket and four letters link to the note called Bell signals, and the link is given other words. A link to a note nobody has written is paler, and its name joins a list at the side. Another note is then found by its old name, and times are typed into its table.](docs/readme/notes.gif)

*The finished notes screen, as a working mock. In the app today a note opens to read first, and the quick ways to link and to find a note are still being built.*

The pictures below come from the mock too.

![A chapter on the left and the book's hub on the right, with the book's stage, word goal and submission, and a table of its pieces with the draft status of each](docs/readme/book-hub.png)

**A hub for each book.** Its stage, word goal, submissions and every piece that belongs to it, open beside the chapter. Change a draft status in the table and the piece's own note changes with it.

![A note with links to the harbour and the boy. A link to the drowned bell, which has no note, is paler and dashed, and the name is in a list called Not written yet. Below, a square bracket and the word bell open a list of notes to link to.](docs/readme/links.png)

**Links as fast as you type.** One `[` and a few letters find the note. Enter links it, or `|` lets you choose the words it shows. You can link to a note you haven't written: the link stays paler, and the name waits in a list until you write it. Links to web pages work the same way.

- **Two keys to anywhere.** Ctrl+O goes to any note or book, Ctrl+P runs any command, and you can set your own keys.
- **More beside each note:** its properties, an outline and a list of what links here.

## Added lately

- 27 December 2026: Turn a long page into a book with chapters.
- 27 December 2026: A notes screen of its own, and notes in a column beside the book.
- 27 December 2026: Type in tables, and add or remove rows and columns.
- 27 December 2026: Your books, notes and search in a phone's browser, and Quick note.
- 27 December 2026: Changes made on two computers are joined, and a mark shows what has reached your server.

## Try it

If you already write in NEO, do this first: close it, and copy your library folder somewhere safe. It is `Documents/NEO Library` unless you moved it. Neohoard copies NEO's settings the first time it opens, then uses that same library. Don't have both open at once.

There is no installer yet, so you run it from the source. You need [Node.js](https://nodejs.org) 22.18 or newer.

```
git clone https://github.com/snailuj/neo-novel-editor.git
cd neo-novel-editor
npm install
npm start
```

When Neohoard opens, it asks for the address of a library server. Choose **Not now**: it works without one, and your library stays on your computer. It asks again each time you open it.

Make a new book to play with, then look in the **Plugins** menu.

There is no phone app yet either, only the pages for a phone's browser. The NEO Pocket file under Releases here is an old build of NEO's own phone app, not Neohoard.

## Thanks and licence

NEO is by [Hugh Howey](https://github.com/hughhowey), and [his own introduction to it](docs/neo-readme.md) is worth reading. Neohoard and NEO are both under the [MIT licence](LICENSE).
