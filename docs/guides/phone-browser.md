# Neohoard in your phone's browser

A small server on your computer serves three pages to your phone's browser:

- Neohoard, at `/`: your books, and your notes behind the **Notes** button beside the name. A note opens ready to type in, and it saves as you type. Under the list, **Tags** shows every tag with its number of notes, **Search** finds words in every note and book, and **Ripple** shows the librarian's suggestions for you to accept or decline.
- Quick note, for jotting a note or a tick list into the inbox, at `/capture`.
- Waiting texts, for reading, mending and keeping the texts made from your recordings and photos, at `/waiting`. It is off until you [turn it on](#turn-on-waiting-texts).

Your library stays on the computer. [Tailscale](https://tailscale.com) gives the server an https address that only your own private network (your tailnet) can reach. The https address is what lets the phone open Quick note with no connection.

The steps below are for a Windows 11 computer and use PowerShell.

## Before you start

You need:

- Git, and Node 22.18 or newer.
- A git repository that holds your library.
- Tailscale on the computer and on the phone, both signed in to the same tailnet.

## Build the pages

In the folder that holds Neohoard's code:

```
npm install
npm run web
```

## Give it an https address

```
tailscale serve --bg --https=443 http://127.0.0.1:8417
```

- The first time, it may offer a web page to turn on HTTPS certificates for your tailnet. Follow it, then run the command again.
- `--bg` keeps it on in the background, also after a restart, until you turn it off.
- `tailscale serve status` shows the address. It looks like `https://<machine>.<tailnet>.ts.net`. Note the name after `https://`: the server needs it in the next step.

Certificates are recorded in a public log, so the computer's name and your tailnet's DNS name can be seen by anyone. Only the names: the library cannot be reached from outside. Give the computer a plain name that says nothing about you before you turn this on.

Never use `tailscale funnel` for this. Funnel puts the server on the public internet.

## Start the server

```
npm run server -- --repo C:\path\to\your-repo --state "$env:LOCALAPPDATA\neohoard-server" --librarian "Librarian <librarian@example.invalid>" --allow-host <machine>.<tailnet>.ts.net
```

- `--repo` is the git repository that holds your library.
- `--state` is a folder for the server's own records. It must be outside the repository.
- `--librarian` is the name that the librarian's own commits carry in the repository, and its email address must differ from your own git email.
- `--allow-host` is the name from your https address, without `https://` or a slash. The server does not answer to that name unless you give it.
- `--library` names the library folder inside the repository. Leave it out if the folder is called `library`. For a whole notes vault, see [below](#serve-a-whole-notes-vault).
- Leave `--host` and `--port` out. The server then listens on `127.0.0.1`, port `8417`, where only this computer can reach it.

The server commits what you save to that git repository once nothing has been saved for a minute, under the name and email the repository's git settings give you. If the repository has a remote called `origin`, the server also pulls from it and pushes to it every five minutes. Add `--sync-seconds 0` to the command to keep everything on this computer.

Quick note saves into the `inbox` folder inside the library folder, not into an `inbox` beside it. Nothing outside the library folder is served, and no symbolic link is followed.

The other flags are listed in `server/config.ts`.

Leave the window open. The server stops when you close it, and it does not start again by itself after the computer restarts.

After you update the code, run `npm run web` again and restart the server.

If the page answers `foreign_host`, the address you opened uses a name the server was not given. The server's window shows it, in a `request.refused` line, after `host`. If it is a name of your own computer, stop the server and start it again with one more `--allow-host` and that name, without the `:port`. Do not add a name you do not know.

## Serve a whole notes vault

If the repository is a notes vault with folders of its own, name those folders in place of one library folder. Quick note then saves into the vault's own `inbox`. Add this to the command, with your own names:

```
--folders "inbox,lore,projects,sources,writing,templates,INDEX.html"
```

- Keep the quotes: PowerShell gives a comma a meaning of its own.
- Keep `inbox` in the list. The server refuses quick notes without it.
- Leave out `--library`. The server does not start with both.
- If the vault holds hoard's tools, `--repo` must be a full clone and `--librarian` the identity that the vault's rules name.

The list decides which folders reach your devices. It is not a promise of privacy. [Serve a notes vault](serve-a-vault.md) tells what else is served and what is not.

## Turn on waiting texts

[Scribe](transcribe.md) makes a text from each recording or photo you drop into a folder. The waiting page shows those texts on your phone or your computer. Nothing goes into your library until you press Keep.

Add one more flag to the command that starts the server, with the folder you gave scribe as `--store`:

```
--scribe-store "C:\ScribeStore"
```

- The environment variable `NEO_SERVER_SCRIBE_STORE` does the same.
- The folder must be outside the repository and outside `--state`, and neither may be inside it.
- The server only reads it. It never writes, moves or deletes anything there.
- If the server runs in a virtual machine and scribe runs on the computer itself, share the store folder with the virtual machine as read-only. Give `--scribe-store` the path that the virtual machine sees.
- If you use `--folders`, keep `inbox` in the list. Keep is refused without it.
- Run `npm run web` again, then stop the server and start it again.

Then open `https://<machine>.<tailnet>.ts.net/waiting`, or tap "Waiting texts" at the top of Quick note.

- The newest text is first. Tap one to play the recording, or to look at the photo, while you mend the words.
- A word that Claude was unsure of has [?] after it, and one it could not read is [illegible]. "Next word to check" goes to each in turn.
- Keep makes a note in your library's `inbox`, and the page says what it is called. The recording or photo stays in scribe's folder. To change the note after that, open it in Neohoard.
- Set aside moves a text out of the way. Put back returns it.
- Your changes stay on the device until you press Keep, through a reload or a lost connection. The page itself does not open without a connection.
- A kind of file the browser cannot play or show has a link to open it instead.
- With no title, the note is named by its date and time, as the clock of the server's computer has it.

What nobody has run yet:

- The page has been tried only in Chromium on Linux, at a phone's and a computer's size. It has not been run on a real phone, on an iPhone or in Safari, in Firefox, or with a screen reader.
- Its tests put made-up recordings and photos into a store with scribe's own code. It has not been tried on a store filled by a running scribe.
- The server and scribe have not been run together on Windows.
- A scribe store reached over a network share, or from a virtual machine, has not been tried.
- It has not been tried over a Tailscale https address.

## Put both pages on the phone's home screen

Turn Tailscale on on the phone first. Add Quick note first: once Neohoard is installed, some phones may not offer Quick note as an app of its own.

Android, in Chrome:

1. Open `https://<machine>.<tailnet>.ts.net/capture`.
2. Open the menu (three dots), choose "Add to Home screen", then "Install".
3. Open `https://<machine>.<tailnet>.ts.net/` and do the same.

iPhone, in Safari:

1. Open `https://<machine>.<tailnet>.ts.net/capture`.
2. Tap the Share button, choose "Add to Home Screen", then "Add".
3. Open `https://<machine>.<tailnet>.ts.net/` and do the same.

Then open Quick note once from its home screen icon while you are still connected, so the phone can keep a copy of the page.

The Quick note icon has a tick on it. The Neohoard icon does not.

If you used the pages at a plain `http://` address before, open them there once more and let anything waiting be sent. If that address answers `foreign_host`, first give the server its name, as above. What a page keeps on the phone belongs to the address it was opened at.

## What works with no connection

Quick note, on the https address, once it has been opened there with a connection:

- It opens, and takes new notes and tick lists.
- What you save waits on the phone. It is sent when the server answers and the page is open.
- At a plain `http://` address it cannot open without a connection.

Neohoard, the writing page:

- It does not open without a connection. The browser shows its own error.
- If the connection drops while it is open, your words are kept in the browser and sent when the server answers. A line at the top says so.
- For writing with no connection at all, use NEO Pocket, the phone app.

Words that are waiting live in the browser's storage. Clearing the site's data, or removing the app together with its data, loses them.

After an update, Quick note shows the new version the second time you open it: close it in between.

## Who can open it

Every device on your tailnet that the tailnet's access rules allow. The app has no password of its own, and anyone who can open it can read and change your library. Check which devices and people are on your tailnet before you turn this on.

The server answers only to IP addresses, `localhost`, the computer's own host name, the `--host` value and the names you give with `--allow-host`. Over plain `http://`, someone who controls the network's DNS and knows the exact name can still pretend to be it, so away from home use only the https address.

## Turn it off

To stop offering the https address:

```
tailscale serve --https=443 off
```

`tailscale serve reset` clears every serve setting on the computer, including any you made for other things.

To stop the server, press Ctrl+C in its window.
