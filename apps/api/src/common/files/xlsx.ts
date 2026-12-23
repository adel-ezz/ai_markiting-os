import { inflateRawSync } from 'node:zlib';

/**
 * Minimal, defensive XLSX reader for lead imports (Phase 20, ADR-0033): returns the first
 * worksheet as rows of strings. No dependency: an .xlsx file is a ZIP of XML parts. Limits guard
 * against ZIP bombs and oversized sheets; anything unexpected is rejected, never guessed.
 */
export const XLSX_LIMITS = {
  maxEntries: 2_000,
  maxPartBytes: 30 * 1024 * 1024,
  maxTotalBytes: 60 * 1024 * 1024,
  maxRows: 5_001,
  maxColumns: 50,
} as const;

export class XlsxError extends Error {}

interface Entry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  offset: number;
}

function entries(buf: Buffer): Map<string, Entry> {
  // End of central directory: last 22 bytes plus an optional comment of up to 65535 bytes.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--)
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0) throw new XlsxError('Not an .xlsx file.');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  if (count > XLSX_LIMITS.maxEntries) throw new XlsxError('The file has too many parts.');
  const out = new Map<string, Entry>();
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50)
      throw new XlsxError('The file is damaged.');
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const offset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    total += size;
    if (size > XLSX_LIMITS.maxPartBytes || total > XLSX_LIMITS.maxTotalBytes)
      throw new XlsxError('The file is too large once unpacked.');
    out.set(name, { name, method, compressedSize, size, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function read(buf: Buffer, e: Entry): string {
  const h = e.offset;
  if (h + 30 > buf.length || buf.readUInt32LE(h) !== 0x04034b50)
    throw new XlsxError('The file is damaged.');
  const start = h + 30 + buf.readUInt16LE(h + 26) + buf.readUInt16LE(h + 28);
  const data = buf.subarray(start, start + e.compressedSize);
  if (e.method === 0) return data.toString('utf8');
  if (e.method !== 8) throw new XlsxError('Unsupported compression in the file.');
  try {
    // maxOutputLength stops a part that inflates beyond its declared, already-checked size.
    return inflateRawSync(data, { maxOutputLength: e.size + 1 }).toString('utf8');
  } catch {
    throw new XlsxError('The file is damaged or too large once unpacked.');
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decode(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|amp|lt|gt|quot|apos);/g, (_, e: string) => {
    if (e.startsWith('#x')) return String.fromCodePoint(parseInt(e.slice(2), 16));
    if (e.startsWith('#')) return String.fromCodePoint(parseInt(e.slice(1), 10));
    return ENTITIES[e] ?? '';
  });
}
const texts = (xml: string) =>
  [...xml.matchAll(/<t\b[^>]*>([^<]*)<\/t>/g)].map((m) => decode(m[1] ?? '')).join('');

function column(ref: string): number {
  const letters = /^[A-Z]{1,3}/.exec(ref)?.[0] ?? '';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** First worksheet of an .xlsx file as rows of trimmed strings (empty rows dropped). */
export function readXlsx(buf: Buffer): string[][] {
  const zip = entries(buf);
  const part = (name: string) => {
    const e = zip.get(name);
    return e ? read(buf, e) : null;
  };
  const workbook = part('xl/workbook.xml');
  const rels = part('xl/_rels/workbook.xml.rels');
  if (!workbook || !rels) throw new XlsxError('Not an .xlsx workbook.');
  const rid = /<sheet\b[^>]*\br:id="([^"]+)"/.exec(workbook)?.[1];
  const target = rid
    ? (new RegExp(
        `<Relationship\\b[^>]*\\bId="${rid.replace(/[^A-Za-z0-9]/g, '')}"[^>]*\\bTarget="([^"]+)"`,
      ).exec(rels)?.[1] ??
      new RegExp(
        `<Relationship\\b[^>]*\\bTarget="([^"]+)"[^>]*\\bId="${rid.replace(/[^A-Za-z0-9]/g, '')}"`,
      ).exec(rels)?.[1])
    : undefined;
  if (!target) throw new XlsxError('The workbook has no worksheet.');
  const sheetPath = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
  const sheet = part(sheetPath);
  if (!sheet) throw new XlsxError('The workbook has no worksheet.');
  const shared = [...(part('xl/sharedStrings.xml') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map(
    (m) => texts(m[1] ?? ''),
  );
  const rows: string[][] = [];
  for (const rm of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    if (rows.length >= XLSX_LIMITS.maxRows) throw new XlsxError('At most 5000 rows per import.');
    const row: string[] = [];
    let next = 0;
    for (const cm of (rm[1] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1] ?? '';
      const body = cm[2] ?? '';
      const ref = /\br="([A-Z]{1,3}[0-9]+)"/.exec(attrs)?.[1];
      const idx = ref ? column(ref) : next;
      next = idx + 1;
      if (idx >= XLSX_LIMITS.maxColumns) continue;
      const type = /\bt="([a-zA-Z]+)"/.exec(attrs)?.[1] ?? 'n';
      const v = decode(/<v>([^<]*)<\/v>/.exec(body)?.[1] ?? '');
      let value: string;
      if (type === 's') value = shared[Number(v)] ?? '';
      else if (type === 'inlineStr') value = texts(body);
      else if (type === 'b') value = v === '1' ? 'true' : 'false';
      else value = v;
      while (row.length < idx) row.push('');
      row[idx] = value.trim();
    }
    if (row.some((c) => c !== '')) rows.push(row);
  }
  return rows;
}

/** Excel serial day (1900 date system) → ISO date, for numeric `lead_date` cells. */
export function excelSerialToIso(v: string): string {
  if (!/^[0-9]{5}(\.[0-9]+)?$/.test(v)) return v;
  const n = Math.floor(Number(v));
  if (n < 20_000 || n > 80_000) return v;
  return new Date(Date.UTC(1899, 11, 30) + n * 86_400_000).toISOString().slice(0, 10);
}
