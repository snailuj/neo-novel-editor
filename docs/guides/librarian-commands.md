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

In a git repository, `lint --librarian EMAIL` reads `git blame` and does not apply the dash, wrapping and inline field rules to lines the author committed. `quotes --librarian EMAIL` reads it to check a page that quotes itself: the quoted words must stand on one of the author's lines. Without the option, only `> [!human]` marks protect the author's lines.
