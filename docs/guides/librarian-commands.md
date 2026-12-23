# The librarian's commands

`npm run librarian -- COMMAND --vault DIR` works on a library of notes in a git repository. It uses no model. Add `--scheme FILE` to give your own vocabulary of properties. Exit codes: 0 clean, 1 findings, 2 a usage error or a refusal, 3 an error.

No command commits. Those that write leave the changes for you to look at.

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

## Checks

`lint`, `dangling`, `quotes`, `verify`, `duplicates` and `check` only report.

In a git repository, `lint --librarian EMAIL` reads `git blame` and does not apply the dash, wrapping and inline field rules to lines the author committed. Without it, only `> [!human]` marks protect the author's lines.
