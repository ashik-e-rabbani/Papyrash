// Everything that touches the disk lives here. To ship a desktop version later,
// this is the file to replace.

export type Eol = 'lf' | 'crlf' | 'mixed';

export interface Loaded {
  text: string;
  mtime: number;
  eol: Eol;
  bom: boolean;
}

export class UnsupportedFile extends Error {}

const MAX_BYTES = 30 * 1024 * 1024;

function detectEol(text: string): Eol {
  const crlf = text.split('\r\n').length - 1;
  const cr = text.split('\r').length - 1;
  const lf = text.split('\n').length - 1;
  if (cr === 0) return 'lf';
  return crlf === cr && crlf === lf ? 'crlf' : 'mixed';
}

/** Text as the editor holds it. Mixed line endings are kept untouched. */
export const toEditor = (text: string, eol: Eol) => (eol === 'crlf' ? text.replaceAll('\r\n', '\n') : text);

const toDisk = (text: string, eol: Eol, bom: boolean) =>
  (bom ? '\uFEFF' : '') + (eol === 'crlf' ? text.replaceAll('\n', '\r\n') : text);

export async function readFile(handle: FileSystemFileHandle): Promise<Loaded> {
  const file = await handle.getFile();
  if (file.size > MAX_BYTES) throw new UnsupportedFile(`${file.name} is larger than 30 MB.`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  let raw: string;
  try {
    raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new UnsupportedFile(`${file.name} is not UTF-8 text, so it was left alone.`);
  }
  if (raw.includes('\0')) throw new UnsupportedFile(`${file.name} looks like a binary file, so it was left alone.`);
  const bom = raw.startsWith('\uFEFF');
  if (bom) raw = raw.slice(1);
  const eol = detectEol(raw);
  return { text: toEditor(raw, eol), mtime: file.lastModified, eol, bom };
}

/** Writes the file and returns its new modified time. Chromium swaps the file in only once the write is complete. */
export async function writeFile(handle: FileSystemFileHandle, text: string, eol: Eol, bom: boolean): Promise<number> {
  const out = await handle.createWritable();
  try {
    await out.write(toDisk(text, eol, bom));
    await out.close();
  } catch (e) {
    await out.abort().catch(() => {});
    throw e;
  }
  return (await handle.getFile()).lastModified;
}

export const canWrite = async (h: FileSystemHandle) => (await h.queryPermission({ mode: 'readwrite' })) === 'granted';

export const canRead = async (h: FileSystemHandle) => (await h.queryPermission({ mode: 'read' })) === 'granted';

/** Only works from a click or a key press. */
export async function askRead(h: FileSystemHandle): Promise<boolean> {
  try {
    return (await canRead(h)) || (await h.requestPermission({ mode: 'read' })) === 'granted';
  } catch {
    return false;
  }
}

/** Only works from a click or a key press. */
export async function askWrite(h: FileSystemHandle): Promise<boolean> {
  try {
    return (await canWrite(h)) || (await h.requestPermission({ mode: 'readwrite' })) === 'granted';
  } catch {
    return false;
  }
}

export const isError = (e: unknown, name: string) => e instanceof DOMException && e.name === name;

export async function exists(dir: FileSystemDirectoryHandle, name: string): Promise<boolean> {
  try {
    await dir.getFileHandle(name);
    return true;
  } catch (e) {
    if (isError(e, 'NotFoundError')) return false;
    if (isError(e, 'TypeMismatchError')) return true; // a folder has that name
    throw e;
  }
}

/** Creates an empty file without ever reusing an existing one: "Note.txt", "Note 2.txt", ... */
export async function createUnique(dir: FileSystemDirectoryHandle, name: string): Promise<FileSystemFileHandle> {
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let candidate = name;
  for (let n = 2; await exists(dir, candidate); n++) candidate = `${base} ${n}${ext}`;
  return dir.getFileHandle(candidate, { create: true });
}

/** Copies the bytes as they are. The new name must be free. */
export async function copyFile(from: FileSystemFileHandle, dir: FileSystemDirectoryHandle, name: string): Promise<FileSystemFileHandle> {
  const source = await from.getFile();
  const copy = await dir.getFileHandle(name, { create: true });
  const out = await copy.createWritable();
  try {
    await out.write(source);
    await out.close();
  } catch (e) {
    await out.abort().catch(() => {});
    throw e;
  }
  return copy;
}

export async function listDir(dir: FileSystemDirectoryHandle): Promise<FileSystemHandle[]> {
  const out: FileSystemHandle[] = [];
  for await (const entry of dir.values()) if (!entry.name.startsWith('.')) out.push(entry);
  const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  return out.sort((a, b) =>
    a.kind === b.kind ? order.compare(a.name, b.name) : a.kind === 'directory' ? -1 : 1,
  );
}
