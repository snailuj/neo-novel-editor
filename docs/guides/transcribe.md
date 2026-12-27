# Drop in a recording, get its text

Scribe watches one folder. When you put a recording in it, scribe writes the words to a text file beside the recording. [whisper.cpp](https://github.com/ggml-org/whisper.cpp) does the transcribing on your own computer. Scribe sends nothing anywhere.

It has not been run on Windows, nor with a full-size model. Its tests run on Linux, with the real ffmpeg and a stand-in for whisper-cli. A real whisper-cli has been run through it by hand on Linux, with the tiny model whisper.cpp uses for its own tests, which hears no words.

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

| Option | What it does |
| --- | --- |
| `--whisper`, `--ffmpeg` | Where each program is. Without it, the program is looked for on PATH. |
| `--language` | The language spoken. Default `en`. A model ending `.en` knows English only. |
| `--hint-file` | A text file of names and unusual words, so Whisper is more likely to spell them. |
| `--threads` | How many processor threads whisper-cli uses. |
| `--vad-model` | A speech detection model for whisper-cli, which skips stretches without speech. |
| `--every` | Seconds between looks at the folder. Default 60. |
| `--once` | Stop when nothing is left to do. It ends with 1 if a recording failed, or if after five looks all that is left is what it cannot get at, such as a folder it cannot read. It does not stop while a file is still changing or cannot be read yet. |

## Where the text appears

The text of `memo.m4a` is `memo.m4a.txt`, in the same folder. If a file of that name is there already, scribe leaves it and writes `memo.m4a (2).txt`, or the next free number. A name too long to take the ending is cut short, with a few letters and digits added that tell it apart.

If the text cannot be written there, for example while the drive is away, scribe tries again at every look and does not count it as a failure. The text is safe in the store meanwhile. If the folder turns out to be on another drive than when scribe started, scribe writes nothing into it and its log says `text.not-written`. Start scribe again if that is the drive you want.

A recording is taken once it has stopped changing for 30 seconds, so expect a minute or two before work starts. A long recording is done in pieces of about ten minutes. While it is being done, the store needs about 115 MB for each hour of it, besides the copy.

Scribe reads m4a, mp3, wav, ogg, opus, aac, flac, amr, 3gp, mp4, mov and webm files that sit directly in the folder. It leaves your recordings as they are.

The text ends with the recording's name, length and date. The date is the day the file was last changed. If only part of the recording could be read, a line says that it is damaged and how much was read. Damage to the pictures of a video is not mentioned. Two lists may follow: stretches where nothing was heard, and places where a word or a phrase of up to 40 words came four or more times in a row, which is often Whisper repeating itself in error. A short run, of fewer than 8 words and under 10 s, is left off that list. Nobody has checked the text, so check anything that matters against the recording.

Scribe knows a recording by its contents. The same recording dropped twice, or renamed, is transcribed once. If you delete a text file, scribe does not write it again. A copy of each text stays in the store, under `items`.

## When there is a failure note

After three failures on the same piece of a recording, scribe writes `memo.m4a.failed.txt`, which says what went wrong. It then leaves that recording alone and carries on with the others. To try again, delete the note. Scribe keeps the pieces it had finished.

A recording is not counted as failed while it cannot be read, for example before a sync program has downloaded it. If one read takes more than five minutes, the log says `file.slow-read`, and nothing else is done until it ends.

The log never holds the words or the names of your recordings. It calls each one by the first twelve characters of its folder's name under `items` in the store.

If whisper-cli or ffmpeg cannot be started at all, scribe stops and says so in its log. No recording is blamed.

## If it will not start

Scribe allows one of itself per store on a computer. If it says another is using the store, one is running: stop that one first. Two computers sharing one store do not see each other, so give each its own.

The store holds a copy of every recording, so it grows. Scribe never deletes from it, apart from its own working files.
