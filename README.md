# Neohoard

A word processor for novels that keeps your notes beside the book. A librarian reads each chapter when it saves, and tells you when you have named something you already have a page about.

Neohoard is built on [NEO](https://github.com/hughhowey/neo), Hugh Howey's free word processor for authors. The app still says NEO on screen.

> [!WARNING]
> **Neohoard is in alpha. Don't use it for real writing yet.** It has known faults that can lose words you have typed, and some of the fixes are still to come. Try it with a made-up book.

![A film of the notes screen. It opens on the notes changed last. A new note is made by typing its name. Two hashes and a space turn into a heading, a dash into a list, stars into bold and square brackets into a tick box. A square bracket and four letters link to the note called Bell signals, and the link is given other words. A link to a note nobody has written is paler, and a click on it starts that note. Ctrl+O and a few letters go to the Ferry timetable. A row is typed into a table, and Ctrl+P adds another row.](docs/readme/notes.gif)

*The app as it is today, with a made-up library.*

## Works today

### Your notes, beside the book or on their own

A note opens in a column beside your chapter, so you can check the ferry times without leaving the scene. Drag the edge to give either side more room.

![A chapter on the left and a note called Ferry timetable open beside it. A cell of the note's table is being typed in, and buttons under the table add and remove rows and columns.](docs/readme/beside.png)

Choose **Notes** at the top of the shelf to work on them with no book open. The ten you changed last are listed first, and **New note** starts one at once. Next time, Neohoard opens on the side you used last.

### A hub for each book

![A chapter on the left and a note called Low Water, the book's hub, on the right. It has the book's word goal, its stage and where it has been sent, and a table of five pieces. The draft status of one piece is open, with a list of statuses to pick from.](docs/readme/book-hub.png)

Give a book a hub, a note that holds what you know about the whole of it. It opens from the top of the **Pages** tab, beside the chapter, and shows the book's word goal.

The hub can list every piece that belongs to the book. Change a draft status in the list, and the piece's own note changes with it. [A librarian command](docs/guides/librarian-commands.md#status-tables) fills the list in.

### Notes format as you type

A note opens ready to type in. `## ` becomes a heading, `- ` a list, `[ ] ` a tick box, and `**dusk**` turns bold. It saves as you type.

- **Link as fast as you type.** One `[` and a few letters find the note. Enter links it, or `|` lets you choose the words it shows. Click a link to open its note. Web links open in your browser.
- **Type straight into tables.** Tab goes to the next cell, and Tab in the last one starts a new row.

### Link first, write later

You can link to a note you haven't written. The link stays paler until you do, and one click on it starts the note.

<img src="docs/readme/not-written.png" width="620" alt="A list called Not written yet, with three names. Ness's aunt and the drowned bell each have the sentence they come from and a button, Start this note. Tide table is under Probably a slip, with a button, Point to Tide tables.">

**Not written yet** gathers every name with no note, the most used first. A name that is a letter or two off a note you do have is set apart as a likely slip, and one press points it to the right note.

### See what a note is part of

![A note called Gull Rock. Its type, setting, draft status and tags are under the title, with the list of draft statuses open. On the right are the note's headings and the two notes that link to it, each with the sentence around the link.](docs/readme/properties.png)

A note's properties sit under its title, and you change them there. Beside it are its headings and every note that links to it, with the sentence around each link.

### Start from a template

Keep a note in a folder called `templates`, such as the questions you ask of every new character. Press Ctrl+P, choose **Insert a template**, and its text goes in where you are typing. An empty new note offers **Start from a template** too. Today's date and the note's title can fill themselves in.

### Any note or command, two keys away

Press Ctrl+O and type a few letters of a note or a book to open it. If there is no such note, the last line of the list makes one.

Press Ctrl+P, type a few letters of what you want, and press Enter. The list has every command in the app, with its key if it has one, so there is nothing to hunt for in the menus. A command that can't run just then is greyed, with the reason.

To give a command a key of your own, press Ctrl+Enter on it in the list, then the keys you want.

### It notices the names

![A chapter with the words Gull Rock marked, and a comment from the librarian beside it with a link to the Gull Rock page](docs/readme/librarian.png)

Write "Gull Rock" in a chapter. If you have a page about Gull Rock, the librarian leaves a comment in the margin with a link to it. It matches titles and other names by their letters, so no AI is involved and nothing leaves your computer. If one page comes up too often, choose **Plugins > Stop Flagging This Page**. Ctrl+Shift+M hides every comment.

### Your words stay yours

<img src="docs/readme/suggestions.png" width="408" alt="A page about the harbour with two suggestions. Timber is struck out and stone, with twelve iron rings, is added. Below are cards with Accept and Decline.">

A change to something you wrote arrives as a suggestion with Accept and Decline. Until you accept it, your sentence stands. Comments you add are kept in files of their own, apart from your text.

Each note says when it was last saved. If a save fails, the note says why and your words stay on the device. If the same place in a note was changed somewhere else, you see both texts and pick one.

### Keep writing without a connection

On one computer you never need a connection, because your library is a folder on it. If you write on several, a server of your own can keep them in step. Each computer has a full copy, so when the server is out of reach you can still write chapters, and edit, rename and make notes. Your changes go up when it is back.

![A chapter with one paragraph marked. A panel says that the chapter was changed on another device too, and that your paragraphs are in it as suggestions.](docs/readme/sync.png)

If you change one chapter on two computers while they are apart, changes to different paragraphs are joined. Where both changed the same paragraph, one version stays and the other becomes a suggestion for you to accept or reject.

A small mark at the foot of the window says whether your words have reached the server. Click it to see what is waiting, and to read any version that couldn't be joined and was kept aside.

### Your books and notes on your phone

![Three phone screens: a cell of the ferry timetable being typed in, a search for the word tide with results from several notes, and Quick note with a thought typed in](docs/readme/phone-today.png)

The same server opens your books and notes in your phone's browser. A note opens to read, and you can tick its boxes there. **Edit** lets you write in it. **Search** looks through every note and book, and you can accept or decline the librarian's suggestions. **Quick note** is a page of its own for a thought or a tick list, saved to your inbox. To link to a note there, type two brackets, `[[`, for now.

Your books and notes need a connection to open. If it drops while you write, your words wait in the browser and go up when it is back.

[The phone guide](docs/guides/phone-browser.md) sets up the server on Windows 11, step by step. The server lets in only the devices you add, asks your phone for a fingerprint, face or screen lock after a break, and stays inside your own private network. These pages have been tested in a browser set up like a phone, not yet on a real one.

### Talk or scribble, and get the text

Put a voice memo in a folder, and its words appear in a text file beside it. The listening happens on your own computer, and no recording leaves it. You can turn on photos of handwriting too. Claude reads those, so **each photo is sent to Anthropic**, and a word it wasn't sure of is followed by [?].

This is a separate program that you set up yourself, and [its guide](docs/guides/transcribe.md) has the steps. With your own server running, a page called **Waiting texts** shows each text beside its recording or photo. Nothing becomes a note until you choose Keep.

### And the rest

- **Follow a link.** Ctrl+click a `[[link]]` in a chapter and its page opens beside the book. Rename a page and the links to it follow.
- **Search everything.** One box looks through every book and every page. Properties work too: `status:revising` finds the notes you are revising, and `tag:sea` the ones with that tag. Type a property's name and a colon, and a list offers its values, with how many notes have each.
- **Browse by tag.** **Tags** lists every tag in your notes' properties, with the number of notes. Press one to see them.
- **Collect your to-dos.** Write `#todo` in a note or a chapter as you work. [A librarian command](docs/guides/librarian-commands.md#sweeping-todo-tags) gathers them into one task list, and offers to take each tag out of your text.
- **See who wrote what.** With [git](https://git-scm.com) installed, Neohoard can save your library's history whenever you pause. It then shows who last changed the paragraph you are in, you or the librarian.
- **Bring your old notes.** Import the Markdown files you pick, and each becomes a page.
- **Turn a page into a book.** A long page in your `writing` folder can be copied into a new book. You choose which headings start a chapter, and the page stays as it is.
- **Chase a change through your notes.** Ripple lists the other pages a change may affect, and proposes edits for you to apply, reject or leave for later. This one needs an AI agent of your own to do the reading.
- **Plain files.** Books and notes are web pages in a folder. Any browser can open them.

You also get [all of NEO](docs/neo-readme.md): the bookshelf, outline cards, Darlings, screenplays, word goals, and export to EPUB, Word and PDF.

## Coming next

- **Links on your phone.** One `[` will open the list of notes there too.
- **Buttons where your thumb is.** A bar at the foot of the phone page for undo, moving a paragraph, indenting and tick boxes.

## Added lately

- 2 January 2027: Templates, a list of tags, and to-dos gathered from your notes and chapters.
- 28 December 2026: A hub for each book, with the draft status of every piece.
- 28 December 2026: Ctrl+O goes to any note or book, and the notes you changed last are listed first.
- 28 December 2026: Each note says whether your words are saved.
- 28 December 2026: Voice memos and photos of handwriting become text.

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
