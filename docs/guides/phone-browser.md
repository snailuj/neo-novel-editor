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

## Add your devices

A device can read nothing until you add it. You add it with a one-time code. The computer makes the code for your first device, and any phone or browser you have added can make the next ones. A phone or a browser then keeps a passkey, and checks it with your fingerprint, face or screen lock.

### Your first phone or browser

1. Leave the server running. Open a second PowerShell window in the folder that holds Neohoard's code.
2. Make a code:

   ```
   npm run devices -- add --state "$env:LOCALAPPDATA\neohoard-server"
   ```

3. On the new device, open `https://<machine>.<tailnet>.ts.net/`. Type the code and a name for the device, then do the passkey check.

The code has ten characters. It works for 10 minutes and adds one device. Making a new code ends the one before.

Give `--state` the same folder that you give the server. The environment variable `NEO_SERVER_STATE` works in place of `--state`.

### The next ones, from a device you have added

1. In Neohoard, press **Devices**. It is beside **+ Shelf** over your books, and under the list of your notes. In the list of commands (Ctrl+P) it is `Devices`.
2. Press **Add a device** and pass the check.
3. On the new device, open the address it shows, type the code and do the passkey check. The device that shows the code says when the new one is added.

If a device is added somewhere else, Neohoard tells you at the top of the page, with the device's name and the one it was added from, until you dismiss it. If you do not know the new device, press **See devices** and remove it, and the one it was added from.

To add the desktop app, use the command on the computer, with `--app` after `add`. Type the code in the app when it asks. The app then signs in on its own and is never asked for a passkey check. It has no Devices or Lock button.

### Remove a device

Press **Devices**, then **Remove** beside the device, and pass the check. It is signed out at once. Remove a phone as soon as you lose it, from any other device.

You can also remove the device you are on. What you wrote there is sent to the computer first, and if something cannot be sent, the device stays and Neohoard names what waits. Then the browser deletes what Neohoard kept in it, and locks.

The command on the computer does the same, also when you have no other device left:

```
npm run devices -- list --state "$env:LOCALAPPDATA\neohoard-server"
npm run devices -- remove "Pixel" --state "$env:LOCALAPPDATA\neohoard-server"
```

If two devices have the same name, the command shows their ids: remove one by its id.

Removing a device you do not have in your hand does not delete anything on it. The server gives it nothing more, but the copies of lists and notes that Quick note keeps stay in its browser, as does anything it had not sent. Someone who can unlock that phone could still read them. Your phone maker's "find my phone" service can erase the phone.

A passkey works only at the address where you added it. Add each phone at the https address. An IP address has no passkeys, and over plain `http://` only `localhost`, on the computer itself, can sign in. If you rename the computer or your tailnet, add each phone and browser again. Add a device again, too, after you clear the site's data, or after 400 days without a check.

## How long a check lasts

A passkey check ends 30 minutes after you last touched the page, and 12 hours after the check even if you never stop. Restarting the server ends every check. To change the two times, add these flags to the command that starts the server:

- `--check-after-minutes`, from 1 to 1440. `NEO_SERVER_CHECK_AFTER_MINUTES` does the same.
- `--check-every-hours`, from 1 to 720. `NEO_SERVER_CHECK_EVERY_HOURS` does the same.

An added phone can send a new quick note without a check, so you can write a thought down at once. Reading your notes, and changing one that is there, need the check. Without the check a note can be up to 1 MB, and a phone can send 200 new notes in an hour. Quick note keeps anything more until you unlock it, or until the hour has passed.

### Lock it yourself

Press **Lock**, beside **Devices**, to end the check at once, for example before you hand someone your phone. In the list of commands it is `Lock Neohoard`, and you can give it a key there. Every Neohoard page in that browser locks, and stays locked until you pass the check again, also after a reload or with no connection. What you typed is kept, and goes to the computer as usual. The device stays added.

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

If you used the pages at a plain `http://` address before, open them there once more and let anything waiting be sent. Do this before you update the code, because a plain `http://` address cannot sign in. If that address answers `foreign_host`, first give the server its name, as above. What a page keeps on the phone belongs to the address it was opened at.

## What works with no connection

Quick note, on the https address, once it has been opened there with a connection:

- It opens, and takes new notes and tick lists. To see the lists and copies it keeps, unlock them with your passkey.
- What you save waits on the phone. It is sent when the server answers and the page is open.
- At a plain `http://` address it cannot open without a connection.

Neohoard, the writing page:

- It does not open without a connection. The browser shows its own error.
- If the connection drops while it is open, your words are kept in the browser and sent when the server answers. A line at the top says so.
- For writing with no connection at all, use NEO Pocket, the phone app.

Words that are waiting live in the browser's storage. Clearing the site's data, or removing the app together with its data, loses them.

After an update, Quick note shows the new version the second time you open it: close it in between.

## Who can open it

Your library opens only on a device you have added. Every other device on your tailnet can load the empty pages and gets none of your notes.

- A phone or browser needs the cookie it got when you added it, and a passkey check. So a passkey that your phone's maker copies to another phone opens nothing there.
- The desktop app needs only the token it got when you added it.
- A phone or browser you have added can add others and remove any, each time after a passkey check. It cannot add a desktop app. So whoever can unlock one of your phones can let another device in: the line at the top of the page tells you of it on your other devices.
- Anyone who can write in the `--state` folder can add a device, so keep that folder to yourself.
- The check does not protect a phone that someone else controls while you are signed in.

Keep using Tailscale's access rules as well. Check which devices and people are on your tailnet before you turn this on.

The server answers only to IP addresses, `localhost`, the computer's own host name, the `--host` value and the names you give with `--allow-host`. Over plain `http://`, someone who controls the network's DNS and knows the exact name can still pretend to be it, so away from home use only the https address.

## Turn it off

To stop offering the https address:

```
tailscale serve --https=443 off
```

`tailscale serve reset` clears every serve setting on the computer, including any you made for other things.

To stop the server, press Ctrl+C in its window.
