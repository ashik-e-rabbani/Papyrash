# Papyrash

Open source writing tool. It saves straight to a folder on your computer, and runs in Chrome, Edge and other Chromium browsers.

## Start it

You need [Node.js](https://nodejs.org) 20.19 or newer.

    npm start

This opens http://localhost:4747. If your default browser is not Chromium based, open that address in Chrome or Edge instead.

1. Choose the folder where your writing should be saved.
2. Install the app with the install icon at the right of the address bar. After that it opens like any other app, even when `npm start` is not running.

## How saving works

- A new note becomes a file in your folder shortly after you start typing.
- Every open tab also has a backup copy inside the browser, so text survives if a file cannot be written.
- If another app changes a file while you have unsaved changes, Papyrash asks which version to keep.
- Files that are not UTF-8 text, or are over 30 MB, are not opened, so they cannot be damaged.

## Change the code

    npm install
    npm run dev      # live preview
    npm run build    # rebuilds dist, which npm start serves

After a rebuild, run `npm start`, open the app once so it can fetch the update, then close it fully and open it again.

| File | What it does |
| --- | --- |
| `src/main.ts` | Tabs, autosave, settings, shortcuts |
| `src/editor.ts` | Editor set-up and highlighting |
| `src/files.ts` | Reading and writing files |
| `src/db.ts` | Browser storage for settings and backup copies |
| `src/ui.ts`, `src/style.css` | Dialogs and appearance |
| `serve.mjs` | Small local server |

## Licence

MIT. See `LICENSE`. The packages Papyrash uses are credited in `THIRD_PARTY_LICENSES.txt`.
