# Seeds that show the review's word-losing bugs on the old heads

Heads of PRs 36 to 43 as they stood on branch `claude/project-thread-do5a18`, found by `node scripts/sync-fuzz.mjs --from 1 --count 500`. Run one again with `node scripts/sync-fuzz.mjs --seed N --verbose`. Each seed's steps are in `old-heads/N.txt`. A step names the words it added. A seed replays the same steps only while the harness is unchanged.

| Target | PR | Seed | Violation class | What happens |
|---|---|---|---|---|
| T1 | 38 | 253 | Lost-Words | Steps 4-5: both devices append to the same `<div>` offline; the server merge keeps A's and B's three words are gone. |
| T2 | 38 | 202 | Doubled-Words | A paragraph B wrote (step 13) reaches A, A crashes before saving its index (step 17), and by the settle at step 36 the server holds it twice. |
| T3 | 39 | 4 | Lost-Marks | Steps 5-6: the server is between reading and writing the sidecar for B's `marks.add` when A sends that sidecar; A's mark never reaches the server. |
| T4 | 42 | 402 | Doubled-Marks | Step 8: the server answers B's `marks.add` after the client gave up; the op is queued and sent again, and the mark stands twice. |
| T4 | 42 | 35 | Reply-On-Wrong-Mark | Steps 7-11: A marks and replies offline while B marks the same chapter; on sending, the reply lands on B's mark. |
| T5 | 41 | 414 | Lost-Words | Step 5: B's stale send is held, B's file is written from outside NEO, and the merged reply replaces the file with the new words in it. |
| T6 | 36 | 461 | Lost-Words | Steps 9-13: the server accepts A's words while a rebase is stuck, and the person's abort removes them. |
| not targeted | - | 237 | Lost-Words | Steps 9-12: B's file holds a change the journal lacks, then a mark op takes the offline path; `writeHeld` counts the file as the op's own and the server copy replaces it. |

## Not every violation of a class is the target's

- `Lost-Words` also comes from T1, T5, T6 and the `writeHeld` row, so read the step that wrote the word.
- `Diverged` appeared only in histories with a stuck rebase: after the abort the server still lists the versions written while stuck.
