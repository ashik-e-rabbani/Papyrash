# Papyrash

A quiet, open source note writing app that saves straight to ordinary files on your own device. No account, no cloud.

![Papyrash on a computer and a phone](docs/papyrash-beta.png)

**This is a beta.** It works, and it is still changing. Keep a copy of writing you cannot lose.

## Get Papyrash

| Where | How |
| --- | --- |
| **Web**, on Windows, Mac, Linux and ChromeOS | Open https://ashik-e-rabbani.github.io/Papyrash/ and install it from the browser |
| **Mac app** | Download the `.dmg` from [Releases](https://github.com/ashik-e-rabbani/Papyrash/releases) |
| **Windows app** | Download the `.exe` from [Releases](https://github.com/ashik-e-rabbani/Papyrash/releases) |
| **Android app** | Download the `.apk` from [Releases](https://github.com/ashik-e-rabbani/Papyrash/releases) |
| **Linux and iPhone apps** | [Build them yourself](#build-it-yourself) |

### Web

The web version is an installable web app (PWA). It needs a browser that can install web apps and save to your folders, which means Chrome, Edge or another Chromium browser.

1. Open https://ashik-e-rabbani.github.io/Papyrash/.
2. Click **Install app**, or the install icon at the right of the address bar.
3. Choose the folder where your writing should be saved.

After that it opens like any other app and works without internet. Safari and Firefox do not let web pages save to a folder, so Papyrash does not run there.

### Mac

Works on Apple and Intel Macs with macOS 13.3 or newer. Open the `.dmg` and drag Papyrash to Applications. The beta is not registered with Apple, so the Mac blocks it the first time: try to open it once, then go to **System Settings > Privacy & Security** and click **Open Anyway**.

### Windows

Open the `.exe` from Releases and follow the steps. The beta is not signed, so Windows may show a blue warning: click **More info**, then **Run anyway**.

### Android

Open the `.apk` on your phone and allow the install when Android asks. Notes live in the app's own folder, so **removing the app also removes its notes**. During the beta a new version may only install after you remove the old one, so copy your notes somewhere else first. Opening files from other places is not possible yet.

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

## The apps

The Mac, Windows, Linux and Android apps look and work like the web version. They can only reach files and folders you choose in a system window or open with Papyrash, and keep their own settings and open tabs.

To open your text files with Papyrash on a computer, choose **Settings > Default text editor > Make default**. On Windows this opens the system's own settings, because Windows only lets you choose there. Web pages and code keep the app they have.

## Copying

The copy button at the bottom copies the whole file. When some text is selected, it copies only that text.

## How saving works

- A new note becomes a file in your folder shortly after you start typing.
- Every open tab also has a backup copy inside the browser, so text survives if a file cannot be written.
- If another app changes a file while you have unsaved changes, Papyrash asks which version to keep.
- Files that are not UTF-8 text, or are over 30 MB (500 MB for `.ash` notes), are not opened, so they cannot be damaged.

## Build it yourself

Everything comes from the same code. You always need [Node.js](https://nodejs.org) 20.19 or newer. Start with this:

    git clone https://github.com/ashik-e-rabbani/Papyrash.git
    cd Papyrash
    npm install

### Web

    npm run build
    npm start

This opens http://localhost:4747. Opening `index.html` directly does not work, because browsers block apps like this outside a web address. The version at localhost keeps its own settings and open tabs, separate from the installed one.

### Mac, Windows and Linux

These are made with [Tauri](https://tauri.app). Install [Rust](https://rustup.rs) and what your system needs:

- **Mac:** the Xcode command line tools, with `xcode-select --install`.
- **Windows:** [Microsoft C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) with **Desktop development with C++**.
- **Linux (Debian, Ubuntu):** `sudo apt install build-essential libwebkit2gtk-4.1-dev librsvg2-dev`. For others, see the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

Then run the line for your system:

| System | Command | Result, in `src-tauri/target/release/bundle` |
| --- | --- | --- |
| Mac | `npm run app:build -- --bundles dmg` | `dmg/Papyrash_….dmg` |
| Windows | `npm run app:build -- --bundles nsis` | `nsis/Papyrash_…-setup.exe` |
| Linux | `npm run app:build -- --bundles deb` | `deb/Papyrash_….deb` |

The first build takes several minutes. `npm run app` opens the app without an installer and follows your changes.

### Android

Install [Android Studio](https://developer.android.com/studio), open **More Actions > SDK Manager > SDK Tools** and add **NDK (Side by side)** and **Android SDK Command-line Tools**. You also need [Rust](https://rustup.rs). Then on a Mac:

    export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
    export ANDROID_HOME="$HOME/Library/Android/sdk"
    export NDK_HOME="$ANDROID_HOME/ndk/$(ls -1 "$ANDROID_HOME/ndk" | tail -1)"
    rustup target add aarch64-linux-android
    npm run android:build

On Windows and Linux only the three folders differ.

This makes `src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk`, a test version to copy to a phone and open there. With a phone connected by cable and USB debugging on, `npm run android` opens the app on it and follows your changes.

### iPhone

There is no iPhone download yet. Building it needs a Mac with [Xcode](https://apps.apple.com/app/xcode/id497799835) and [Rust](https://rustup.rs).

    rustup target add aarch64-apple-ios aarch64-apple-ios-sim
    npm run tauri ios init    # once, makes src-tauri/gen/apple
    npm run ios               # opens the app in a simulator

For a real iPhone, open `src-tauri/gen/apple` in Xcode once and choose your Apple account under **Signing & Capabilities**.

## Change the code

    npm run dev      # live preview in the browser
    npm run build    # rebuilds dist, which npm start serves and git leaves out

After a rebuild, run `npm start`, open the app once so it can fetch the update, then close it fully and open it again.

| File | What it does |
| --- | --- |
| `src/main.ts` | Tabs, autosave, settings, shortcuts |
| `src/editor.ts` | Editor set-up and highlighting |
| `src/files.ts` | Reading and writing files |
| `src/db.ts` | Browser storage for settings and backup copies |
| `src/ui.ts`, `src/style.css` | Dialogs and appearance |
| `serve.mjs` | Small local server |
| `src/app.ts` | File access for the apps, with the same file handles Chromium gives the web version |
| `src-tauri` | The small Rust part of the apps |

### What GitHub does

- Every push to `main` publishes the web version. Installed copies fetch it the next time they open online, and use it after a full close and reopen.
- Every push to a branch such as `release/0.4.0` builds all the apps. They are on the run's page under **Actions > Apps**.
- The word `dour` in the title or message of the newest commit skips these runs. For the check on a pull request, put it in the title or description. That works only for the owner.

## Help out

Bug reports, ideas and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for how it works.

## Licence

MIT. See `LICENSE`. The packages Papyrash uses are credited in `THIRD_PARTY_LICENSES.txt`.

© 2026 Ashik Rabbani
