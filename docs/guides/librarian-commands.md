# The librarian's commands

`npm run librarian -- COMMAND --vault DIR` works on a library of notes in a git repository. It uses no model. Add `--scheme FILE` to give your own vocabulary of properties. Exit codes: 0 clean, 1 findings, 2 a usage error or a refusal, 3 an error.

No command commits. Those that write leave the changes for you to look at.

The commands write files straight to the disk. Use them on a notes vault, not on the `library/` folder of a running server (`server/`): the server takes a file changed around it for the writer's own work, so the librarian's lines would go into the history as the writer's.

## Status tables

A page can hold a table that lists other notes by their properties, between two `hoard-table` comments.

- `tables` fills every table. A cell you typed in goes into the note it is about. Where the cell and the note both changed, the table says so and neither is lost.
- `tables --check` writes nothing and says which tables are out of date.

A run never removes something you typed inside a table. It leaves the table alone and names the line.

## Links

- `relink` lists links whose page has moved or been renamed.
- `relink --apply` repairs them. The words of a link stay.
- `--map OLD=NEW` leads links to a new name. `--map-pipe OLD=NEW` does so and keeps the old words. `--map-file FILE` reads `OLD -> NEW` lines.
- `--scope librarian` or `--scope author` limits it to one writer's lines.

## Ripple without the app

`npm run ripple -- COMMAND --vault DIR` finds what needs a judge and reads the judge's answers, for a job on a clock. It changes no page and commits nothing. Each proposal waits in the app's Ripple window for you.

- `scan` lists the notes that name a page they do not link, where that page was made after the note was last rippled. It uses no model.
- `scan --ask` writes a packet for each of them. `--limit N` stops after N; the rest are found again next time.
- `run --librarian EMAIL` does what Run Ripple does: it writes a packet for each page changed since the last run and reads the answers that have come in. EMAIL is the librarian's address in git.
- `status` lists the packets that wait, with the file each answer goes in.

A word that three or more notes write in small letters counts as a name only where you chose its capital, so "frost" in a sentence is not the page Frost.

`.neo/ripple/seen.jsonl` names the notes rippled before Neo kept its own log, and the ones to leave alone, one on a line: `{"page": "sources/Letter.html", "at": "2026-01-20T00:00:00Z"}` or `{"page": "sources/Memo.html", "skip": true}`.

The library needs its whole history, because the age of a page comes from git. A shallow clone is refused.

## The inbox

- `inbox status` says which notes are ready, settling or kept.
- `inbox decide --path P --decision keep --reason WHY` leaves a note where it is for good. `defer` leaves it until it changes. `clear` takes the decision back.
- `inbox file --path P --dest D --fields JSON` files a note: it moves it, writes its new properties, keeps the old ones, and records where it came from. `--fix-links` also changes the links that lead to it. `--dry-run` shows the page and writes nothing.
- `ambient tick` writes a work order of what is ready, for whoever files next.

A commit that converted a note to HTML is not counted as an edit of it: its clock, its authors and its `created` date go on from the Markdown file.

A filing that is cut short is finished by running the same command again.

## Records and properties

- `record`, `retire` and `move` write the list of where each note came from. `verify` checks it against the files.
- `setkey PATH KEY VALUE` sets one property of an HTML note. `--append` adds to a list.

## Tasks

Two web-page notes hold the tasks: `projects/Task Backlog.html` (open) and `projects/Tasks Done.html` (done and retired). `--tasks` and `--tasks-done` name others. A task is one line, a checkbox, its words and a tail in `<code>`: roles, `#tags`, dates and an ID of five characters. A `<code>` at the end with no date, `#tag` or `from:` is a tail only when its ID has a digit, as every new one does; otherwise it is words, as `git stash` is. IDs from before that rule that have no digit go in the scheme file's `oldTaskIds`, a list of strings.

- `tasks add WORDS [--role R] [--tag T] [--due D] [--planned D] [--from SLUG] [--on D]` writes a line under New and prints its ID. An open task of the same words is not added twice. A role starts with a letter, and a `--from` slug is a-z, 0-9 and `-`.
- `tasks done WHICH... [--on D]` ticks and dates. `WHICH` is an ID, or words that one open task holds all of; a quoted phrase is one name. Words that are the whole of a task's mean that task only, even when it is done already. `--all` also ticks the open sub-tasks of a parent.
- `tasks undo ID` opens a task again, and brings a filed or retired one back under New.
- `tasks set ID... [--due D|none] [--planned D|none] [--role R|none] [--heading H]` changes the tail, or moves the task and all under it.
- `tasks retire ID... [--on D]` moves a task and all under it to Retired.
- `tasks file` moves every finished main task to Done, newest first.
- `tasks list` prints the open tasks, one a line, or nothing when there is none. Filters combine: `--added D`, `--due-by D`, `--overdue`, `--planned-before D`, `--heading H`, `--role R`, `--done-since D`. `--oldest N` and `--limit N` cut the list. `--headings` counts the open tasks under each heading.

A date `D` is `YYYY-MM-DD`, `today` or `yesterday`. The day is New Zealand's unless `--zone` names another. `--json` gives every answer for a program to read.

One task command works on a library at a time, and another waits up to a minute for it. A command never writes over a save it has not read: where a file changed under it, it reads again and starts over. After five tries, or a minute's wait, it says why and exits 3.

A task typed with no ID gets one from the first command that changes anything; a listing already shows it. A copied line gets an ID of its own. A command that cannot read the lines near what it must change writes nothing. A move between the two notes that stops part way is finished by the next command. A task unticked in Tasks Done is open again: a listing shows it, and the next command that writes puts it back under New. One with a retired date, or under one, stays.

A `<code>` word of five letters or digits at the end of a line reads as a tail. Write such a word elsewhere in the line.

The words of the tasks and their notes are the writer's, so `lint` does not judge their prose, and Ripple leaves both notes alone. Headings and opening prose in the two notes are checked as on any page.

### Sweeping `#todo` tags

Type a bare `#todo` in a note or a book while you write. `tasks sweep` makes a task of each, under New, dated today and marked `from:` the note's or the book's name. `--dry-run` writes nothing. `--only PATH` takes one file or folder. `--json`, `--zone`, `--tasks` and `--tasks-done` work as above.

- A tag in a line with other words gives those words. In a paragraph of more than 120 letters it gives the sentence that holds the tag.
- A tag that starts or ends a heading or a paragraph standing straight before a list, or stands alone there, gives each unticked item of the list, with sub-items as sub-tasks.
- A ticked item is not swept. Nor is a tag in code, a comment, an attribute, an address, a page's head or a suggestion still waiting. `#todo/x` and `#todos` are other words.
- It reads the notes in inbox, lore, projects, sources, writing and `INDEX.html`, and the chapters, notes and outline of every `book-*` folder. It passes by the two task notes, `Conflicts`, `Unsaved`, `templates`, `Backups`, `Exports` and names that start with `_` or a dot.

Each swept tag then gets a card that takes it out: a typed suggestion in a web-page note, a comment card in a chapter. Accept it to remove the tag, or decline it to keep the tag. A tag that fills its paragraph takes the paragraph with it. A Markdown note, a book's notes and outline, and a tag that a card would cut out of formatting or a link get no card: the task is made and the line says why.

Run it as often as you like. A task is known by its `from:` and its words, so the same tag is not added again, done or retired. Change the words and it is a new task; a typed `[[link]]` that the librarian has since made is the same words. A task says `card:owed` between its writing and its card's; a run that stopped there is finished by the next one. `tasks list` does not show it.

## Checks

`lint`, `dangling`, `quotes`, `verify`, `duplicates` and `check` only report.

In a git repository, `lint --librarian EMAIL` reads `git blame` and does not apply the dash, wrapping and inline field rules to lines the author committed. `quotes --librarian EMAIL` reads it to check a page that quotes itself: the quoted words must stand on one of the author's lines. Without the option, only `> [!human]` marks protect the author's lines.
