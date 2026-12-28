# Drop in a recording or a photo, get its text

Scribe watches one folder. When you put a recording in it, scribe writes the words to a text file beside the recording. [whisper.cpp](https://github.com/ggml-org/whisper.cpp) does the transcribing on your own computer, and no recording is sent anywhere.

It does the same for [photos of handwriting](#photos-of-handwriting) if you ask it to. Those are read by Claude, so **each photo is sent to Anthropic**.

It has been run on Windows 11 with whisper.cpp on a graphics card and the large-v3-turbo model, over 15 voice memos, and with the real Claude over two photos of handwriting. Its tests run on Linux and Windows, with the real ffmpeg where it is installed and stand-ins for whisper-cli and claude.

## What to install

The install commands and downloads in this list have not been run.

- Node 22.18 or newer. Scribe needs no `npm install`.
- ffmpeg. On Windows, `winget install ffmpeg`.
- whisper.cpp's `whisper-cli`. Its [releases page](https://github.com/ggml-org/whisper.cpp/releases) has Windows builds. With a hint file, scribe needs a build that knows `--carry-initial-prompt`.
- A model file, such as `ggml-small.en.bin`, from the links in whisper.cpp's [models page](https://github.com/ggml-org/whisper.cpp/tree/master/models).

## Start it

Make two folders, one to drop recordings into and one for scribe's own files. Neither may be inside the other. Then, from this repository's folder:

```
node src/scribe/main.ts --drop "C:\Recordings" --store "C:\ScribeStore" --model "C:\whisper\ggml-small.en.bin" --whisper "C:\whisper\whisper-cli.exe"
```

It runs until you press Ctrl+C. A piece it was part way through is done again at the next start. `npm run transcribe -- <options>` starts the same program.

To have it always running on Windows, start it from a scheduled task that runs when you sign in, for your account only. Set the task's priority to normal: Windows gives scheduled tasks a low one, and a clip that took 3.5 seconds at normal priority took 82 at the low one. Scribe ends with an error if the drop folder is not there yet, as when Google Drive is still starting, so let the task try again after a few minutes.

| Option | What it does |
| --- | --- |
| `--whisper`, `--ffmpeg` | Where each program is. Without it, the program is looked for on PATH. |
| `--language` | The language spoken. Default `en`. A model ending `.en` knows English only. |
| `--hint-file` | A text file of names and unusual words, so Whisper is more likely to spell them. |
| `--threads` | How many processor threads whisper-cli uses. |
| `--vad-model` | A speech detection model for whisper-cli, which skips stretches without speech. |
| `--claude`, `--claude-model` | Turns [photos](#photos-of-handwriting) on. |
| `--every` | Seconds between looks at the folder. Default 60. |
| `--once` | Stop when nothing is left to do. It ends with 1 if a recording or a photo failed, or if after five looks all that is left is what it cannot get at, such as a folder it cannot read. It does not stop while a file is still changing or cannot be read yet, or while a photo waits for Claude. |

## Where the text appears

The text of `memo.m4a` is `memo.m4a.txt`, in the same folder. If a file of that name is there already, scribe leaves it and writes `memo.m4a (2).txt`, or the next free number. A name too long to take the ending is cut short, with a few letters and digits added that tell it apart.

If the text cannot be written there, for example while the drive is away, scribe tries again at every look and does not count it as a failure. The text is safe in the store meanwhile. If the folder turns out to be on another drive than when scribe started, scribe writes nothing into it and its log says `text.not-written`. Start scribe again if that is the drive you want.

A recording is taken once it has stopped changing for 30 seconds, so expect a minute or two before work starts. A long recording is done in pieces of about ten minutes. While it is being done, the store needs about 115 MB for each hour of it, besides the copy.

Scribe reads m4a, mp3, wav, ogg, opus, aac, flac, amr, 3gp, mp4, mov and webm files that sit directly in the folder. It leaves your recordings as they are.

The text ends with the recording's name, length and date. The date is the day the file was last changed. If only part of the recording could be read, a line says that it is damaged and how much was read. Damage to the pictures of a video is not mentioned. Two lists may follow: stretches where nothing was heard, and places where a word or a phrase of up to 40 words came four or more times in a row, which is often Whisper repeating itself in error. A short run, of fewer than 8 words and under 10 s, is left off that list. Nobody has checked the text, so check anything that matters against the recording.

Scribe knows a recording by its contents. The same recording dropped twice, or renamed, is transcribed once. If you delete a text file, scribe does not write it again. A copy of each text stays in the store, under `items`.

## Read and keep the texts in a browser

The Neohoard server can show the texts in scribe's store at `/waiting`, on your phone or your computer. There you mend the words beside the recording or the photo, and press Keep to make a note of them. Start the server with `--scribe-store` and the folder you give scribe as `--store`. [The phone guide](phone-browser.md#turn-on-waiting-texts) says how, and what nobody has run yet.

## Photos of handwriting

Add `--claude` and the path of the [Claude Code](https://code.claude.com/docs/en/setup) program. Sign in once by running `claude` yourself, or set `ANTHROPIC_API_KEY`, which scribe passes on. On Windows give the path of `claude.exe`, because scribe cannot run a `claude.cmd` file.

```
node src/scribe/main.ts --drop "C:\Recordings" --store "C:\ScribeStore" --model "C:\whisper\ggml-small.en.bin" --claude "C:\path\to\claude.exe"
```

Scribe reads jpg, jpeg, png, webp, heic and heif files. Without `--claude` it leaves them where they are, says so once in its log, and does them when you next start it with `--claude`. `--claude-model` names the model, `sonnet` unless you say otherwise. In a trial Sonnet read handwriting well enough and Haiku did not.

For each photo scribe shows Claude the picture in all four turns and asks which is upright. It then asks where the pages are on the upright one, and has it copy out one page at a time. So a photo of two pages is four questions, charged to your plan or your key. If Claude names no one turn, or finds the turned picture is not upright after all, scribe asks again, once. If the turn is still in doubt it reads nothing and asks you to turn the photo and send it again. Pages that were read are kept, and are not asked about again after a restart.

The text is beside the photo, as for a recording, one page after another. Where Claude was unsure of a word it writes [?] after it, and where it could not read one it writes [illegible]. The foot of the text counts both. **Nobody has checked it**, and a wrong word may carry no mark.

Scribe asks Claude to mark where the page begins and ends, and takes only what stands between the marks. An answer without them counts as a failure. After three of those in a row scribe keeps the last answer, and the foot of the text says that it may not be a copy of the page. If Claude answers three times that it cannot read the page, you get a failure note instead.

A HEIC photo needs a newer ffmpeg than 6.1. ffmpeg 9.0.2 read made-up ones when tried by hand. Versions 7 and 8 and a photo from a phone have not been tried. If scribe cannot read yours, send it as a JPG. A JPEG that was cut off part way may be read as if it were whole, so check that the end of the page is there.

### When Claude cannot be reached

A usage limit, a sign-in that has ended, no network, a fault at Claude's end or a `--claude-model` it does not know is not the photo's fault. The photo waits and does not count a failure. Scribe tries again after 5 minutes, then 10, and so on up to every 6 hours. Starting scribe again tries at once. Recordings are done meanwhile.

Photos wait in the same way while scribe cannot save its work, because the disk is full, say. It asks Claude nothing then. An answer that came just before is held until it can be saved, and is lost only if you stop scribe first.

Scribe asks at most five questions for one step of a photo, which is finding its turn, finding its pages or reading one of them. It counts each before asking, over restarts too. A question that Claude turned away is not counted. After five with no answer saved it writes the failure note below.

After a day of waiting scribe writes `page.jpg.waiting.txt` beside the photo, which says why. It removes that note when the text is there, unless you have changed the note.

## When there is a failure note

After three failures on the same piece of a recording, or the same step of a photo, scribe writes `memo.m4a.failed.txt`, which says what went wrong. It then leaves that file alone and carries on with the others. To try again, delete the note. Scribe keeps the pieces and pages it had finished.

A recording is not counted as failed while it cannot be read, for example before a sync program has downloaded it. If one read takes more than five minutes, the log says `file.slow-read`, and nothing else is done until it ends.

The log never holds the words or the names of your recordings and photos. It calls each one by the first twelve characters of its folder's name under `items` in the store.

If whisper-cli, ffmpeg or claude cannot be started at all, scribe stops and says so in its log. No file is blamed.

## If it will not start

Scribe allows one of itself per store on a computer. If it says another is using the store, one is running: stop that one first. Two computers sharing one store do not see each other, so give each its own.

The store holds a copy of every recording and photo, so it grows. Scribe never deletes from it, apart from its own working files.
