/**
 * Content-based file type detection (magic bytes). The client's filename and Content-Type are
 * never trusted. Only an allow-list of formats is accepted; active content (SVG, HTML, scripts,
 * executables, archives) is rejected to prevent stored XSS and malware distribution.
 */
export interface SniffResult {
  mime: string;
  category: 'image' | 'video' | 'audio' | 'document' | 'font';
  ext: string;
}

const startsWith = (b: Buffer, sig: number[], offset = 0) =>
  b.length >= offset + sig.length && sig.every((v, i) => b[offset + i] === v);
const ascii = (b: Buffer, start: number, end: number) => b.subarray(start, end).toString('latin1');

export function sniffFileType(b: Buffer): SniffResult | null {
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    return { mime: 'image/png', category: 'image', ext: 'png' };
  if (startsWith(b, [0xff, 0xd8, 0xff]))
    return { mime: 'image/jpeg', category: 'image', ext: 'jpg' };
  if (ascii(b, 0, 6) === 'GIF87a' || ascii(b, 0, 6) === 'GIF89a')
    return { mime: 'image/gif', category: 'image', ext: 'gif' };
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP')
    return { mime: 'image/webp', category: 'image', ext: 'webp' };
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WAVE')
    return { mime: 'audio/wav', category: 'audio', ext: 'wav' };
  if (ascii(b, 0, 5) === '%PDF-')
    return { mime: 'application/pdf', category: 'document', ext: 'pdf' };
  if (ascii(b, 4, 8) === 'ftyp') {
    const brand = ascii(b, 8, 12);
    if (brand === 'qt  ') return { mime: 'video/quicktime', category: 'video', ext: 'mov' };
    if (/^(M4A |M4B )$/.test(brand)) return { mime: 'audio/mp4', category: 'audio', ext: 'm4a' };
    return { mime: 'video/mp4', category: 'video', ext: 'mp4' };
  }
  if (startsWith(b, [0x1a, 0x45, 0xdf, 0xa3]))
    return { mime: 'video/webm', category: 'video', ext: 'webm' };
  if (ascii(b, 0, 3) === 'ID3' || startsWith(b, [0xff, 0xfb]) || startsWith(b, [0xff, 0xf3]))
    return { mime: 'audio/mpeg', category: 'audio', ext: 'mp3' };
  if (ascii(b, 0, 4) === 'wOFF') return { mime: 'font/woff', category: 'font', ext: 'woff' };
  if (ascii(b, 0, 4) === 'wOF2') return { mime: 'font/woff2', category: 'font', ext: 'woff2' };
  if (startsWith(b, [0x00, 0x01, 0x00, 0x00]))
    return { mime: 'font/ttf', category: 'font', ext: 'ttf' };
  if (ascii(b, 0, 4) === 'OTTO') return { mime: 'font/otf', category: 'font', ext: 'otf' };
  return null;
}

/** Strips paths, control characters and reserved Windows names; keeps a readable, safe name. */
export function sanitizeFilename(name: string, ext: string): string {
  const base = (name.split(/[\\/]/).pop() ?? '')
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/[<>:"|?*]/g, '')
    .replace(/\.[^.]*$/, '')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 120);
  const safe = /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(base) || !base ? 'file' : base;
  return `${safe}.${ext}`;
}
