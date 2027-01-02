// The installable apps for Mac, Windows, Linux and phones. They have no browser file access, so this
// file offers the same file handles and pickers, backed by the small Rust part in src-tauri.
// The rest of Papyrash works with handles and does not know which of the two it got.
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export const inApp = isTauri();
/** Phone apps keep notes in their own folder, and cannot choose other places yet. */
export const onPhone = inApp && /Android|iPhone|iPad/.test(navigator.userAgent);

interface Stat { dir: boolean; size: number; mtime: number }
type StartIn = { startIn?: unknown; suggestedName?: string };

/** Rust answers with the same error names as the browser, such as NotFoundError. */
async function call<T>(command: string, args?: Parameters<typeof invoke>[1], options?: Parameters<typeof invoke>[2]): Promise<T> {
  try {
    return await invoke<T>(command, args, options);
  } catch (e) {
    const { name, message } = (typeof e === 'object' && e ? e : { message: String(e) }) as { name?: string; message: string };
    throw new DOMException(message, name ?? 'UnknownError');
  }
}

const separator = (path: string) => (/^([a-z]:)?\\/i.test(path) ? '\\' : '/');
const nameOf = (path: string) => path.split(separator(path)).filter(Boolean).at(-1) ?? path;
const join = (dir: string, name: string) => {
  if (!name || name === '.' || name === '..' || /[/\\]/.test(name)) throw new TypeError('Name is not allowed.');
  return dir.endsWith(separator(dir)) ? dir + name : dir + separator(dir) + name;
};

/** Only plain fields, so the browser's storage can keep a handle. `revive` makes it work again. */
class AppHandle {
  readonly name: string;
  constructor(readonly kind: 'file' | 'directory', readonly path: string) {
    this.name = nameOf(path);
  }
  async isSameEntry(other: unknown) {
    return other instanceof AppHandle && other.kind === this.kind && other.path === this.path;
  }
  async queryPermission() {
    return (await call<boolean>('allowed', { path: this.path })) ? 'granted' : 'prompt';
  }
  async requestPermission(): Promise<string> {
    if ((await this.queryPermission()) === 'granted') return 'granted';
    // Access is only ever given by choosing something in the system's own window.
    const chosen = this.kind === 'file'
      ? (await call<string[]>('pick_files', { near: this.path }))[0]
      : await call<string | null>('pick_folder', { near: this.path });
    return chosen ? this.queryPermission() : 'denied';
  }
}

class AppFile extends AppHandle {
  constructor(path: string) { super('file', path); }
  /** Reads the content only when asked for, because most calls just want the time it last changed. */
  async getFile() {
    const { size, mtime, dir } = await call<Stat>('stat', { path: this.path });
    if (dir) throw new DOMException('This is a folder.', 'TypeMismatchError');
    return {
      name: this.name, size, lastModified: mtime,
      arrayBuffer: () => call<ArrayBuffer>('read_file', { path: this.path }),
    };
  }
  /** Like in Chromium, nothing reaches the file until close, and then all of it at once. */
  async createWritable() {
    const parts: ArrayBuffer[] = [];
    return {
      write: async (data: string | { arrayBuffer(): Promise<ArrayBuffer> }) => {
        parts.push(await (typeof data === 'string' ? new Blob([data]) : data).arrayBuffer());
      },
      close: async () => {
        const all = new Uint8Array(await new Blob(parts).arrayBuffer());
        await call('write_file', all, { headers: { path: encodeURIComponent(this.path) } });
      },
      abort: async () => void (parts.length = 0),
    };
  }
}

class AppFolder extends AppHandle {
  constructor(path: string) { super('directory', path); }
  private async child(name: string, dir: boolean, create = false) {
    const path = join(this.path, name);
    if (create) await call('create', { path, dir });
    const stat = await call<Stat>('stat', { path });
    if (stat.dir !== dir) throw new DOMException(`${name} is not a ${dir ? 'folder' : 'file'}.`, 'TypeMismatchError');
    return path;
  }
  async getFileHandle(name: string, options?: { create?: boolean }) {
    return new AppFile(await this.child(name, false, options?.create));
  }
  async getDirectoryHandle(name: string, options?: { create?: boolean }) {
    return new AppFolder(await this.child(name, true, options?.create));
  }
  async removeEntry(name: string) {
    await call('remove_file', { path: join(this.path, name) });
  }
  async* values() {
    for (const { name, dir } of await call<{ name: string; dir: boolean }[]>('list', { path: this.path })) {
      yield dir ? new AppFolder(join(this.path, name)) : new AppFile(join(this.path, name));
    }
  }
  async resolve(inner: unknown) {
    if (!(inner instanceof AppHandle)) return null;
    const sep = separator(this.path);
    const base = this.path.endsWith(sep) ? this.path : this.path + sep;
    if (inner.path === this.path) return [];
    return inner.path.startsWith(base) ? inner.path.slice(base.length).split(sep) : null;
  }
}

/** Handles come back from the browser's storage as plain objects. */
export function revive<T>(value: T): T {
  if (!inApp || !value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(revive) as T;
  const { kind, path } = value as { kind?: string; path?: string };
  if (typeof path === 'string' && kind) return (kind === 'file' ? new AppFile(path) : new AppFolder(path)) as T;
  for (const key of ['handle', 'dir']) if (key in value) Object.assign(value, { [key]: revive((value as Record<string, unknown>)[key]) });
  return value;
}

/** The full path, which only the apps know. */
export const fullPath = (handle: unknown) => (handle instanceof AppHandle ? handle.path : null);

const chosen = <T>(path: T | null | undefined): T => {
  if (!path) throw new DOMException('Nothing was chosen.', 'AbortError');
  return path;
};
const near = (options?: StartIn) => (options?.startIn instanceof AppHandle ? options.startIn.path : null);

if (inApp) {
  Object.assign(window, {
    showDirectoryPicker: async (o?: StartIn) => new AppFolder(chosen(await call<string | null>('pick_folder', { near: near(o) }))),
    showOpenFilePicker: async (o?: StartIn) => {
      const paths = await call<string[]>('pick_files', { near: near(o) });
      return chosen(paths.length ? paths : null).map((p) => new AppFile(p));
    },
    showSaveFilePicker: async (o?: StartIn) =>
      new AppFile(chosen(await call<string | null>('pick_save', { near: near(o), name: o?.suggestedName ?? '' }))),
  });
}

/** Files opened from Finder or Explorer, at the start or later. */
export async function onOpened(open: (file: FileSystemFileHandle) => Promise<unknown>) {
  const take = async () => {
    for (const path of await call<string[]>('take_opened')) await open(new AppFile(path) as unknown as FileSystemFileHandle);
  };
  await listen('opened', () => void take());
  await take();
}

/** The app waits for `finish` before it closes, but not forever. */
export const onClosing = (finish: () => Promise<unknown>) =>
  listen('closing', () => void finish().catch(() => {}).then(() => call('quit')));

/** Whether the system opens text files and notes with Papyrash. Windows does not tell. */
export const isDefault = () => call<boolean>('is_default');
/** "settings" means the system's own settings are open now, because only the person can choose there. */
export const makeDefault = () => call<'done' | 'settings'>('make_default');

export const setFullScreen = (on: boolean) => call<void>('set_full_screen', { on });
export const isFullScreen = () => call<boolean>('is_full_screen');
