# The browser that makes PDFs

The server makes each PDF (reading copy, script, manuscript, paperback) with the Edge or Chrome already on the computer. It brings no browser of its own, and it starts one only while a PDF is being made.

## How the browser is found

The server takes the first of these that is there. It looks again for each PDF, so a browser installed later is found without a restart.

- Windows: Edge under `C:\Program Files (x86)`, `C:\Program Files` and `%LOCALAPPDATA%`, then Chrome under `C:\Program Files`, `C:\Program Files (x86)` and `%LOCALAPPDATA%`. Every Windows 11 computer has Edge.
- Mac: Chrome, Edge, then Chromium, in `/Applications` or the writer's own `Applications`.
- Linux: `google-chrome-stable`, `google-chrome`, `microsoft-edge-stable`, `microsoft-edge`, `chromium`, then `chromium-browser`, in the folders of `PATH`.

`GET /v1/print` says which one would be used, or `null`.

## Naming another

`--browser <whole path>`, or `NEO_SERVER_BROWSER` in the environment. It must be a browser of the Chromium family. When one is named, no other is used: if it is not there, the page says so.

## What the server needs beside it

An installed copy of the server makes no PDFs without these, in the same places as in the repository: `print/`, `src/print/`, `i18n.js` and `locales/`. They are read from the folder two above `server/print/`.

The server writes to `print/` in its state folder while it works: a browser profile, removed after each PDF and again when the server starts. The PDFs are never written there.

## What the browser may do

It runs with no window and a profile of its own, so the writer's open Edge or Chrome is not touched. It is spoken to over a pipe, and opens no port. The book's page reaches no network and no file, and runs no script of its own. The switches are in `server/print/browser.ts`, and no request can change them.

One PDF is made at a time. A job is stopped after ten minutes.
