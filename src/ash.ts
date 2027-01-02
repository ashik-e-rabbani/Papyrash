// The .ash file: an ordinary ZIP with the note as a small web page, its images,
// and a format number. Nothing here is specific to the editor.
import { type Level, type Picture, PICTURE, PLAIN, type Rich, type Style, STYLES } from './rich';
import { addPicture, crc32, pictureData, typeOf } from './pictures';

const FORMAT = 1;
const MAX_TEXT = 60 * 1024 * 1024;

export class BadNote extends Error {}

export interface Note { text: string; rich: Rich }

export const isAsh = (name: string) => /\.ash$/i.test(name);

// ---------- Web page <-> note ----------

const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('\0', '\uFFFD').replaceAll('\r', '');

/** The body only. `rich` must be clean, see rich.ts. */
export function toHtml({ text, rich }: Note): string {
  const heads = new Map(rich.heads);
  const pictures = new Map(rich.pictures.map((p) => [p.at, p]));
  // Every position where the style changes, so each run of text has one set of styles.
  const edges = new Map<number, Style[]>();
  for (const s of STYLES) for (const span of rich.spans[s]) for (const at of span) edges.set(at, [...(edges.get(at) ?? []), s]);
  for (const at of pictures.keys()) for (const edge of [at, at + 1]) if (!edges.has(edge)) edges.set(edge, []);
  const cuts = [...edges.keys()].sort((a, b) => a - b);
  let next = 0;
  let start = 0;
  return text.split('\n').map((line) => {
    const end = start + line.length;
    const on = new Set<Style>();
    let html = '';
    let at = start;
    const flush = (to: number) => {
      const picture = pictures.get(at);
      const inner = picture && to === at + 1
        ? `<img src="images/${picture.id}" width="${picture.w}" height="${picture.h}" alt="">`
        : escape(text.slice(at, to));
      if (inner) {
        const styles = STYLES.filter((s) => on.has(s));
        html += styles.map((s) => `<${s}>`).join('') + inner + styles.reverse().map((s) => `</${s}>`).join('');
      }
      at = to;
    };
    for (; next < cuts.length && cuts[next] <= end; next++) {
      flush(cuts[next]);
      for (const s of edges.get(cuts[next])!) if (!on.delete(s)) on.add(s);
    }
    flush(end);
    const level = heads.get(start);
    const tag = level ? `h${level}` : 'p';
    start = end + 1;
    return `<${tag}>${html || '<br>'}</${tag}>`;
  }).join('\n');
}

/** For the clipboard. Keeps every space, in other apps too. */
export const toClipboard = (note: Note) => `<div style="white-space: pre-wrap">${toHtml(note).replaceAll('\n', '')}</div>`;

const BLOCKS = new Set('ADDRESS ARTICLE ASIDE BLOCKQUOTE DD DIV DL DT FIGURE FOOTER FORM H1 H2 H3 H4 H5 H6 HEADER LI MAIN OL P PRE SECTION TABLE TR UL'.split(' '));
const SKIP = new Set('HEAD SCRIPT STYLE TITLE TEMPLATE NOSCRIPT SVG'.split(' '));
const TAGS: Record<string, Style> = { B: 'b', STRONG: 'b', I: 'i', EM: 'i', U: 'u', INS: 'u', S: 's', STRIKE: 's', DEL: 's' };

/** With `exact`, every space counts, as in our own files. Without it, reads pages from anywhere, for pasting. */
export function fromHtml(html: string, exact: boolean): Note {
  const body = new DOMParser().parseFromString(html, 'text/html').body; // Runs no scripts and loads nothing.
  let text = '';
  const spans: Record<Style, [number, number][]> = { b: [], i: [], u: [], s: [] };
  const heads = new Map<number, Level>();
  const pictures: Picture[] = [];
  let fresh = true; // At the start of a line, with no block break waiting.
  const lineStart = () => text.lastIndexOf('\n') + 1;
  const add = (part: string, on: Set<Style>) => {
    for (const s of on) {
      const last = spans[s].at(-1);
      if (last && last[1] === text.length) last[1] += part.length;
      else spans[s].push([text.length, text.length + part.length]);
    }
    text += part;
    fresh = false;
  };
  const breakLine = () => {
    if (!fresh) text += '\n';
    fresh = true;
  };
  const styled = (node: HTMLElement, on: Set<Style>) => {
    const out = new Set(on);
    const tag = TAGS[node.tagName];
    if (tag) out.add(tag);
    if (exact) return out;
    const { fontWeight, fontStyle, textDecoration, textDecorationLine } = node.style;
    const set = (s: Style, yes: boolean) => (yes ? out.add(s) : out.delete(s));
    if (fontWeight) set('b', /bold/.test(fontWeight) || +fontWeight >= 600);
    if (fontStyle) set('i', fontStyle !== 'normal');
    const line = textDecorationLine || textDecoration;
    if (line.includes('underline')) out.add('u');
    if (line.includes('line-through')) out.add('s');
    return out;
  };
  const walk = (node: Node, on: Set<Style>, pre: boolean) => {
    if (node.nodeType === Node.TEXT_NODE) {
      let part = node.nodeValue ?? '';
      if (!exact && !pre) {
        part = part.replace(/[ \t\r\n\f]+/g, ' ');
        if (fresh || /\s$/.test(text)) part = part.replace(/^ /, '');
      }
      if (part) add(part.replaceAll('\u00a0', exact ? '\u00a0' : ' '), on);
      return;
    }
    if (!(node instanceof Element) || SKIP.has(node.tagName.toUpperCase())) return;
    const tag = node.tagName;
    if (tag === 'BR') {
      text += '\n';
      fresh = true;
      return;
    }
    if (tag === 'IMG') {
      const id = /^images\/([\w-]+\.\w+)$/.exec(node.getAttribute('src') ?? '')?.[1];
      if (!id || !typeOf(id) || (!exact && !pictureData(id))) return;
      pictures.push({ at: text.length, id, w: Number(node.getAttribute('width')) || 0, h: Number(node.getAttribute('height')) || 0 });
      return add(PICTURE, on);
    }
    const block = BLOCKS.has(tag);
    if (block) breakLine();
    const from = text.length;
    if (tag === 'LI') add('- ', new Set());
    const within = node instanceof HTMLElement ? styled(node, on) : on;
    const spaces = pre || tag === 'PRE' || (node instanceof HTMLElement && node.style.whiteSpace.startsWith('pre'));
    node.childNodes.forEach((child) => walk(child, within, spaces));
    const level = Number(/^H([1-6])$/.exec(tag)?.[1]);
    if (level && text.length > from && lineStart() <= from) heads.set(from, Math.min(level, 3) as Level);
    if (block) breakLine();
  };
  if (exact) {
    [...body.children].forEach((line, n) => {
      if (n) text += '\n';
      const level = Number(/^H([1-3])$/.exec(line.tagName)?.[1]) as Level;
      if (level) heads.set(text.length, level);
      if (line.childNodes.length === 1 && line.firstChild!.nodeName === 'BR') return;
      const on = new Set<Style>();
      line.childNodes.forEach((child) => walk(child, on, true));
    });
  } else {
    walk(body, new Set(), false);
    text = text.replace(/\n$/, '');
  }
  return { text, rich: { spans, heads: [...heads], pictures } };
}

// ---------- ZIP ----------

interface Entry { name: string; data: Blob; size: number; crc: number; packed: boolean }

async function pipe(blob: Blob, through: CompressionStream | DecompressionStream, limit = Infinity): Promise<Uint8Array<ArrayBuffer>> {
  const reader = blob.stream().pipeThrough(through).getReader();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new BadNote('is larger inside than it says');
    }
    parts.push(value as Uint8Array<ArrayBuffer>);
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}

function zip(entries: Entry[]): Blob {
  const names = entries.map((e) => new TextEncoder().encode(e.name));
  const parts: BlobPart[] = [];
  const index: BlobPart[] = [];
  let at = 0;
  let indexSize = 0;
  entries.forEach((e, n) => {
    // The fields shared by the local and the central header, from "version needed" to "extra length".
    const shared = new DataView(new ArrayBuffer(26));
    shared.setUint16(0, 20, true);
    shared.setUint16(2, 0x800, true); // Names are UTF-8.
    shared.setUint16(4, e.packed ? 8 : 0, true);
    shared.setUint16(8, 0x21, true); // 1 January 1980. The same note always gives the same file.
    shared.setUint32(10, e.crc, true);
    shared.setUint32(14, e.data.size, true);
    shared.setUint32(18, e.size, true);
    shared.setUint16(22, names[n].length, true);
    const central = new DataView(new ArrayBuffer(14));
    central.setUint32(10, at, true);
    parts.push(new Uint8Array([80, 75, 3, 4]), shared, names[n], e.data);
    index.push(new Uint8Array([80, 75, 1, 2, 20, 0]), shared, central, names[n]);
    at += 30 + names[n].length + e.data.size;
    indexSize += 46 + names[n].length;
  });
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, indexSize, true);
  end.setUint32(16, at, true);
  return new Blob([...parts, ...index, end]);
}

/** Reads the whole file into memory first, because the file may be replaced while the note is open. */
function unzip(bytes: Uint8Array<ArrayBuffer>): Map<string, () => Promise<Uint8Array<ArrayBuffer>>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const files = new Map<string, () => Promise<Uint8Array<ArrayBuffer>>>();
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new BadNote('is damaged or only partly copied');
  let at = view.getUint32(end + 16, true);
  for (let n = view.getUint16(end + 10, true); n > 0; n--) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new BadNote('is damaged');
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    const packed = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    files.set(name, async () => {
      const from = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      let data = bytes.slice(from, from + packed);
      if (method === 8) data = await pipe(new Blob([data]), new DecompressionStream('deflate-raw'), Math.min(size, MAX_TEXT));
      else if (method !== 0) throw new BadNote('is packed in a way Papyrash cannot read');
      if (data.length !== size || crc32(data) !== crc) throw new BadNote('is damaged');
      return data;
    });
  }
  return files;
}

// ---------- Whole files ----------

const PAGE = ['<!doctype html>\n<html><head><meta charset="utf-8"><title>Papyrash note</title><style>p,h1,h2,h3{white-space:pre-wrap;margin:0}img{max-width:100%;height:auto}</style></head><body>\n', '\n</body></html>\n'];

/** `old` is the file being replaced. An image that is missing here is carried over from it. */
export async function packNote(note: Note, old?: () => Promise<Uint8Array<ArrayBuffer>>): Promise<Blob> {
  const text = async (name: string, content: string): Promise<Entry> => {
    const bytes = new TextEncoder().encode(content);
    const data = new Blob([await pipe(new Blob([bytes]), new CompressionStream('deflate-raw'))]);
    return { name, data, size: bytes.length, crc: crc32(bytes), packed: true };
  };
  const ids = [...new Set(note.rich.pictures.map((p) => p.id))];
  if (old && ids.some((id) => !pictureData(id))) await unpackNote(await old()).catch(() => {});
  const images = ids.flatMap((id): Entry[] => {
    const data = pictureData(id);
    return data ? [{ name: `images/${id}`, data: data.blob, size: data.blob.size, crc: data.crc, packed: false }] : [];
  });
  return zip([await text('ash.json', JSON.stringify({ format: FORMAT })), await text('note.html', PAGE[0] + toHtml(note) + PAGE[1]), ...images]);
}

export async function unpackNote(bytes: Uint8Array<ArrayBuffer>): Promise<Note> {
  if (!bytes.length) return { text: '', rich: PLAIN };
  let files;
  let format;
  try {
    files = unzip(bytes);
    format = JSON.parse(new TextDecoder().decode(await files.get('ash.json')!())).format;
  } catch (e) {
    throw e instanceof BadNote ? e : new BadNote('is not a Papyrash note');
  }
  if (!(format <= FORMAT)) throw new BadNote('was made by a newer version of Papyrash. Update Papyrash to open it');
  const page = files.get('note.html');
  if (!page) throw new BadNote('is damaged');
  const note = fromHtml(new TextDecoder().decode(await page()), true);
  // Names come from the content, so a wrong name inside the file cannot replace another note's image.
  const names = new Map<string, string>();
  for (const id of new Set(note.rich.pictures.map((p) => p.id))) {
    const read = files.get(`images/${id}`);
    if (read) names.set(id, await addPicture(await read(), typeOf(id)!));
  }
  const pictures = note.rich.pictures.map((p) => ({ ...p, id: names.get(p.id) ?? p.id }));
  return { text: note.text, rich: { ...note.rich, pictures } };
}
