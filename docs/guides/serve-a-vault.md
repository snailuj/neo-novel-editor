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

The server's own names are served without being listed: `library.json`, the `book-*` folders, `.neo`, `Conflicts` and `Unsaved`. In `.neo`, a page's marks (`.neo/marks/<page>.json`) and details (`.neo/pages/<page>.json`) are served only where the page itself is. The server still commits them all.

The list decides which folders reach your devices. It is not a wall for privacy: the files in `.neo` that mix pages, `.neo/ripple`, `.neo/companion.json`, `.neo/pages/renames.json`, `.neo/manifest.jsonl` and `.neo/changes.jsonl`, are served whole, since syncing and Ripple need them. They can still quote or name a page of a folder that was served before.

The server refuses to start when the list is empty, or holds a path below the top, a name starting with `.` or `_`, `Backups`, `Exports`, `node_modules`, one of its own names, or two names that differ only by case.

Spell each name exactly as the clone does. The server also refuses to start when the top of the clone holds a served name in another spelling, such as `Lore` for `lore` or `Book-1` for a book: a disk that ignores case takes the two for one file, and a note could be overwritten. The message names both spellings. Rename the one in the clone, or change the list. If a pull brings such a name in place of the listed one while the server runs, new files under the listed one are refused (409 `case_clash`). A listed name that is missing, or is a file where a folder was meant, is only logged as a warning.

## What is never served

A device's file requests cannot read, write, move or delete anything outside the list, and get `not_served` (403) if they try. The change feed names no file outside the list. The server never commits it either, but for [hoard's log line](#hoards-log-and-check). Names are matched with their exact case.

No request goes through a symbolic link, wherever it leads, be it to a page in the next folder. This holds with `--library` too:

- A path that is a link, or goes through one, is refused with `not_served` (403), below a listed folder as well. It is not in the change feed or in the list of pages, so a page whose place a link takes is gone from the devices, and its marks and details with it.
- The clone still keeps the link. A link inside a served folder is committed and pulled as a link, never as what it leads to. A listed name that is itself a link is left out of commits, with a warning in the log.
- While `.neo` is a link or holds one, every librarian command is refused (409 `linked`). The message names the link. Put a plain file or folder in its place and ask again.
- The clone, or the library folder itself, may be reached by a link when the server starts. If a link takes the library folder's place later, every request is refused (503 `library_moved`) until you put the folder back or start the server again.

On Windows a junction is a link too, and the rules above hold for it. Git differs there in two ways:

- Git cannot keep a junction and takes it for a folder. The server leaves a junction, and all it leads to, out of commits, with a warning in the log.
- Unless `core.symlinks` is on, git writes a link from the remote as a small file that holds the link's target. The server serves that file as it is and follows nothing.

To serve pages that a link leads to, put the pages themselves in the served folder.

The librarian's commands take a page outside the list for one that is not there. They do not list it, read it, link to it, mark it or write it, and renaming a page leaves links in unlisted files as they are. A command that names such a page gets the same answer as for a missing page, or is refused (409 `refused`, and `not_served` for `git.blame` and `git.credit`). Ripple's waiting work on such a page, or on a card that would change one, stays in its log, unlisted and undecided, until the page is served again. Ripple's cards name their target by its title. So under a list it also leaves out a card whose target it cannot find among the served pages, or whose words that page no longer has. Import List leaves out a page bound for a tree that is not listed and says why.

Import List reads new pages from the old vault (`--old-vault`) only, and follows no link there. A page of the clone is left out with a reason: it is in the library already, or the server does not serve it. That holds too when the clone lies inside the old vault. The server does not look for hoard's manifest, so it does not say that a page is in hoard already, as the app on your own disk does.

`/v1/hoard/projects` answers while `projects` is listed, and is refused (403 `not_served`) otherwise.

Git still keeps the whole clone up to date, so a pull changes unlisted files on disk. What happens to one that somebody changed on the server's own disk is told [below](#do-not-edit-other-files-in-the-servers-clone).

A pull that would write or delete a file beyond a link is not made, outside the list too, and the clone stays as it was. `/v1/state` names a link in a served folder, and the log names every one. Take the link away and the next pull goes ahead. A link that git itself keeps does not stop a pull.

## When both sides changed a page

When GitHub and the server both changed the same lines of a served page, the server's lines stay in the page. GitHub's version is saved whole in `Conflicts/`, under the page's own path with the commit in its name. `Conflicts/` is always served, whatever the list says, so every device gets these copies. It may hold copies of pages from a folder you take off the list later: they stay, and are served, until you delete them.

A clash in a file outside the list, or in the marks or details of a page outside it, does not stop the sync. The server's version stays in the file, whole. GitHub's is saved whole in `_conflicts/` at the top of the clone, as `_conflicts/_tasks/today.md (from GitHub 1a2b3c4).clash` for `_tasks/today.md`. Each clash gets a copy of its own. A list takes no name that starts with `_`, so no device ever gets these copies, and the ending keeps other programs from reading one as a note or running it. They are in the history, so your other clones get them too. While any are left, a page named `Conflicts/Copies waiting in the clone.html` tells every device how many, and names none. In another clone, open a copy in a text editor, since Obsidian does not show them. Take from it what you want, delete it, commit and push. The server takes the page away with the last copy. If you write in that page it is yours, and the server leaves it as it is. When one side deleted such a file and the other changed it, the changed version stays and there is no copy. `/v1/state` gives the number of such files and the log names them and their copies.

A page can also be changed on a device while another clone moves it to a folder outside the list and changes the same lines. The file then stays in its new place as the other clone left it. The page as the device had it goes to `Conflicts/`, as `Conflicts/lore/Tide (moved on GitHub 1a2b3c4).html`, so its words stay on your devices.

A page renamed on a device, and renamed otherwise in another clone before the next sync, keeps the name the device gave it. Lines that each side added are joined in it. Any other change on GitHub leaves the server's version as it is, whole, and GitHub's goes to `Conflicts/`, also whole, under the name it had there. Links that the other clone pointed at its own name for the page then lead nowhere. If the other clone moved the page to a folder outside the list instead, the page leaves your devices, and a version changed on a device goes to `Conflicts/` as above. Git tells a renamed page by how alike the two files are. So a new page made from the same form as one just deleted can be taken for that one, renamed. The two then meet like this too: one stays, the other is in `Conflicts/`, and no words are lost.

A few clashes still need a merge by hand in the clone, and until then the state is `conflict` and nothing is pulled or pushed. They are a file in the place of a folder, a served file that is a link, and a git repository inside the clone.

## Hoard's log and check

When the clone keeps hoard's log (`_meta/LOG.md` or `_meta/log.d/`), each librarian commit also holds one new file in `_meta/log.d/`, though `_meta` is not on the list. It is pulled and pushed like the rest, and no device can see, read or change it. If that folder is reached by a link, no line is written and the log warns at the start.

When the clone holds hoard's tools, their commit check judges each librarian commit before it is made. A refused edit leaves the page, the index and the rest of the clone as they were. What you have changed or staged outside the list stays as it is, staged or not, and is in none of these commits.

That check needs a full clone, not a shallow one, and refuses a librarian commit under any identity but the one the vault's own rules name. Start the server on a full clone, with that identity as `--librarian`.

## What git leaves out

A new note in a listed folder is saved but never committed when the clone's `.gitignore` names it. It reaches your devices and not the history. A note git already tracks is committed as usual, and renaming it as a page commits it, its marks and its details under the new name. A device that moves the file itself to an ignored place commits only its removal, so other clones lose the note. A folder that holds a git repository of its own is left out too, with a warning in the log, unless git already tracks files in it: then it is committed like any other folder. Also left out, with a warning, is a new file whose name is not UTF-8 text, until you rename it. So is a file the server may not read, or a tracked file with a pipe in its place, until you put that right; a device keeps the copy it has of an unreadable file. While a tracked file is left out like this, nothing is pulled from the remote or pushed to it, and `/v1/state` names the file.

Files in a folder named `Exports` or `Backups` at any depth of a listed folder, and files named `*.bak`, `*.tmp` or `_catalog.txt`, are saved but never committed, even if no `.gitignore` names them.

## Editing the server's copy by hand

You can edit a listed file on the server's own disk. The server finds the change at its next sync, or when a device reads or saves that file, whichever comes first. The devices then get your version, and the history holds it as the author's. A device that saves over an older version is refused, so your edit is not replaced. With the sync off, or in a clone with no `origin`, a changed file is found only when a device asks for it, or at a restart.

### Do not edit other files in the server's clone

Edit files outside the list in another clone, and let git bring them to the server. The server neither looks at such a file on its own disk nor commits it. If somebody changes one there all the same:

- While the change is not committed, the server leaves it alone, staged or not, and the sync goes on. The log warns of it, since it is on that disk alone. At its start the server also looks for files that git does not track. One can be a page that a device saved just before the server stopped, if you took its folder off the list before the next start. A pull that would change the same file is not made. The state is then `error`, and nothing is pushed either, until you commit or revert the change by hand.
- A new file that git does not track stops a pull that would put a file in the same place. `/v1/state` gives the reason and the number of such files, and the log names them. Move the file, delete it or commit it.
- Once it is committed, the next sync pushes it. If GitHub's version of the file has changed too, the server's stays and GitHub's goes to `_conflicts/`, as told [above](#when-both-sides-changed-a-page).
- While a merge or a rebase by hand is in progress in the clone, the server commits, pulls and pushes nothing. `/v1/state` says so until you finish it or abort it.

[The librarian's commands](librarian-commands.md) write straight to the disk too, and their changes would go into the history as the author's, so run them on another clone.

## What the server tells of other files

Hoard's `lint`, `verify`, `quotes` and commit check read the whole clone, since their rules need it. A device gets one line for each finding about a served file: its path, its line and what the rule says, without the names and passages hoard adds. The findings about other files are only counted, in `others` for the three tools. All that a tool printed is in the server's log, so keep the log as private as the clone.

The sync works the same way. When a file outside the list stops a pull, by a change, a link or a program that holds it open, `/v1/state` gives the number of such files and the log names them. When git fails, the device is told which command failed and the log has git's own words. A device is told a file by its path in the library, not where the clone is on the server's disk.

## Gaps so far

- The server looks for links just before it touches a file. If you, or a program other than the server, put a link in the clone in the instant between, one request can go through it. The server's own pulls cannot do this to a device's read, save, move or delete, which wait for the pull to end. A librarian command reads pages without waiting. The two that open a page or say who wrote its lines look for a link again afterwards, and tell nothing if one has come. The others, such as the list of pages or Ripple's, do not look again, so there it can.
- A hard link is not a symbolic link. The server cannot tell it from an ordinary file and serves it.
- On Windows git writes through a junction. The server looks for links just before a pull and makes no pull that would go through one, but a junction made in the instant between is not seen. A pull you run by hand in the clone has no such check.
- On Windows without `core.symlinks`, a page written over a file that git keeps as a link goes into the history as that link's target, and another clone gets a broken link. Delete the link from the history in one commit, then add the page in the next.
- Git writes over a file that `.gitignore` names, without a word, when a pull brings a file of the same name. That holds for a listed note that is saved and never committed too, and with one library folder as well.
- When the clone's top holds a name that differs from a listed one only by case, the refusal says so (409 `case_clash`).

## When the list changes

Restart the server with the new list. It starts a new epoch, so every device reads the library again from the start. Nothing is deleted, on the server or on a device, when a name comes off the list.

A device that asks again for something the server did before the list changed is not given the kept answer, which could quote a page that is no longer served. The server does not do it a second time either, since that could undo what came after. It answers 409 `outcome_unknown`. The app then takes the server's copy of what a librarian's command changed and keeps its own in `.neo-sync/clashes/`. What you typed in a page yourself is sent as a saved page, as ever. A command that was refused then is refused again, without the details. A long command, such as a Ripple run, shows as failed with the same code. Put the old list back and the answers it still keeps are there again.

An older version of the server did not record what its saved state was made from. When you upgrade, start the new version once with the old `--library` name before you change that name. Skip this, and the devices may be told that every old note was deleted. After that first start, changing `--library` starts a new epoch as well.

## A library in one folder

For a library kept in one folder of a repository, keep using `--library` (default `library`). Giving both `--library` and `--folders` is an error.

Nothing outside that folder is served. The rules above for links, for Import List and for what is told of other files are the same. The project pages at `/v1/hoard/projects` are refused, as `projects/` lies outside the library folder. To serve them, use `--folders`.
