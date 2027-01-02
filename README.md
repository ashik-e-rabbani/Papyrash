# Papyrash

Open source writing tool. It saves straight to a folder on your computer, and runs in Chrome, Edge and other Chromium browsers.

## Install it

1. Open https://ashik-e-rabbani.github.io/Papyrash/ in Chrome or Edge on a computer.
2. Click **Install app**, or the install icon at the right of the address bar.
3. Choose the folder where your writing should be saved.

After that it opens like any other app and works without internet. Your writing never leaves your computer.

## Run it from the code

You need [Node.js](https://nodejs.org) 20.19 or newer.

    npm install
    npm run build
    npm start

This opens http://localhost:4747. Opening `index.html` directly does not work, because browsers block apps like this outside a web address. The version at localhost keeps its own settings and open tabs, separate from the installed one above.

## Notes with formatting and images

Choose **Papyrash note (.ash)** from **New file**, or make it the default type in Settings.

- Use the buttons above the text or the shortcuts: `Cmd+B` bold, `Cmd+I` italic, `Cmd+U` underline, `Cmd+Shift+X` strikethrough, `Cmd+Option+1` to `3` for headings (`Ctrl` and `Alt` on Windows and Linux).
- Paste or drag in images, or use the image button. They are stored inside the note. Images longer than 2000 pixels are made smaller.
- An `.ash` file is an ordinary ZIP with a web page and its images inside. Rename a copy to `.zip` to open it without Papyrash.
- Saving a note as another type keeps only the text.

## Hacker mode, full screen and read mode

- **Hacker mode** is green text on black with a block cursor. Turn it on at the bottom of the window or with `Cmd+Shift+Enter` (`Ctrl+Shift+Enter` on Windows and Linux).
- **Full screen** is the button next to it, or `Cmd+Shift+F`. In hacker mode it hides everything except your text. Move the pointer to the bottom edge to see the word count. Press `Esc` to leave.
- **Read mode** shows a file as a clean page that cannot be edited. Open it from the ⋮ menu beside a file.

The ⋮ menu beside each file also has save as another type, rename and delete.

## The left bar

- **New file** offers a choice of file types. **Open** opens a file or a whole folder.
- Your save folder is always first and marked "Default". Other folders you open are listed below it with all their files, and stay there after a restart. The browser may ask for access again.
- A file opened on its own is listed under "Single files". Choose **Add its folder** to list everything beside it.
- Click a folder name to fold it away. **Clear** only takes a folder out of the list. It never deletes files, and open tabs keep saving.

## Copying

The copy button at the bottom copies the whole file. When some text is selected, it copies only that text.

## How saving works

- A new note becomes a file in your folder shortly after you start typing.
- Every open tab also has a backup copy inside the browser, so text survives if a file cannot be written.
- If another app changes a file while you have unsaved changes, Papyrash asks which version to keep.
- Files that are not UTF-8 text, or are over 30 MB (500 MB for `.ash` notes), are not opened, so they cannot be damaged.

## Change the code

    npm install
    npm run dev      # live preview
    npm run build    # rebuilds dist, which npm start serves and git leaves out

After a rebuild, run `npm start`, open the app once so it can fetch the update, then close it fully and open it again.

Every push to `main` is built and published to GitHub Pages by `.github/workflows/pages.yml`. Installed copies fetch the new version the next time they open online, and use it after a full close and reopen.

| File | What it does |
| --- | --- |
| `src/main.ts` | Tabs, autosave, settings, shortcuts |
| `src/editor.ts` | Editor set-up and highlighting |
| `src/files.ts` | Reading and writing files |
| `src/db.ts` | Browser storage for settings and backup copies |
| `src/ui.ts`, `src/style.css` | Dialogs and appearance |
| `serve.mjs` | Small local server |
| `src/app.ts` | File access for the installable apps |
| `src-tauri` | The small Rust part of those apps |

## Apps for Mac, Windows and Linux

The same code also becomes a normal app with [Tauri](https://tauri.app). Everything you see is shared with the web version. Only file access differs: `src/app.ts` gives the apps the same file handles that Chromium gives the web version.

You need [Rust](https://rustup.rs) and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your system. On a Mac those are the Xcode command line tools.

    npm install
    npm run app          # opens the app, and follows your changes
    npm run app:build    # makes an installer in src-tauri/target/release/bundle

The app can only reach files and folders you choose in a system window or open with Papyrash. It keeps its own settings and open tabs, separate from the web version.

To open your text files with Papyrash, choose **Settings > Default text editor > Make default**. On Windows this opens the system's own settings, because Windows only lets you choose there. Web pages and code keep the app they have.

GitHub builds all the apps when a branch such as `release/0.4.0` is pushed. They are on the run's page under **Actions > Apps**, and are not signed yet, so your system warns about them the first time.

## Apps for Android and iPhone

These come from the same code too, and are still early. Notes live in the app's own folder, so **removing the app also removes its notes**. Opening files from other places is not possible yet.

**Android.** Install [Android Studio](https://developer.android.com/studio), open **More Actions > SDK Manager > SDK Tools** and add **NDK (Side by side)** and **Android SDK Command-line Tools**. Then on a Mac:

    export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
    export ANDROID_HOME="$HOME/Library/Android/sdk"
    export NDK_HOME="$ANDROID_HOME/ndk/$(ls -1 "$ANDROID_HOME/ndk" | tail -1)"
    rustup target add aarch64-linux-android
    npm run android:build

This makes `src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk`, a test version to copy to a phone and open there. With a phone connected by cable and USB debugging on, `npm run android` opens the app on it and follows your changes.

**iPhone.** This needs a Mac with [Xcode](https://apps.apple.com/app/xcode/id497799835).

    rustup target add aarch64-apple-ios aarch64-apple-ios-sim
    npm run tauri ios init    # once, makes src-tauri/gen/apple
    npm run ios               # opens the app in a simulator

For a real iPhone, open `src-tauri/gen/apple` in Xcode once and choose your Apple account under **Signing & Capabilities**.

## Help out

Bug reports, ideas and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for how it works.

## Licence

MIT. See `LICENSE`. The packages Papyrash uses are credited in `THIRD_PARTY_LICENSES.txt`.

© 2026 Ashik Rabbani
