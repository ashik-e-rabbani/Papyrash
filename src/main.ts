import type { EditorState } from '@codemirror/state';
import { EditorView, type ViewUpdate } from '@codemirror/view';
import { author, version, versionName } from '../package.json';
import { fullPath, inApp, isDefault, isFullScreen, makeDefault, onClosing, onOpened, onPhone, setFullScreen } from './app';
import { isAsh, toClipboard } from './ash';
import { dbAll, dbDel, dbGet, dbSet } from './db';
import { createState, describe, languageEffect, type Reading, viewEffects, type ViewSettings } from './editor';
import {
  askRead, askWrite, canRead, canWrite, type Content, copyFile, createUnique, type Eol, exists, isError, listDir, type Loaded, readFile, UnsupportedFile, writeFile,
} from './files';
import { importPicture, pictureData, restorePictures } from './pictures';
import {
  clean, insertPicture, isPlain, type Level, levelAt, PLAIN, type Rich, richOf, sameLook, sliceNote, type Style, stylesAt, toggleHeading, toggleStyle, withoutPictures,
} from './rich';
import { $, ask, askName, dialogOpen, el, field, FILE_TYPES, openMenu, sheet, toast } from './ui';

const AUTOSAVE_MS = 700;
const DRAFT_MS = 250;
const DEFAULT_SIZE = 15;
const DEFAULT_HACKER_SIZE = 20;
const mac = /Mac/.test(navigator.platform);

interface Settings extends ViewSettings {
  theme: 'auto' | 'day' | 'night';
  size: number;
  hacker: boolean;
  /** Hacker mode remembers its own text size. */
  hackerSize: number;
  ext: string;
  files: boolean;
}

/** missing: gone from disk. conflict: changed on disk and here. permission: the browser needs a click first. */
type Problem = 'missing' | 'conflict' | 'permission' | 'failed' | null;

/** The text and formatting at one moment. Cheap to keep, since the editor never changes them in place. */
type Kept = Pick<EditorState, 'doc'> & { rich?: Rich };

interface Tab {
  id: string;
  name: string;
  handle: FileSystemFileHandle | null;
  /** Folder that holds the file, when known. Needed for renaming. */
  dir: FileSystemDirectoryHandle | null;
  state: EditorState;
  scroll: ReturnType<EditorView['scrollSnapshot']> | null;
  /** What is on disk as far as we know, or null when nothing has been written. */
  saved: Kept | null;
  mtime: number;
  eol: Eol;
  bom: boolean;
  reading: boolean;
  problem: Problem;
  error: string;
  saveTimer: number;
  draftTimer: number;
}

interface StoredTab {
  id: string;
  name: string;
  handle: FileSystemFileHandle | null;
  dir: FileSystemDirectoryHandle | null;
  text: string;
  rich?: Rich;
  dirty: boolean;
  mtime: number;
  eol: Eol;
  bom: boolean;
  reading?: boolean;
  cursor: number;
}

const settings: Settings = {
  theme: 'auto', size: DEFAULT_SIZE, hacker: false, hackerSize: DEFAULT_HACKER_SIZE, ext: 'txt', files: true, wrap: true, lineNumbers: true, minimap: true,
};
let root: FileSystemDirectoryHandle | null = null;
let rootReady = false;
/** Folders opened besides the save folder, in the order they were opened. */
let folders: { id: string; dir: FileSystemDirectoryHandle }[] = [];
/** Files opened on their own, from a folder that is not in the left bar. */
let singles: FileSystemFileHandle[] = [];
let tabs: Tab[] = [];
let active: Tab;
let view: EditorView;
let full = false;
const closed: StoredTab[] = [];
const expanded = new Set<string>();
/** Groups in the left bar that are folded away. */
let folded = new Set<string>();

// ---------- Helpers ----------

const bare: ViewSettings = { wrap: true, lineNumbers: false, minimap: false };
/** Notes, read mode, and hacker mode in full screen, show only the text whatever the settings say. */
const look = (): ViewSettings => (active?.reading || (active && isAsh(active.name)) || (settings.hacker && full) ? bare : settings);

const isProse = (name: string) => [null, 'Markdown'].includes(describe(name)?.name ?? null);
const readingLook = (): Reading => (active?.reading ? (isProse(active.name) ? 'page' : 'code') : false);

const stateOf = (tab: Tab) => (tab === active && view ? view.state : tab.state);
const textOf = (tab: Tab) => stateOf(tab).doc.toString();
const kept = (state: EditorState): Kept => ({ doc: state.doc, rich: richOf(state) });
const keptOf = (tab: Tab) => kept(stateOf(tab));
const isDirty = (tab: Tab) => {
  const { doc, rich } = keptOf(tab);
  return tab.saved ? !tab.saved.doc.eq(doc) || !sameLook(tab.saved.rich, rich, doc) : doc.length > 0;
};
/** What goes into the file. */
const contentOf = ({ doc, rich }: Kept): Content => ({ text: doc.toString(), rich: rich && clean(rich, doc) });
const matches = (disk: Content, { doc, rich }: Kept) => disk.text === doc.toString() && sameLook(disk.rich, rich, doc);

// Disk work runs one piece at a time, so two saves can never race for the same file or name.
let queue: Promise<unknown> = Promise.resolve();
function inOrder<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work);
  queue = next.catch(() => {});
  return next;
}

function toStored(tab: Tab): StoredTab {
  const { id, name, handle, dir, mtime, eol, bom, reading } = tab;
  return { id, name, handle, dir, mtime, eol, bom, reading, text: textOf(tab), rich: richOf(stateOf(tab)), dirty: isDirty(tab), cursor: stateOf(tab).selection.main.head };
}

const keepDraft = (tab: Tab) => {
  clearTimeout(tab.draftTimer);
  tab.draftTimer = 0;
  return dbSet('tabs', tab.id, toStored(tab)).catch(() => toast('No backup copy could be stored. Check free disk space.'));
};
const keepSession = () => dbSet('kv', 'session', { order: tabs.map((t) => t.id), active: active?.id });
const keepSettings = () => dbSet('kv', 'settings', { ...settings });
/** The tabs show paths, and those depend on which folders are listed. */
const keepPlaces = () => {
  renderTabs();
  return Promise.all([dbSet('kv', 'folders', folders), dbSet('kv', 'singles', singles)]);
};

// ---------- Tabs ----------

/** Only .ash notes have formatting. */
const richFor = (name: string, rich?: Rich) => (isAsh(name) ? rich ?? PLAIN : undefined);

function makeTab(from: Partial<StoredTab> & { name: string }): Tab {
  const eol = from.eol ?? 'lf';
  const tab: Tab = {
    id: from.id ?? crypto.randomUUID(),
    name: from.name,
    handle: from.handle ?? null,
    dir: from.dir ?? null,
    state: createState(from.text ?? '', eol, settings, onUpdate, from.cursor, richFor(from.name, from.rich)),
    scroll: null,
    saved: null,
    mtime: from.mtime ?? 0,
    eol,
    bom: from.bom ?? false,
    reading: from.reading ?? false,
    problem: null,
    error: '',
    saveTimer: 0,
    draftTimer: 0,
  };
  if (tab.handle && !from.dirty) tab.saved = kept(tab.state);
  void applyLanguage(tab);
  return tab;
}

async function applyLanguage(tab: Tab) {
  const name = tab.name;
  try {
    const effect = await languageEffect(name);
    if (tab.name !== name) return;
    if (tab === active && view) {
      view.dispatch({ effects: effect });
      redrawMinimap();
    } else tab.state = tab.state.update({ effects: effect }).state;
  } catch {
    toast(`Highlighting for ${name} could not be loaded.`);
  }
}

function untitledName(ext: string): string {
  const taken = new Set(tabs.map((t) => t.name));
  let name = `Untitled.${ext}`;
  for (let n = 2; taken.has(name); n++) name = `Untitled ${n}.${ext}`;
  return name;
}

function newTab(ext = settings.ext) {
  const tab = makeTab({ name: untitledName(ext) });
  tabs.push(tab);
  activate(tab);
  void keepDraft(tab);
}

function activate(tab: Tab) {
  if (active && active !== tab && tabs.includes(active)) {
    active.state = view.state;
    active.scroll = view.scrollSnapshot();
  }
  active = tab;
  view.setState(tab.state);
  view.dispatch({ effects: [...viewEffects(look(), readingLook()), ...(tab.scroll ? [tab.scroll] : [])] });
  view.focus();
  renderAll();
  void keepSession();
}

function step(by: number) {
  activate(tabs[(tabs.indexOf(active) + by + tabs.length) % tabs.length]);
}

async function closeTab(tab: Tab) {
  if (isDirty(tab)) {
    await save(tab);
    if (isDirty(tab)) {
      if (tab !== active) activate(tab);
      const answer = await ask(`Close ${tab.name}?`, 'The latest changes are not in a file yet. If you close it now, they are discarded.', [
        ['discard', 'Discard changes'], ['', 'Keep open'],
      ]);
      if (answer !== 'discard') return view.focus();
    }
  }
  await dropTab(tab);
}

async function dropTab(tab: Tab) {
  const at = tabs.indexOf(tab);
  if (at < 0) return;
  clearTimeout(tab.saveTimer);
  clearTimeout(tab.draftTimer);
  const stored = toStored(tab);
  if (stored.handle || stored.text) closed.push(stored);
  tabs.splice(at, 1);
  await dbDel('tabs', tab.id);
  if (!tabs.length) newTab();
  else if (tab === active) activate(tabs[Math.min(at, tabs.length - 1)]);
  else renderAll();
  void keepSession();
}

async function reopenClosed() {
  const last = closed.pop();
  if (!last) return;
  const tab = makeTab(last);
  tabs.push(tab);
  activate(tab);
  void keepDraft(tab);
  await syncFromDisk(tab);
  scheduleSave(tab);
}

/** Tells whether the file is now open. */
async function openHandle(handle: FileSystemFileHandle, dir: FileSystemDirectoryHandle | null = null): Promise<boolean> {
  for (const tab of tabs) {
    if (tab.handle && (await tab.handle.isSameEntry(handle))) {
      activate(tab);
      await syncFromDisk(tab);
      return true;
    }
  }
  try {
    const file = await readFile(handle);
    const tab = makeTab({ name: handle.name, handle, dir, ...file });
    const blank = active && !active.handle && !textOf(active) ? active : null;
    if (blank) {
      tabs[tabs.indexOf(blank)] = tab;
      void dbDel('tabs', blank.id);
    } else tabs.push(tab);
    activate(tab);
    void keepDraft(tab);
    return true;
  } catch (e) {
    toast(e instanceof UnsupportedFile ? e.message : `${handle.name} could not be opened.`);
    return false;
  }
}

/** Opens a file that was not chosen in the left bar, and lists it there. */
async function openFrom(handle: FileSystemFileHandle) {
  if (await openHandle(handle, await parentOf(handle))) await listSingle(handle);
}

async function openPicker() {
  try {
    const handles = await showOpenFilePicker({ multiple: true, ...(root ? { startIn: root } : {}) });
    for (const h of handles) await openFrom(h);
  } catch (e) {
    if (!isError(e, 'AbortError')) toast('The file could not be opened.');
  }
}

const newFileMenu = () => openMenu($('new-file'), FILE_TYPES.map(([ext, label]) => ({
  label: `${label} (.${ext})`,
  run: () => {
    if (onPhone) toggleFiles();
    newTab(ext);
  },
})));
const PHONE = 'On a phone, Papyrash keeps its notes in its own folder for now.';
const openChoices = () => onPhone ? toast(PHONE) : openMenu($('open'), [
  { label: 'Open file…', run: () => void openPicker() },
  { label: 'Open folder…', run: () => void openFolder() },
]);

// ---------- Other folders ----------

/** Finds the folder in the left bar that holds this file, at any depth. */
async function homeOf(handle: FileSystemFileHandle): Promise<FileSystemDirectoryHandle | null> {
  for (const dir of [...(root ? [root] : []), ...folders.map((f) => f.dir)]) if (await dir.resolve(handle)) return dir;
  return null;
}

/** Finds the exact folder that holds this file, if it is somewhere in the left bar. */
async function parentOf(handle: FileSystemFileHandle): Promise<FileSystemDirectoryHandle | null> {
  let dir = await homeOf(handle);
  if (!dir || !(await canRead(dir))) return null;
  for (const part of (await dir.resolve(handle))!.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
  return dir;
}

/** The browser never tells the full path, only the way from a folder in the left bar. */
async function pathOf(handle: FileSystemFileHandle): Promise<string> {
  const path = fullPath(handle);
  if (path) return path;
  const home = await homeOf(handle);
  if (!home) return `${handle.name}\nThe browser does not tell which folder this file is in. Add its folder to see it.`;
  return [home.name, ...(await home.resolve(handle))!].join('/');
}

/** `near` opens the browser's folder window where that file is. */
async function openFolder(near?: FileSystemFileHandle) {
  try {
    const dir = await showDirectoryPicker({ id: 'papyrash-open', mode: 'readwrite', ...(near ? { startIn: near } : {}) });
    await addFolder(dir);
  } catch (e) {
    if (!isError(e, 'AbortError')) toast('That folder could not be opened.');
  }
}

async function addFolder(dir: FileSystemDirectoryHandle) {
  let id = root && (await root.isSameEntry(dir)) ? 'default' : '';
  for (const f of folders) if (!id && (await f.dir.isSameEntry(dir))) id = f.id;
  if (id) toast(`${dir.name} is already in the list.`);
  else {
    id = crypto.randomUUID();
    folders.push({ id, dir });
  }
  unfold(id);
  await tidyPlaces();
  settings.files = true;
  void keepSettings();
  await renderTree();
  [...document.querySelectorAll<HTMLElement>('.fold')].find((n) => n.dataset.key === id)?.scrollIntoView({ block: 'nearest' });
}

/** Drops what is listed twice, and single files whose folder is now listed. */
async function tidyPlaces() {
  const keep = async <T extends { dir: FileSystemHandle }>(list: T[], first: FileSystemHandle[]) => {
    const out: T[] = [];
    for (const item of list) {
      const same = await Promise.all([...first, ...out.map((o) => o.dir)].map((h) => h.isSameEntry(item.dir)));
      if (!same.includes(true)) out.push(item);
    }
    return out;
  };
  folders = await keep(folders, root ? [root] : []);
  const loose = [];
  for (const file of singles) if (!(await homeOf(file))) loose.push({ dir: file });
  singles = (await keep(loose, [])).map((item) => item.dir);
  await keepPlaces();
}

async function listSingle(file: FileSystemFileHandle) {
  if (await homeOf(file)) return;
  for (const other of singles) if (await other.isSameEntry(file)) return;
  singles.push(file);
  unfold('singles');
  await keepPlaces();
  void renderTree();
  toast(`${file.name} is listed under Single files.`, ['Add its folder', () => void openFolder(file)]);
}

/** Takes a group out of the left bar. Nothing on disk changes, and open tabs keep saving. */
async function clearGroup({ id, name }: Group) {
  const before = { folders, singles };
  if (id === 'singles') singles = [];
  else folders = folders.filter((f) => f.id !== id);
  await keepPlaces();
  void renderTree();
  view.focus();
  toast(`${name} was removed from the list. The files are still on your computer.`, ['Undo', () => {
    // Anything opened since then stays. tidyPlaces drops what is now listed twice.
    folders = [...before.folders, ...folders.filter((f) => !before.folders.includes(f))];
    singles = [...before.singles, ...singles.filter((f) => !before.singles.includes(f))];
    void tidyPlaces().then(renderTree);
  }]);
}

async function allowFolder(dir: FileSystemDirectoryHandle) {
  if (!(await askWrite(dir))) return toast(`${dir.name} is still locked.`);
  void renderTree();
  await refresh();
}

// ---------- Saving ----------

function onUpdate(u: ViewUpdate) {
  const changed = u.docChanged || richOf(u.startState) !== richOf(u.state);
  if (changed) {
    const tab = active;
    clearTimeout(tab.draftTimer);
    tab.draftTimer = window.setTimeout(() => void keepDraft(tab), DRAFT_MS);
    scheduleSave(tab);
    renderTab(tab);
    renderSave();
    scheduleWords();
  }
  if (u.selectionSet || changed) renderPosition();
  renderFormat();
}

function scheduleSave(tab: Tab) {
  clearTimeout(tab.saveTimer);
  tab.saveTimer = window.setTimeout(() => void save(tab), AUTOSAVE_MS);
}

function save(tab: Tab): Promise<void> {
  clearTimeout(tab.saveTimer);
  return inOrder(() => writeTab(tab)).then(() => {
    if (tabs.includes(tab)) void keepDraft(tab);
    renderTab(tab);
    if (tab === active) {
      renderSave();
      renderBanner();
    }
  });
}

async function writeTab(tab: Tab) {
  if (!isDirty(tab) || tab.problem === 'conflict' || tab.problem === 'missing') return;
  try {
    if (!tab.handle) {
      if (!root || !rootReady) return;
      if (!(await canWrite(root))) return void (rootReady = false);
      tab.handle = await createUnique(root, tab.name);
      tab.dir = root;
      tab.name = tab.handle.name;
      void renderTree();
    } else {
      if (!(await canWrite(tab.handle))) return void (tab.problem = 'permission');
      const modified = (await tab.handle.getFile()).lastModified;
      if (modified !== tab.mtime) {
        const disk = await readFile(tab.handle);
        if (!(tab.saved && matches(disk, tab.saved)) && !matches(disk, keptOf(tab))) return void (tab.problem = 'conflict');
      }
    }
    const now = keptOf(tab);
    tab.mtime = await writeFile(tab.handle, contentOf(now), tab.eol, tab.bom);
    tab.saved = now;
    tab.problem = null;
    if (isDirty(tab)) scheduleSave(tab);
  } catch (e) {
    if (isError(e, 'NotFoundError')) tab.problem = 'missing';
    else if (isError(e, 'NotAllowedError')) tab.problem = 'permission';
    else {
      tab.problem = 'failed';
      tab.error = e instanceof Error ? e.message : String(e);
    }
  }
}

/** Picks up changes made by other apps. Unsaved typing is never replaced without asking. */
async function syncFromDisk(tab: Tab) {
  if (!tab.handle) return;
  await inOrder(async () => {
    try {
      if (!(await canRead(tab.handle!))) {
        // After a restart the browser may lock files again. Say so now, not after the next edit.
        tab.problem ??= 'permission';
        return;
      }
      const file = await tab.handle!.getFile();
      if (tab.problem === 'missing' || (tab.problem === 'permission' && !isDirty(tab))) tab.problem = null;
      // The browser can clear its storage. Reading the note again brings its images back.
      const lost = !!richOf(stateOf(tab))?.pictures.some((p) => !pictureData(p.id));
      if (file.lastModified === tab.mtime && tab.saved && !lost) return;
      const disk = await readFile(tab.handle!);
      if (lost) rebuild(tab, contentOf(keptOf(tab)));
      if (matches(disk, keptOf(tab))) {
        tab.saved = keptOf(tab);
        tab.mtime = disk.mtime;
        if (tab.problem === 'conflict') tab.problem = null;
      } else if (!isDirty(tab)) replaceText(tab, disk);
      else if (file.lastModified !== tab.mtime) tab.problem = 'conflict';
    } catch (e) {
      if (isError(e, 'NotFoundError')) tab.problem = 'missing';
      else if (e instanceof UnsupportedFile) {
        tab.problem = 'failed';
        tab.error = e.message;
      }
    }
  });
  if (tab === active) renderAll();
  else renderTab(tab);
}

function replaceText(tab: Tab, disk: Loaded) {
  Object.assign(tab, { mtime: disk.mtime, eol: disk.eol, bom: disk.bom, problem: null });
  rebuild(tab, disk);
  tab.saved = kept(tab.state);
  void applyLanguage(tab);
  void keepDraft(tab);
}

/** Notes and text files need different editors, so a tab gets a new one when its type changes. */
function fitType(tab: Tab) {
  if (isAsh(tab.name) === !!richOf(stateOf(tab))) return;
  const wasDirty = isDirty(tab);
  Object.assign(tab, { eol: 'lf', bom: false });
  rebuild(tab, { text: textOf(tab).replace(/\r\n?/g, '\n') });
  if (!wasDirty && tab.saved) tab.saved = kept(tab.state);
}

function rebuild(tab: Tab, content: Content) {
  const text = isAsh(tab.name) ? content.text : withoutPictures(content.text);
  const at = Math.min(stateOf(tab).selection.main.head, text.length);
  if (tab === active) tab.scroll = view.scrollSnapshot();
  // A fresh state, because line ending handling is fixed when a state is created.
  tab.state = createState(text, tab.eol, settings, onUpdate, at, richFor(tab.name, content.rich));
  if (tab === active) {
    view.setState(tab.state);
    view.dispatch({ effects: [...viewEffects(look(), readingLook()), ...(tab.scroll ? [tab.scroll] : [])] });
  }
}

/** Says why a note cannot simply become another type, or returns false. */
function losesLook(from: string, to: string, rich: Rich | undefined): boolean {
  return isAsh(from) && !isAsh(to) && !isPlain(rich);
}
const LOSES = 'Only .ash notes keep formatting and images. Use Save as to make a text copy.';

function validName(name: string): boolean {
  if (!/[\\/:*?"<>|]/.test(name) && !name.startsWith('.')) return true;
  toast('That name has characters a file name cannot use.');
  return false;
}

async function rename(tab: Tab) {
  // Its folder may have been added to the left bar since the file was opened.
  if (tab.handle) tab.dir ??= await parentOf(tab.handle);
  if (tab.handle && !tab.dir) return saveAs(tab);
  const name = await askName(tab.handle ? 'Rename file' : 'Name this note', tab.name);
  view.focus();
  if (!name || (name === tab.name && tab.handle)) return;
  if (!validName(name)) return;
  if (losesLook(tab.name, name, richOf(stateOf(tab)))) return toast(LOSES);
  if (tab.handle) await save(tab);
  if (tab.handle && (isDirty(tab) || tab.problem)) return toast('Save the file first, then rename it.');
  try {
    await inOrder(async () => {
      const dir = tab.dir ?? root;
      if (!dir || !(await canWrite(dir))) {
        tab.name = name; // It is used once the folder is available.
        return;
      }
      const caseOnly = tab.handle && name.toLowerCase() === tab.name.toLowerCase();
      if (caseOnly) throw new UnsupportedFile('Changing only capital letters is not supported yet.');
      if (await exists(dir, name)) throw new UnsupportedFile(`${name} already exists in that folder.`);
      const old = tab.handle;
      const oldName = tab.name;
      const now = keptOf(tab);
      const handle = await dir.getFileHandle(name, { create: true });
      const mtime = await writeFile(handle, contentOf(now), tab.eol, tab.bom);
      Object.assign(tab, { handle, dir, name, mtime, saved: now, problem: null });
      // The old file goes only after the new one is safely written.
      if (old) await dir.removeEntry(oldName);
    });
  } catch (e) {
    toast(e instanceof UnsupportedFile ? e.message : `The file could not be renamed to ${name}.`);
  }
  fitType(tab);
  void applyLanguage(tab);
  void keepDraft(tab);
  if (isDirty(tab)) scheduleSave(tab);
  renderAll();
  void renderTree();
}

async function saveAs(tab: Tab) {
  if (onPhone) return toast(PHONE);
  try {
    const handle = await showSaveFilePicker({ suggestedName: tab.name, ...(tab.handle ?? root ? { startIn: (tab.handle ?? root)! } : {}) });
    for (const other of tabs) {
      if (other !== tab && other.handle && (await other.handle.isSameEntry(handle))) {
        return toast(`${handle.name} is open in another tab. Close it first.`);
      }
    }
    await inOrder(async () => {
      const now = keptOf(tab);
      if (losesLook(tab.name, handle.name, now.rich)) toast('Formatting and images are left out. Only .ash notes keep them.');
      const content = contentOf(now);
      if (!isAsh(handle.name)) content.text = withoutPictures(content.text);
      const mtime = await writeFile(handle, content, tab.eol, tab.bom);
      Object.assign(tab, { handle, name: handle.name, dir: await parentOf(handle), mtime, saved: now, problem: null });
      fitType(tab);
    });
    await listSingle(handle);
    void applyLanguage(tab);
    void keepDraft(tab);
    if (isDirty(tab)) scheduleSave(tab);
    renderAll();
    void renderTree();
  } catch (e) {
    if (!isError(e, 'AbortError')) toast('The file could not be saved there.');
  }
}

// ---------- File menu ----------

async function tabFor(file: FileSystemFileHandle): Promise<Tab | undefined> {
  for (const tab of tabs) if (tab.handle && (await tab.handle.isSameEntry(file))) return tab;
  return undefined;
}

/** Without its folder, the browser does not let a file be renamed, copied beside itself or deleted. */
function fileMenu(anchor: HTMLElement, file: FileSystemFileHandle, dir: FileSystemDirectoryHandle | null) {
  const openAs = async (change: (tab: Tab) => void) => {
    if (!dir && !(await askRead(file))) return;
    await openHandle(file, dir);
    const tab = await tabFor(file);
    if (tab && tab === active) change(tab);
  };
  openMenu(anchor, [
    ...(dir ? [
      { label: 'Save as…', run: () => void saveCopy(file, dir) },
      { label: 'Rename…', run: () => void renameFile(file, dir) },
    ] : [{ label: 'Add its folder…', run: () => void openFolder(file) }]),
    { label: 'Open in hacker mode', run: () => void openAs((tab) => {
      if (tab.reading) setReading(tab, false);
      setHacker(true);
    }) },
    { label: 'Open in read mode', run: () => void openAs((tab) => setReading(tab, true)) },
    ...(dir ? [{ label: 'Delete…', danger: true, run: () => void deleteFile(file, dir) }] : []),
  ]);
}

/** Copies the file as it is, or only the text when a note becomes another type or the other way round. */
async function copyAs(file: FileSystemFileHandle, dir: FileSystemDirectoryHandle, name: string): Promise<FileSystemFileHandle> {
  if (isAsh(file.name) === isAsh(name)) return copyFile(file, dir, name);
  const { text, rich, eol, bom } = await readFile(file);
  const copy = await dir.getFileHandle(name, { create: true });
  await writeFile(copy, { text: isAsh(name) ? text.replace(/\r\n?/g, '\n') : withoutPictures(text) }, eol, bom);
  if (!isPlain(rich)) toast('Formatting and images are left out. Only .ash notes keep them.');
  return copy;
}

/** Saves a copy next to the original, usually as another file type, and opens it. */
async function saveCopy(file: FileSystemFileHandle, dir: FileSystemDirectoryHandle) {
  const name = await askName('Save as', file.name, true);
  if (!name || !validName(name)) return;
  if (name === file.name) return toast('Choose another name or file type for the copy.');
  const tab = await tabFor(file);
  if (tab) await save(tab);
  if (tab && isDirty(tab)) return toast('Save the file first, then make a copy.');
  try {
    const copy = await inOrder(async () => {
      if (await exists(dir, name)) throw new UnsupportedFile(`${name} already exists in that folder.`);
      return copyAs(file, dir, name);
    });
    await openHandle(copy, dir);
  } catch (e) {
    toast(e instanceof UnsupportedFile ? e.message : `${name} could not be saved.`);
  }
  void renderTree();
}

async function renameFile(file: FileSystemFileHandle, dir: FileSystemDirectoryHandle) {
  const tab = await tabFor(file);
  if (tab) {
    tab.dir = dir;
    return rename(tab);
  }
  const name = await askName('Rename file', file.name);
  if (!name || name === file.name || !validName(name)) return;
  try {
    await inOrder(async () => {
      if (name.toLowerCase() === file.name.toLowerCase()) throw new UnsupportedFile('Changing only capital letters is not supported yet.');
      if (await exists(dir, name)) throw new UnsupportedFile(`${name} already exists in that folder.`);
      if (losesLook(file.name, name, isAsh(file.name) ? (await readFile(file)).rich : undefined)) throw new UnsupportedFile(LOSES);
      await copyAs(file, dir, name);
      await dir.removeEntry(file.name);
    });
  } catch (e) {
    toast(e instanceof UnsupportedFile ? e.message : `The file could not be renamed to ${name}.`);
  }
  void renderTree();
}

async function deleteFile(file: FileSystemFileHandle, dir: FileSystemDirectoryHandle) {
  const answer = await ask(`Delete ${file.name}?`, 'It is removed from your computer for good. It does not go to the Trash or Recycle Bin.', [
    ['', 'Cancel'], ['delete', 'Delete file'],
  ]);
  if (answer !== 'delete') return;
  const tab = await tabFor(file);
  try {
    await inOrder(() => dir.removeEntry(file.name));
  } catch {
    return toast(`${file.name} could not be deleted.`);
  }
  if (tab) await dropTab(tab);
  void renderTree();
}

// ---------- Save folder ----------

async function pickFolder(): Promise<boolean> {
  try {
    const dir = await showDirectoryPicker({ id: 'papyrash', mode: 'readwrite', startIn: 'documents' });
    if (!(await askWrite(dir))) {
      toast('Papyrash needs permission to save in that folder.');
      return false;
    }
    root = dir;
    rootReady = true;
    for (const key of expanded) if (key.startsWith('default/')) expanded.delete(key);
    await dbSet('kv', 'root', dir);
    await tidyPlaces();
    void renderTree();
    tabs.forEach((t) => !t.handle && scheduleSave(t));
    return true;
  } catch (e) {
    if (!isError(e, 'AbortError')) toast('That folder could not be used. Try another one.');
    return false;
  }
}

async function reconnect() {
  if (root && !rootReady) {
    if (!(await askWrite(root))) return toast('The folder is still locked. Your text is kept as a backup copy.');
    rootReady = true;
  }
  if (active.problem === 'permission' && active.handle) {
    // Asking for the whole folder saves a question for every other file in it.
    if (!(await askWrite((await homeOf(active.handle)) ?? active.handle))) return toast('The file is still locked. Your text is kept as a backup copy.');
    active.problem = null;
  }
  void renderTree();
  await refresh();
  view.focus();
}

async function refresh() {
  for (const tab of [...tabs]) {
    if (tab.problem === 'permission' && tab.handle && (await canWrite(tab.handle))) tab.problem = null;
    await syncFromDisk(tab);
    if (isDirty(tab)) scheduleSave(tab);
  }
  renderAll();
}

// ---------- Drawing ----------

function renderAll() {
  renderTabs();
  renderBanner();
  renderSave();
  renderPosition();
  renderFormat();
  renderWords();
  $('s-edit').hidden = !active.reading;
  $('s-lang').textContent = isAsh(active.name) ? 'Papyrash note' : describe(active.name)?.name ?? 'Plain text';
  document.title = `${active.name} | Papyrash`;
  for (const row of document.querySelectorAll<HTMLElement>('.row.file')) markRow(row);
}

function renderTabs() {
  $('tabs').replaceChildren(
    ...tabs.map((tab) => {
      const name = el('button', { className: 'name', textContent: tab.name, title: `${tab.name}\nDouble-click to rename.` });
      if (tab.handle) void pathOf(tab.handle).then((path) => (name.title = `${path}\nDouble-click to rename.`));
      name.setAttribute('role', 'tab');
      name.setAttribute('aria-selected', String(tab === active));
      name.addEventListener('click', () => tab !== active && activate(tab));
      const close = el('button', { className: 'close', title: 'Close' });
      close.setAttribute('aria-label', `Close ${tab.name}`);
      close.addEventListener('click', () => void closeTab(tab));
      const box = el('div', { className: 'tab' }, name, close);
      box.dataset.id = tab.id;
      box.setAttribute('aria-selected', String(tab === active));
      box.classList.toggle('unsaved', isDirty(tab));
      box.addEventListener('auxclick', (e) => e.button === 1 && void closeTab(tab));
      return box;
    }),
  );
  document.querySelector('.tab[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// Delegated, because a click redraws the tabs and the second click lands on a new element.
$('tabs').addEventListener('dblclick', (e) => {
  const id = (e.target as Element).closest<HTMLElement>('.tab')?.dataset.id;
  const tab = tabs.find((t) => t.id === id);
  if (tab && !(e.target as Element).closest('.close')) void rename(tab);
});

function renderTab(tab: Tab) {
  const box = document.querySelector<HTMLElement>(`.tab[data-id="${tab.id}"]`);
  if (!box) return;
  box.classList.toggle('unsaved', isDirty(tab));
  if (box.firstChild!.textContent !== tab.name) renderAll();
}

function renderSave() {
  $('s-save').textContent = !isDirty(active)
    ? active.handle ? savedAt(active.mtime) : 'New note'
    : active.problem || (!active.handle && !rootReady) ? 'Not in a file yet' : 'Saving…';
}

/** "Saved at Today 3:42:56 PM", or "Saved at 28/12/2026 3:42:56 PM" for another day. */
function savedAt(mtime: number): string {
  if (!mtime) return 'Saved';
  const when = new Date(mtime);
  const today = when.toDateString() === new Date().toDateString();
  const day = today ? 'Today' : when.toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' });
  return `Saved at ${day} ${when.toLocaleTimeString('en-US')}`;
}

const formatKeys: Record<string, [name: string, key: string]> = {
  b: ['Bold', 'B'], i: ['Italic', 'I'], u: ['Underline', 'U'], s: ['Strikethrough', `${mac ? '⇧' : 'Shift+'}X`],
  1: ['Large heading', `${mac ? '⌥' : 'Alt+'}1`], 2: ['Medium heading', `${mac ? '⌥' : 'Alt+'}2`], 3: ['Small heading', `${mac ? '⌥' : 'Alt+'}3`],
};
const formatButtons = [...document.querySelectorAll<HTMLButtonElement>('#format [data-style], #format [data-level]')];
for (const b of formatButtons) {
  const { style, level } = b.dataset;
  const [name, key] = formatKeys[(style ?? level)!];
  b.title = `${name} (${mac ? '⌘' : 'Ctrl+'}${key})`;
  b.setAttribute('aria-label', name);
  b.addEventListener('mousedown', (e) => e.preventDefault()); // Keeps the cursor in the text.
  b.addEventListener('click', () => {
    (style ? toggleStyle(style as Style) : toggleHeading(Number(level) as Level))(view);
    view.focus();
  });
}

function renderFormat() {
  const note = !!richOf(view.state);
  $('format').hidden = !note || active.reading;
  if (!note) return;
  const styles = stylesAt(view.state);
  const level = levelAt(view.state);
  for (const b of formatButtons) {
    b.setAttribute('aria-pressed', String(b.dataset.style ? styles.includes(b.dataset.style as Style) : Number(b.dataset.level) === level));
  }
}

function renderPosition() {
  const { doc, selection } = view.state;
  const line = doc.lineAt(selection.main.head);
  const chosen = selection.ranges.reduce((n, r) => n + r.to - r.from, 0);
  $('s-pos').textContent = `Line ${line.number}, column ${selection.main.head - line.from + 1}${chosen ? ` (${chosen} selected)` : ''}`;
  $('s-copy-label').textContent = chosen ? 'Copy selection' : 'Copy file';
  $('s-copy').title = chosen ? 'Copy the selected text' : 'Copy all the text in this file';
}

/** Copies the selected text, or the whole file when nothing is selected. */
async function copyText() {
  const { state } = view;
  const chosen = state.selection.ranges.filter((r) => !r.empty).map((r) => state.sliceDoc(r.from, r.to));
  const text = withoutPictures(chosen.length ? chosen.join('\n') : textOf(active));
  view.focus();
  if (!text) return toast('There is nothing to copy yet.');
  try {
    const { main, ranges } = state.selection;
    if (richOf(state) && ranges.length === 1) {
      const html = toClipboard(sliceNote(state, main.empty ? 0 : main.from, main.empty ? state.doc.length : main.to));
      const as = (type: string, data: string) => ({ [type]: new Blob([data], { type }) });
      await navigator.clipboard.write([new ClipboardItem({ ...as('text/plain', text), ...as('text/html', html) })]);
    } else await navigator.clipboard.writeText(text);
    toast(chosen.length ? 'The selected text is copied.' : `All the text in ${active.name} is copied.`);
  } catch {
    toast('Copying was not allowed. Try again.');
  }
}

let wordTimer = 0;
const scheduleWords = () => {
  clearTimeout(wordTimer);
  wordTimer = window.setTimeout(renderWords, 300);
};
function renderWords() {
  const n = withoutPictures(view.state.doc.toString()).match(/\S+/g)?.length ?? 0;
  $('s-words').textContent = `${n.toLocaleString()} ${n === 1 ? 'word' : 'words'}`;
}

function renderBanner() {
  const bar = $('banner');
  const show = (text: string, ...buttons: [string, () => void][]) => {
    bar.replaceChildren(el('span', { textContent: text }), ...buttons.map(([label, run]) => {
      const b = el('button', { textContent: label });
      b.addEventListener('click', run);
      return b;
    }));
    bar.hidden = false;
  };
  const tab = active;
  if (tab.problem === 'conflict') {
    show(`${tab.name} was changed by another app while you had unsaved changes here.`,
      ['Use the version on disk', () => void inOrder(async () => replaceText(tab, await readFile(tab.handle!))).then(renderAll, () => toast('The file could not be read.'))],
      ['Keep my version', () => void inOrder(async () => {
        const disk = await readFile(tab.handle!);
        Object.assign(tab, { mtime: disk.mtime, problem: null });
      }).then(() => save(tab), () => toast('The file could not be read.'))]);
  } else if (tab.problem === 'missing') {
    show(`${tab.name} was moved or deleted outside Papyrash. Your text is still here.`,
      ['Save it again', () => {
        Object.assign(tab, { handle: null, dir: null, saved: null, problem: null });
        void save(tab).then(renderAll);
      }],
      ['Close tab', () => void closeTab(tab)]);
  } else if (tab.problem === 'failed') {
    show(`${tab.name} could not be saved. ${tab.error}`, ['Try again', () => {
      tab.problem = null;
      void save(tab);
    }], ['Save as…', () => void saveAs(tab)]);
  } else if (root && !rootReady) {
    show(`Papyrash needs your permission to use the folder "${root.name}" again. Until then, your text is kept as a backup copy.`,
      ['Allow access', () => void reconnect()], ['Choose another folder', () => void pickFolder().then(renderAll)]);
  } else if (tab.problem === 'permission') {
    show(`Papyrash needs your permission to open and save ${tab.name} where it is.`, ['Allow access', () => void reconnect()]);
  } else bar.hidden = true;
}

const rowFiles = new WeakMap<HTMLElement, FileSystemFileHandle>();
function markRow(row: HTMLElement) {
  const handle = rowFiles.get(row);
  row.classList.remove('current');
  if (handle && active.handle?.name === handle.name) {
    void handle.isSameEntry(active.handle).then((same) => row.classList.toggle('current', same));
  }
}

/** One folder in the left bar with its files below it, or the single files. */
interface Group {
  id: string;
  name: string;
  /** null for the single files. */
  dir: FileSystemDirectoryHandle | null;
}

function unfold(id: string) {
  if (folded.delete(id)) void dbSet('kv', 'folded', [...folded]);
}

function toggleFold(id: string) {
  if (!folded.delete(id)) folded.add(id);
  void dbSet('kv', 'folded', [...folded]);
  void renderTree();
}

function groupHead(group: Group): HTMLElement {
  const { id, name } = group;
  const fold = el('button', { className: 'fold', textContent: name, title: name });
  fold.dataset.key = id;
  fold.setAttribute('aria-expanded', String(!folded.has(id)));
  fold.addEventListener('click', () => toggleFold(id));
  const head = el('div', { className: 'group-head' }, fold);
  if (id === 'default') {
    head.classList.add('default');
    head.append(el('span', { className: 'note', textContent: 'Default' }));
  } else {
    const clear = el('button', { className: 'clear', textContent: 'Clear', title: 'Remove from this list. The files stay on your computer.' });
    clear.setAttribute('aria-label', `Remove ${name} from the list`);
    clear.addEventListener('click', () => void clearGroup(group));
    head.append(clear);
  }
  return head;
}

/** `path` is what people see on hover. `key` is unique, even when two folders have the same name. */
async function folderRows(dir: FileSystemDirectoryHandle, parent: string, path: string, depth = 0): Promise<HTMLElement[]> {
  const rows: HTMLElement[] = [];
  for (const entry of await listDir(dir)) {
    const key = `${parent}/${entry.name}`;
    const title = fullPath(entry) ?? `${path}/${entry.name}`;
    if (entry.kind === 'file') {
      rows.push(fileRow(entry as FileSystemFileHandle, dir, key, depth, title));
      continue;
    }
    const isOpen = expanded.has(key);
    const row = el('button', { className: 'row dir', textContent: entry.name, title });
    row.dataset.key = key;
    row.style.setProperty('--depth', String(depth));
    row.setAttribute('aria-expanded', String(isOpen));
    row.addEventListener('click', () => {
      if (!expanded.delete(key)) expanded.add(key);
      void renderTree();
    });
    rows.push(row);
    if (isOpen) rows.push(...await folderRows(entry as FileSystemDirectoryHandle, key, title, depth + 1));
  }
  return rows;
}

function fileRow(file: FileSystemFileHandle, dir: FileSystemDirectoryHandle | null, key: string, depth: number, title: string): HTMLElement {
  const row = el('button', { className: 'row file', textContent: file.name, title });
  row.dataset.key = key;
  row.style.setProperty('--depth', String(depth));
  rowFiles.set(row, file);
  row.addEventListener('click', async () => {
    if (onPhone) toggleFiles(); // The list covers the text there.
    if (dir || (await askRead(file))) await openHandle(file, dir);
  });
  const more = el('button', { className: 'more', textContent: '⋮', title: 'More' });
  more.setAttribute('aria-label', `More actions for ${file.name}`);
  more.setAttribute('aria-haspopup', 'menu');
  more.addEventListener('click', () => fileMenu(more, file, dir));
  const item = el('div', { className: 'item' }, row, more);
  item.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    fileMenu(more, file, dir);
  });
  return item;
}

const emptyRow = (text: string) => el('div', { className: 'empty', textContent: text });

async function groupRows(group: Group): Promise<HTMLElement[]> {
  const { dir } = group;
  if (!dir) return Promise.all(singles.map(async (file, i) => fileRow(file, null, `singles/${i}`, 0, await pathOf(file))));
  try {
    if (dir === root ? !rootReady : !(await canRead(dir))) {
      const row = emptyRow('Waiting for access');
      if (dir !== root) {
        const allow = el('button', { textContent: 'Allow access' });
        allow.addEventListener('click', () => void allowFolder(dir));
        row.append(allow);
      }
      return [row];
    }
    const rows = await folderRows(dir, group.id, dir.name);
    return rows.length ? rows : [emptyRow('No files yet')];
  } catch {
    return [emptyRow('This folder cannot be read. It may have been moved or deleted.')];
  }
}

let treeRun = 0;
async function renderTree() {
  $('files').hidden = !settings.files;
  if (!root || !settings.files) return;
  const run = ++treeRun;
  const groups: Group[] = [
    { id: 'default', name: root.name, dir: root },
    ...folders.map(({ id, dir }) => ({ id, name: dir.name, dir })),
    ...(singles.length ? [{ id: 'singles', name: 'Single files', dir: null }] : []),
  ];
  const boxes = await Promise.all(groups.map(async (group) =>
    el('section', { className: 'group' }, groupHead(group), ...(folded.has(group.id) ? [] : await groupRows(group)))));
  if (run !== treeRun) return;
  const tree = $('tree');
  // Drawing again replaces every row, so keep the keyboard where it was.
  const focused = tree.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined;
  tree.replaceChildren(...boxes);
  if (focused) [...tree.querySelectorAll<HTMLElement>('[data-key]')].find((n) => n.dataset.key === focused)?.focus();
  if (active) tree.querySelectorAll<HTMLElement>('.row.file').forEach(markRow);
}

// ---------- Look and settings ----------

const systemDark = matchMedia('(prefers-color-scheme: dark)');
const isNight = () => settings.theme === 'night' || (settings.theme === 'auto' && systemDark.matches);

function applyTheme() {
  document.documentElement.dataset.theme = isNight() ? 'night' : 'day';
  document.querySelector('meta[name="theme-color"]')!.setAttribute('content', settings.hacker ? '#000000' : isNight() ? '#131516' : '#e4e5e2');
  const other = isNight() ? 'Switch to day' : 'Switch to night';
  $('s-theme').title = other;
  $('s-theme').setAttribute('aria-label', other);
  redrawMinimap();
}

/** The minimap copies the text colours once, so it is rebuilt when they change. */
function redrawMinimap() {
  if (!view || !look().minimap) return;
  view.dispatch({ effects: viewEffects({ ...look(), minimap: false }, readingLook()) });
  view.dispatch({ effects: viewEffects(look(), readingLook()) });
}

function setTheme(theme: Settings['theme']) {
  settings.theme = theme;
  applyTheme();
  void keepSettings();
}

const currentSize = () => (settings.hacker ? settings.hackerSize : settings.size);
const resetSize = () => setSize(settings.hacker ? DEFAULT_HACKER_SIZE : DEFAULT_SIZE);

function setSize(wanted: number) {
  const size = Math.min(48, Math.max(9, Math.round(wanted)));
  if (settings.hacker) settings.hackerSize = size;
  else settings.size = size;
  const place = view?.scrollSnapshot();
  document.documentElement.style.setProperty('--size', `${size}px`);
  $('s-zoom').textContent = `${size} px`;
  if (view) {
    view.requestMeasure();
    view.dispatch({ effects: place });
  }
  void keepSettings();
}

/** Redraws the editor after hacker mode, full screen or read mode changes, keeping the cursor in view. */
function applyLook() {
  const on = settings.hacker;
  document.documentElement.toggleAttribute('data-hacker', on);
  document.documentElement.toggleAttribute('data-full', full);
  $('s-hacker').setAttribute('aria-pressed', String(on));
  $('s-hacker').title = on ? 'Leave hacker mode' : 'Green text on black';
  $('s-full').title = full ? 'Leave full screen' : 'Full screen';
  $('s-full').setAttribute('aria-label', $('s-full').title);
  $('s-edit').hidden = !active.reading;
  renderFormat();
  view.dispatch({ effects: viewEffects(look(), readingLook()) });
  applyTheme();
  setSize(currentSize());
  view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: 'nearest', yMargin: 40 }) });
  view.focus();
}

function setHacker(on: boolean) {
  if (on === settings.hacker) return;
  settings.hacker = on;
  applyLook();
  void keepSettings();
}

/** In hacker mode, full screen also hides the tabs, files and status line. */
function setFull(on: boolean) {
  if (on === full) return;
  full = on;
  applyLook();
  if (inApp) return void setFullScreen(on).catch(() => {});
  if (on) {
    // If the browser refuses, the clean layout still fills the window.
    document.documentElement.requestFullscreen({ navigationUI: 'hide' }).then(
      () => (full ? undefined : document.exitFullscreen()), () => {},
    );
  } else if (document.fullscreenElement) void document.exitFullscreen();
}

function setReading(tab: Tab, on: boolean) {
  tab.reading = on;
  if (tab === active) applyLook();
  void keepDraft(tab);
}

async function openSettings() {
  const folder = el('button', { type: 'button', textContent: 'Change…' });
  const folderField = () => field('Save folder', `${root?.name ?? 'None'}. New notes go here. Existing files stay where they are.`, folder);
  folder.addEventListener('click', (e) => {
    e.preventDefault();
    void pickFolder().then((ok) => {
      if (!ok) return;
      renderAll();
      void openSettings();
    });
  });
  const defaultField = async () => {
    const button = el('button', { type: 'button', textContent: 'Make default' });
    const row = field('Default text editor', 'Open text, Markdown and .ash files with Papyrash when you double-click them.', button);
    const done = () => button.replaceWith(el('span', { textContent: 'Papyrash' }));
    button.addEventListener('click', async (e) => {
      e.preventDefault();
      button.disabled = true;
      try {
        if ((await makeDefault()) === 'settings') toast('In the window that opened, choose Papyrash for .txt and .md.');
        else {
          done();
          toast('Papyrash now opens your text files.');
        }
      } catch (e) {
        toast(`Papyrash could not become the default. ${(e as Error).message}`);
      }
      button.disabled = false;
    });
    if (await isDefault().catch(() => false)) done();
    return row;
  };
  const choose = (options: [string, string][], value: string, change: (v: string) => void) => {
    const s = el('select');
    options.forEach(([v, label]) => s.append(new Option(label, v, false, v === value)));
    s.addEventListener('change', () => change(s.value));
    return s;
  };
  const toggle = (key: keyof ViewSettings) => {
    const box = el('input', { type: 'checkbox', checked: settings[key] });
    box.addEventListener('change', () => {
      settings[key] = box.checked;
      view.dispatch({ effects: viewEffects(look(), readingLook()) });
      void keepSettings();
    });
    return box;
  };
  const keys = el('dl');
  const mod = mac ? '⌘' : 'Ctrl+';
  const alt = mac ? '⌥⇧' : 'Alt+Shift+';
  for (const [what, how] of [
    ['New note', `${mod}N or ${alt}N`], ['Close tab', `${mod}W or ${alt}W`],
    ['Reopen closed tab', `${mod}${mac ? '⇧' : 'Shift+'}T or ${alt}T`],
    ['Next or previous tab', 'Ctrl+Tab, Ctrl+Shift+Tab'], ['Go to tab 1 to 9', `${mod}1 to ${mod}9`],
    ['Open file', `${mod}O`], ['Save now, or name a new note', `${mod}S`], ['Save as', `${mod}${mac ? '⇧' : 'Shift+'}S`],
    ['Find and replace', `${mod}F`], ['Go to line', 'Ctrl+G'], ['Select next match', `${mod}D`],
    ['Text size', `${mod}+ , ${mod}- , ${mod}0`], ['Show files', `${mod}\\`],
    ['Hacker mode', `${mod}${mac ? '⇧' : 'Shift+'}Enter`], ['Full screen', `${mod}${mac ? '⇧' : 'Shift+'}F, Esc to leave`],
    ['In .ash notes: bold, italic, underline', `${mod}B, ${mod}I, ${mod}U`], ['In .ash notes: strikethrough', `${mod}${mac ? '⇧' : 'Shift+'}X`],
    ['In .ash notes: headings', `${mod}${mac ? '⌥' : 'Alt+'}1 to 3`],
    ['Day or night', `${mod}${mac ? '⇧' : 'Shift+'}L`], ['Settings', `${mod},`],
  ]) keys.append(el('dt', { textContent: what }), el('dd', { textContent: how }));

  await sheet('Settings',
    folderField(),
    field('Appearance', '', choose([['auto', 'Match system'], ['day', 'Day'], ['night', 'Night']], settings.theme, (v) => setTheme(v as Settings['theme']))),
    field('New notes are', 'Used by the + button and the new note shortcut.', choose(FILE_TYPES.map(([ext, label]) => [ext, `${label} (.${ext})`]), settings.ext, (v) => {
      settings.ext = v;
      void keepSettings();
    })),
    ...(inApp && !onPhone ? [await defaultField()] : []),
    field('Wrap long lines', '', toggle('wrap')),
    field('Line numbers', '', toggle('lineNumbers')),
    field('Minimap', '', toggle('minimap')),
    el('details', {}, el('summary', { textContent: 'Keyboard shortcuts' }), keys,
      ...(inApp ? [] : [el('p', { textContent: `In a normal browser tab, the browser keeps ${mod}N, ${mod}W and ${mod}${mac ? '⇧' : 'Shift+'}T for itself. Install Papyrash to use them, or use the second shortcut.` })])),
    el('section', { className: 'about' },
      el('strong', { textContent: 'Papyrash' }),
      el('span', { textContent: `Version ${version} "${versionName}"` }),
      el('span', { textContent: `© 2026 ${author}. MIT licence.` })));
  if (!dialogOpen()) view.focus();
}

// ---------- Input ----------

function onKey(e: KeyboardEvent) {
  if (dialogOpen() || $('menu').matches(':popover-open')) return;
  const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  const plain = mod && !e.altKey && !e.shiftKey;
  const shift = mod && !e.altKey && e.shiftKey;
  const alt = e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey;
  const k = e.key.toLowerCase();
  let run: (() => unknown) | undefined;
  if ((plain && k === 'n') || (alt && e.code === 'KeyN')) run = () => newTab();
  else if ((plain && k === 'w') || (alt && e.code === 'KeyW')) run = () => closeTab(active);
  else if ((shift && k === 't') || (alt && e.code === 'KeyT')) run = reopenClosed;
  else if (plain && k === 't') run = () => newTab();
  else if (e.ctrlKey && e.key === 'Tab') run = () => step(e.shiftKey ? -1 : 1);
  else if (plain && /^[1-9]$/.test(k)) run = () => activate(tabs[k === '9' ? tabs.length - 1 : Math.min(+k, tabs.length) - 1]);
  else if (plain && k === 'o') run = openPicker;
  else if (plain && k === 's') run = () => (active.handle ? save(active) : rename(active));
  else if (shift && k === 's') run = () => saveAs(active);
  else if (mod && !e.altKey && (k === '=' || k === '+')) run = () => setSize(currentSize() + 1);
  else if (mod && !e.altKey && (k === '-' || k === '_')) run = () => setSize(currentSize() - 1);
  else if (plain && k === '0') run = resetSize;
  else if (plain && k === '\\') run = toggleFiles;
  else if (shift && k === 'enter') run = () => setHacker(!settings.hacker);
  else if (shift && k === 'f') run = () => setFull(!full);
  // Escape first closes the search bar if it is open.
  else if (full && k === 'escape' && !document.querySelector('.cm-panel')) run = () => setFull(false);
  else if (shift && k === 'l') run = () => setTheme(isNight() ? 'day' : 'night');
  else if (plain && k === ',') run = openSettings;
  if (!run) return;
  e.preventDefault();
  e.stopPropagation();
  void run();
}

function toggleFiles() {
  settings.files = !settings.files;
  void keepSettings();
  void renderTree();
}

let wheel = 0;
function onWheel(e: WheelEvent) {
  if (!(e.ctrlKey || (mac && e.metaKey))) return; // A trackpad pinch arrives as ctrl + wheel.
  e.preventDefault();
  wheel += e.deltaY;
  const notch = Math.abs(e.deltaY) >= 50 ? 50 : 12;
  if (Math.abs(wheel) < notch) return;
  setSize(currentSize() - Math.sign(wheel));
  wheel = 0;
}

const MAX_IMAGES = 200 * 1024 * 1024;
const imagesIn = (data: DataTransfer | null) => [...(data?.files ?? [])].filter((f) => f.type.startsWith('image/'));
const canAddImages = () => !!richOf(view.state) && !view.state.readOnly;

async function addImages(files: File[]) {
  const tab = active;
  for (const file of files) {
    const used = new Set(richOf(stateOf(tab))?.pictures.map((p) => p.id));
    const total = [...used].reduce((sum, id) => sum + (pictureData(id)?.blob.size ?? 0), 0);
    if (total > MAX_IMAGES) return toast('This note already holds 200 MB of images. Start another note for more.');
    const picture = await importPicture(file).catch(() => null);
    if (!picture) toast(`${file.name || 'This image'} could not be read. PNG, JPEG, GIF, WebP and SVG work.`);
    else if (tab !== active || !canAddImages()) return toast('The image was not added, because you moved to another file.');
    else insertPicture(view, picture);
  }
  view.focus();
}

function chooseImages() {
  const input = el('input', { type: 'file', accept: 'image/*', multiple: true });
  input.addEventListener('change', () => void addImages([...(input.files ?? [])]));
  input.click();
}

/** Text from Word and similar also brings a picture of itself. There the text wins. */
function onPaste(e: ClipboardEvent) {
  const images = imagesIn(e.clipboardData);
  const has = (type: string) => !!e.clipboardData?.getData(type);
  if (!images.length || !canAddImages() || (has('text/plain') && has('text/html'))) return;
  e.preventDefault();
  e.stopPropagation();
  void addImages(images);
}

async function onDrop(e: DragEvent) {
  const items = [...(e.dataTransfer?.items ?? [])].filter((i) => i.kind === 'file');
  if (!items.length) return;
  e.preventDefault();
  e.stopPropagation();
  const images = imagesIn(e.dataTransfer);
  if (images.length === items.length && canAddImages() && view.dom.contains(e.target as Node)) {
    view.dispatch({ selection: { anchor: view.posAtCoords({ x: e.clientX, y: e.clientY }, false) } });
    return addImages(images);
  }
  // The handles have to be requested before the first await.
  if (inApp) return toast('Use Open to open files, or right-click a file on your computer and open it with Papyrash.');
  const handles = await Promise.all(items.map((i) => i.getAsFileSystemHandle()));
  for (const h of handles) if (h?.kind === 'file') await openFrom(h as FileSystemFileHandle);
}

// ---------- Start ----------

async function start() {
  const [stored, session] = await Promise.all([
    dbAll<StoredTab>('tabs'), dbGet<{ order: string[]; active?: string }>('kv', 'session'),
  ]);
  await restorePictures(new Set(stored.flatMap((t) => t.rich?.pictures.map((p) => p.id) ?? [])));
  const order = session?.order ?? [];
  const place = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length);
  tabs = stored.sort((a, b) => place(a.id) - place(b.id)).map(makeTab);
  view = new EditorView({ parent: $('editor') });
  $('welcome').hidden = true;
  $('app').hidden = false;
  if (tabs.length) activate(tabs.find((t) => t.id === session?.active) ?? tabs[0]);
  else newTab();
  applyLook();

  window.addEventListener('keydown', onKey, true);
  window.addEventListener('wheel', onWheel, { passive: false, capture: true });
  window.addEventListener('dragover', (e) => e.dataTransfer?.types.includes('Files') && e.preventDefault(), true);
  window.addEventListener('drop', (e) => void onDrop(e), true);
  window.addEventListener('focus', () => {
    void refresh();
    void renderTree();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return;
    for (const tab of tabs) {
      if (tab.draftTimer) void keepDraft(tab);
      if (isDirty(tab)) void save(tab);
    }
  });
  window.addEventListener('beforeunload', (e) => {
    const pending = tabs.filter((t) => t.draftTimer);
    pending.forEach((t) => void keepDraft(t));
    if (pending.length) e.preventDefault();
  });

  view.contentDOM.addEventListener('paste', onPaste, true);
  $('add-image').addEventListener('click', chooseImages);
  $('new-tab').addEventListener('click', () => newTab());
  $('toggle-files').addEventListener('click', toggleFiles);
  $('new-file').addEventListener('click', newFileMenu);
  $('open').addEventListener('click', openChoices);
  $('s-zoom').addEventListener('click', resetSize);
  $('s-copy').addEventListener('click', () => void copyText());
  $('s-hacker').addEventListener('click', () => setHacker(!settings.hacker));
  $('s-full').addEventListener('click', () => setFull(!full));
  $('s-edit').addEventListener('click', () => setReading(active, false));
  // The browser itself handles Escape in full screen, so follow it out.
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement) setFull(false);
  });
  if (inApp) {
    // The window's own buttons can leave full screen too.
    window.addEventListener('resize', () => full && void isFullScreen().then((on) => on || setFull(false)));
    await onClosing(finishWriting);
  }
  $('s-theme').addEventListener('click', () => setTheme(isNight() ? 'day' : 'night'));
  $('s-settings').addEventListener('click', () => void openSettings());

  void renderTree();
  await refresh();
  // Files opened from Finder or Explorer once the app is installed.
  if (inApp) return onOpened(openFrom);
  window.launchQueue?.setConsumer(async (params) => {
    for (const h of params.files) if (h.kind === 'file') await openFrom(h as FileSystemFileHandle);
  });
}

/** Called just before the app closes. */
const finishWriting = () => Promise.all(tabs.map(async (tab) => {
  await keepDraft(tab);
  if (isDirty(tab) && (tab.handle || root)) await save(tab);
}));

function welcome(text?: string, button?: string, run?: () => Promise<boolean>) {
  $('welcome').hidden = false;
  if (text) $('welcome-text').textContent = text;
  const b = $<HTMLButtonElement>('welcome-pick');
  b.hidden = !!text && !button;
  $('welcome-note').hidden = !!text;
  if (button) b.textContent = button;
  if (run) b.onclick = () => void run().then((ok) => (ok ? start() : undefined));
}

async function boot() {
  if (onPhone) Object.assign(settings, { files: false, minimap: false, lineNumbers: false }); // There is little room.
  Object.assign(settings, await dbGet<Partial<Settings>>('kv', 'settings'));
  folded = new Set(await dbGet<string[]>('kv', 'folded'));
  folders = (await dbGet<typeof folders>('kv', 'folders')) ?? [];
  singles = (await dbGet<typeof singles>('kv', 'singles')) ?? [];
  applyTheme();
  setSize(currentSize());
  systemDark.addEventListener('change', applyTheme);
  if (!('showDirectoryPicker' in window)) {
    return welcome('Papyrash saves straight to a folder on your computer, which this browser does not support. Open it in Chrome, Edge or another Chromium browser.');
  }
  root = (await dbGet<FileSystemDirectoryHandle>('kv', 'root')) ?? null;
  if (!root && onPhone) await pickFolder(); // There is only one, so there is nothing to ask.
  if (!root) return welcome(undefined, undefined, pickFolder);
  rootReady = await canWrite(root);
  await start();
}

if (import.meta.env.PROD && !inApp && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => toast('Offline use could not be set up.'));
}

// Chromium offers this when the app can be installed and is not installed yet.
let installPrompt: InstallPromptEvent | null = null;
const installButtons = document.querySelectorAll<HTMLButtonElement>('.install');
const showInstall = (on: boolean) => installButtons.forEach((b) => (b.hidden = !on));
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  showInstall(true);
});
window.addEventListener('appinstalled', () => showInstall(false));
installButtons.forEach((b) => b.addEventListener('click', () => {
  // The prompt can only be used once. Chromium sends a new event if it is offered again.
  void installPrompt?.prompt();
  installPrompt = null;
  showInstall(false);
}));

// One window at a time. Two windows saving the same tabs would overwrite each other.
void navigator.locks.request('papyrash-window', { ifAvailable: true }, (lock) => {
  if (lock) {
    void boot();
    return new Promise(() => {});
  }
  welcome('Papyrash is already open in another window. Close that one and this window will take over.');
  void navigator.locks.request('papyrash-window', () => {
    location.reload();
  });
  return undefined;
});
