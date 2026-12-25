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

The server's own names are served without being listed: `library.json`, the `book-*` folders, `.neo` and `Unsaved`.

The server refuses to start when the list is empty, or holds a path below the top, a name starting with `.` or `_`, `Backups`, `Exports`, `node_modules`, one of its own names, or two names that differ only by case.

## What is never served

A device's file requests cannot read, write, move or delete anything outside the list, and get `not_served` (403) if they try. A librarian command that creates a page outside the list is refused the same way. The change feed never names what is outside the list and the server never commits it. Names are matched with their exact case. A path that goes through a symbolic link is refused, even below a listed folder.

Git still keeps the whole clone up to date, so a pull changes unlisted files on disk. An unlisted tracked file with uncommitted changes blocks the pull until you commit or revert it by hand.

## Gaps so far

Some librarian and hoard tools read the clone's disk directly and do not yet follow the list:

- The page commands read `wiki`, `lore`, `projects`, `sources`, `writing` and `inbox` whether or not they are listed.
- Renaming a page looks for links in every folder of the clone. It stops part way when an unlisted `.html` file links to the page.
- The hoard project routes read `projects`, and `lint`, `verify` and `quotes` run over the whole clone.

## When the list changes

Restart the server with the new list. It starts a new epoch, so every device reads the library again from the start. Nothing is deleted, on the server or on a device, when a name comes off the list. Changing the name given to `--library` does the same.

## A library in one folder

For a library kept in one folder of a repository, keep using `--library` (default `library`). Giving both `--library` and `--folders` is an error.
