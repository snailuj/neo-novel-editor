# Checks of the server on Windows

Four scripts that run the server on a throwaway clone and try to make it lose words. They use invented text only, need no network once installed, and write only in the temp folder. `common.ts` is shared and `package.json` marks the scripts as modules, so keep the files together. The folder can sit anywhere.

## Set up

In the root of the checkout, with Node 24 and git:

    npm ci --ignore-scripts
    npm run gen

Below, `<checkout>` is that root. Run the commands from this folder. Each script exits 0 when all is well, 1 when a rule is broken and 2 when `<checkout>` is missing. The last thing it prints on standard output is a JSON summary, on one line except for `case-rename.ts`. Its `failures` is empty when all is well.

## The four commands

| Command | Time on Linux, 4 cores |
|---|---|
| `node fuzz.ts <checkout> 0 50` | 33 s |
| `node scan.ts <checkout>` | 23 s |
| `node locked.ts <checkout>` | under 1 s, as it skips |
| `node case-rename.ts <checkout>` | 1 s |

No time on Windows has been measured. Starting git is slower there, and `fuzz.ts` and `scan.ts` start it often, so give the job 90 minutes. `locked.ts` runs 32 cases there, half of which hold a file for 2 s, so it takes at least 40 s and more for starting PowerShell 32 times.

## fuzz.ts

Random histories of saves, moves, deletes, edits by hand, git by hand, a second clone, sync cycles and restarts.

    node fuzz.ts <checkout> [first seed] [last seed, not run] [steps] [stop after minutes]

The defaults are 0, 50, 25 and 60. If the minutes run out, `seeds` shows how far it got, against `asked`.

- `failures` must be `{}`. A failure's first history is printed step by step on standard error, and its seed runs it again alone: `node fuzz.ts <checkout> 17 18`.
- `refusedAsInUse` counts what Windows refused because a file was open elsewhere. It is empty on Linux. On Windows a few are no fault. The rules on lost words still hold for those steps.
- `cycle ended conflict` in `steps` is normal: the second clone and the server changed the same page.

## scan.ts

5,000 files of 10 KB. It measures and has no limit of its own, so `failures` lists only a cycle or a save that did not succeed.

| Field | Meaning | Linux |
|---|---|---|
| `medianCycleMs` | a sync cycle with nothing to do, 5 runs | 782 |
| `savesAlone` | 100 saves with no cycle running | median 14, slowest 27 |
| `savesDuringCycles` | saves while 5 cycles run | median 13, slowest 181 |

## locked.ts

A save, a delete, a move or a cycle while PowerShell holds the page open, sharing it for reading (`Read`) or not at all (`None`), for 200 ms and 2 s. The holder leaves the page as it was, or writes a new text before it lets go.

It prints one JSON line per case, then the summary. Expected: 32 cases and `"failures":[]`. A 500 under `answered` is allowed while the page is held, and `again` then shows the same request once the page is free:

- `200` if the holder changed nothing.
- `412` if it wrote a new text, which must still be on the disk.

If the hold itself did not work, the case fails and says so. On Linux it prints `skipped` and exits 0. As root there, `node locked.ts <checkout> --imitate` makes the page immutable instead: 16 cases, 24 s.

## case-rename.ts

`wiki/a.html` is renamed to `wiki/A.html` by hand, and cycles follow. It reports under `seen`:

- what the disk holds, what clients are told and what git holds after each step
- what a read and a late save under the old name get
- what a client sees when a second clone then edits the page

`failures` must be `[]`. On Linux git and the clients both move to `wiki/A.html` after one cycle. On Windows git may keep `wiki/a.html`, which is worth reading in `gitHolds` but is no failure. It is a failure if clients are told of both names or of neither after the first cycle, or if the page's text is not under the name the disk shows.
