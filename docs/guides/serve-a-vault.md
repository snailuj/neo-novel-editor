# Serve a notes vault

The server can serve named folders and files at the top of a git clone, in place of one library folder. Use this when the whole clone is a notes vault and some of it must stay private to git.

```
node server/main.ts --repo ~/vault --state ~/.local/state/neo-server \
  --librarian "Name <email>" \
  --folders inbox,lore,projects,sources,writing,INDEX.html
```

`NEO_SERVER_FOLDERS` does the same as the flag. `--repo` must be the top of the clone. A sparse checkout is not supported with `--folders`: the clone must have all its files on disk.

## What to list

Separate names with commas. A name with a dot in it is a file, any other name is a folder. Only names at the top of the clone can be listed.

The server's own names are served without being listed: `library.json`, the `book-*` folders, `.neo`, `Conflicts` and `Unsaved`.

The server refuses to start when the list is empty, or holds a path below the top, a name starting with `.` or `_`, `Backups`, `Exports`, `node_modules`, one of its own names, or two names that differ only by case.

Spell each name exactly as the clone does. The server also refuses to start when the top of the clone holds a served name in another spelling, such as `Lore` for `lore` or `Book-1` for a book: a disk that ignores case takes the two for one file, and a note could be overwritten. The message names both spellings. Rename the one in the clone, or change the list. If a pull brings such a name in place of the listed one while the server runs, new files under the listed one are refused (409 `case_clash`). A listed name that is missing, or is a file where a folder was meant, is only logged as a warning.

## What is never served

A device's file requests cannot read, write, move or delete anything outside the list, and get `not_served` (403) if they try. The change feed never names what is outside the list. The server never commits it either, but for [hoard's log line](#hoards-log-and-check). Names are matched with their exact case.

What happens with a symbolic link in the clone:

- A device's request for a path that is a link, or goes through one, is refused, even below a listed folder.
- A listed name that is itself a link is left out of commits, with a warning in the log. A link further down is committed as a link, never as what it leads to.
- While `.neo` is a link or holds one, every librarian command is refused (409 `linked`). The message names the link. Put a plain file or folder in its place and ask again.

The librarian's commands take a page outside the list for one that is not there. They do not list it, read it, link to it, mark it or write it, and renaming a page leaves links in unlisted files as they are. A command that names such a page gets the same answer as for a missing page, or is refused (409 `refused`, and `not_served` for `git.blame` and `git.credit`). Ripple's waiting work on such a page stays in its log, unlisted, until the page is served again. Import List leaves out a page bound for a tree that is not listed and says why.

Git still keeps the whole clone up to date, so a pull changes unlisted files on disk. A changed tracked file outside the list blocks the pull until you commit or revert it by hand.

## Hoard's log and check

When the clone keeps hoard's log (`_meta/LOG.md` or `_meta/log.d/`), each librarian commit also holds one new file in `_meta/log.d/`, though `_meta` is not on the list. It is pulled and pushed like the rest, and no device can see, read or change it. If that folder is reached by a link, no line is written and the log warns at the start.

When the clone holds hoard's tools, their commit check judges each librarian commit before it is made. A refused edit leaves the page, the index and the rest of the clone as they were. What you have changed or staged outside the list stays as it is, staged or not, and is in none of these commits.

That check needs a full clone, not a shallow one, and refuses a librarian commit under any identity but the one the vault's own rules name. Start the server on a full clone, with that identity as `--librarian`.

## What git leaves out

A new note in a listed folder is saved but never committed when the clone's `.gitignore` names it. It reaches your devices and not the history. A note git already tracks is committed as usual, and renaming it as a page commits it, its marks and its details under the new name. A device that moves the file itself to an ignored place commits only its removal, so other clones lose the note. A folder that holds a git repository of its own is left out too, with a warning in the log, unless git already tracks files in it: then it is committed like any other folder. Also left out, with a warning, is a new file whose name is not UTF-8 text, until you rename it. So is a file the server may not read, or a tracked file with a pipe in its place, until you put that right; a device keeps the copy it has of an unreadable file. While a tracked file is left out like this, nothing is pulled from the remote or pushed to it, and `/v1/state` names the file.

Files in a folder named `Exports` or `Backups` at any depth of a listed folder, and files named `*.bak`, `*.tmp` or `_catalog.txt`, are saved but never committed, even if no `.gitignore` names them.

## Editing the server's copy by hand

You can edit a listed file on the server's own disk. The server finds the change at its next sync, or when a device reads or saves that file, whichever comes first. The devices then get your version, and the history holds it as the author's. A device that saves over an older version is refused, so your edit is not replaced. With the sync off, or in a clone with no `origin`, a changed file is found only when a device asks for it, or at a restart.

The server does not look at files outside the list, and a change to one is yours to commit.

[The librarian's commands](librarian-commands.md) write straight to the disk too, and their changes would go into the history as the author's, so run them on another clone.

## Gaps so far

Some hoard tools read the clone's disk directly and do not follow the list:

- `lint`, `verify` and `quotes` run over the whole clone, by design.
- Hoard's commit check can read the whole clone, by design. Its findings can name an unlisted file.
- `/v1/hoard/projects` reads `projects/` whether or not it is listed.

## When the list changes

Restart the server with the new list. It starts a new epoch, so every device reads the library again from the start. Nothing is deleted, on the server or on a device, when a name comes off the list.

An older version of the server did not record what its saved state was made from. When you upgrade, start the new version once with the old `--library` name before you change that name. Skip this, and the devices may be told that every old note was deleted. After that first start, changing `--library` starts a new epoch as well.

## A library in one folder

For a library kept in one folder of a repository, keep using `--library` (default `library`). Giving both `--library` and `--folders` is an error.
