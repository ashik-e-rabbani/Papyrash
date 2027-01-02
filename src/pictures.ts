// Images used in open notes. Each one is named after its content, so the same
// image is kept once, and a name can never point at different data.
import { dbDel, dbGet, dbKeys, dbSet } from './db';

export interface PictureData { blob: Blob; crc: number }

const TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
export const typeOf = (name: string) => TYPES[name.slice(name.lastIndexOf('.') + 1)];
const extensionFor = (type: string) => Object.keys(TYPES).find((ext) => TYPES[ext] === type);

const known = new Map<string, PictureData>();
const urls = new Map<string, string>();

const table = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
export function crc32(bytes: Uint8Array): number {
  let c = ~0;
  for (const b of bytes) c = table[(c ^ b) & 255] ^ (c >>> 8);
  return ~c >>> 0;
}

/** Keeps the image, also in the browser's storage, so an unsaved note survives a restart. */
export async function addPicture(bytes: Uint8Array<ArrayBuffer>, type: string): Promise<string> {
  const ext = extensionFor(type);
  if (!ext) throw new Error('This kind of image is not supported.');
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const id = `${[...hash.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('')}.${ext}`;
  if (!known.has(id)) {
    const data = { blob: new Blob([bytes], { type }), crc: crc32(bytes) };
    known.set(id, data);
    await dbSet('pictures', id, data).catch(() => {}); // It is still in memory, and goes into the file.
  }
  return id;
}

export const pictureData = (id: string) => known.get(id);

export function pictureUrl(id: string): string | undefined {
  const data = known.get(id);
  if (data && !urls.has(id)) urls.set(id, URL.createObjectURL(data.blob));
  return urls.get(id);
}

/** At the start: loads what the open notes use, and forgets the rest. */
export async function restorePictures(used: Set<string>) {
  for (const id of await dbKeys('pictures')) {
    const data = used.has(id) ? await dbGet<PictureData>('pictures', id) : undefined;
    if (data) known.set(id, data);
    else await dbDel('pictures', id);
  }
}

const LONGEST = 2000;
const HEAVY = 4 * 1024 * 1024;

/** Reads any image the browser can show. Very large ones are made smaller, and unusual types become PNG or WebP. */
export async function importPicture(file: File): Promise<{ id: string; w: number; h: number }> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const [w, h] = [img.naturalWidth || 600, img.naturalHeight || 400];
    const scale = Math.min(1, LONGEST / Math.max(w, h));
    // Drawing a moving GIF would stop it, so those stay as they are.
    if (extensionFor(file.type) && (file.type === 'image/gif' || (scale === 1 && file.size < HEAVY))) {
      return { id: await addPicture(new Uint8Array(await file.arrayBuffer()), file.type), w, h };
    }
    const size = { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)) };
    const canvas = new OffscreenCanvas(size.w, size.h);
    const paper = canvas.getContext('2d')!;
    paper.imageSmoothingQuality = 'high';
    paper.drawImage(img, 0, 0, size.w, size.h);
    const type = file.type === 'image/jpeg' ? file.type : /webp|avif/.test(file.type) ? 'image/webp' : 'image/png';
    const blob = await canvas.convertToBlob({ type, quality: 0.9 });
    return { id: await addPicture(new Uint8Array(await blob.arrayBuffer()), blob.type), ...size };
  } finally {
    URL.revokeObjectURL(url);
  }
}
