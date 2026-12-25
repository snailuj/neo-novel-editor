# Serve a notes vault

The server can serve named folders and files at the top of a git clone, in place of one library folder. Use this when the whole clone is a notes vault and some of it must stay private to git.

```
node server/main.ts --repo ~/vault --state ~/.local/state/neo-server \
  --librarian "Name <email>" \
  --folders inbox,lore,projects,sources,writing,INDEX.html
```

`NEO_SERVER_FOLDERS` does the same as the flag. `--repo` must be the top of the clone.

## What to list

Separate names with commas. A name with a dot in it is a file, any other name is a folder. Only names at the top of the clone can be listed.

The server's own names are served without being listed: `library.json`, the `book-*` folders, `.neo`, `Conflicts` and `Unsaved`.

The server refuses to start when the list is empty, or holds a path below the top, a name starting with `.` or `_`, `Backups`, `Exports`, `node_modules`, one of its own names, or two names that differ only by case.

Spell each name exactly as the clone does. The server also refuses to start when the top of the clone holds a served name in another spelling, such as `Lore` for `lore` or `Book-1` for a book: a disk that ignores case takes the two for one file, and a note could be overwritten. The message names both spellings. Rename the one in the clone, or change the list. A listed name that is missing, or is a file where a folder was meant, is only logged as a warning.

## What is never served

A device's file requests cannot read, write, move or delete anything outside the list, and get `not_served` (403) if they try. The change feed never names what is outside the list and the server never commits it. Names are matched with their exact case.

What happens with a symbolic link in the clone:

- A device's request for a path that is a link, or goes through one, is refused, even below a listed folder.
- A listed name that is itself a link is left out of commits, with a warning in the log. A link further down is committed as a link, never as what it leads to.
- While `.neo` is a link or holds one, every librarian command is refused (409 `linked`). The message names the link. Put a plain file or folder in its place and ask again.

The librarian's commands take a page outside the list for one that is not there. They do not list it, read it, link to it, mark it or write it, and renaming a page leaves links in unlisted files as they are. A command that names such a page gets the same answer as for a missing page, or is refused (409 `refused`, and `not_served` for blame). Ripple's waiting work on such a page stays in its log, unlisted, until the page is served again. Import List leaves out a page bound for a tree that is not listed and says why.

Git still keeps the whole clone up to date, so a pull changes unlisted files on disk. A changed tracked file outside the list blocks the pull until you commit or revert it by hand.

## What git leaves out

A new note in a listed folder is saved but never committed when the clone's `.gitignore` names it. It reaches your devices and not the history. A note git already tracks is committed as usual. A folder with a git repository of its own inside is left out too, with a warning in the log.

## Editing the server's copy by hand

The server learns of a file changed on its own disk only at the next pull or restart. Until then a device's write to that file replaces your edit. [The librarian's commands](librarian-commands.md) write straight to the disk too, so run them on another clone.

## Gaps so far

Some hoard tools read the clone's disk directly and do not follow the list:

- `lint`, `verify` and `quotes` run over the whole clone, by design.
- `/v1/hoard/projects` reads `projects/` whether or not it is listed.

## When the list changes

Restart the server with the new list. It starts a new epoch, so every device reads the library again from the start. Nothing is deleted, on the server or on a device, when a name comes off the list.

An older version of the server did not record what its saved state was made from. When you upgrade, start the new version once with the old `--library` name before you change that name. Skip this, and the devices may be told that every old note was deleted. After that first start, changing `--library` starts a new epoch as well.

## A library in one folder

For a library kept in one folder of a repository, keep using `--library` (default `library`). Giving both `--library` and `--folders` is an error.
