import { inflateSync } from 'node:zlib';

/**
 * Minimal, defensive PDF text extractor (Phase 23, ADR-0036) for importing founder documents.
 * No dependency: it inflates FlateDecode content streams and reads the text-showing operators
 * (Tj, TJ, ', ") of literal strings. It handles ordinary text PDFs written with standard fonts;
 * scanned PDFs (images) and fonts that need a CMap to decode are reported as "no extractable
 * text", never guessed. Limits guard against decompression bombs and oversized documents.
 */
export const PDF_LIMITS = {
  maxBytes: 5 * 1024 * 1024,
  maxStreams: 2_000,
  maxInflatedBytes: 20 * 1024 * 1024,
  maxTextChars: 200_000,
} as const;

export class PdfError extends Error {}

function decodeLiteral(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i] as string;
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const n = s[++i];
    if (n === undefined) break;
    const map: Record<string, string> = {
      n: '\n',
      r: '\r',
      t: '\t',
      b: '',
      f: '',
      '(': '(',
      ')': ')',
      '\\': '\\',
    };
    if (n in map) out += map[n] ?? '';
    else if (/[0-7]/.test(n)) {
      let oct = n;
      while (oct.length < 3 && /[0-7]/.test(s[i + 1] ?? '')) oct += s[++i] ?? '';
      out += String.fromCharCode(parseInt(oct, 8) & 0xff);
    } else if (n === '\r' || n === '\n') {
      if (n === '\r' && s[i + 1] === '\n') i++;
    } else out += n;
  }
  return out;
}

/** Reads literal strings with balanced parentheses starting at `start` (just after "("). */
function readLiteral(src: string, start: number): { text: string; end: number } {
  let depth = 1;
  let i = start;
  for (; i < src.length && depth > 0; i++) {
    const c = src[i];
    if (c === '\\') i++;
    else if (c === '(') depth++;
    else if (c === ')') depth--;
  }
  return { text: decodeLiteral(src.slice(start, i - 1)), end: i };
}

/** Extracts the text of one content stream. */
export function contentText(src: string): string {
  let out = '';
  let pending: string[] = [];
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '(') {
      const r = readLiteral(src, i + 1);
      pending.push(r.text);
      i = r.end - 1;
      continue;
    }
    if (c === '%') {
      while (i < src.length && src[i] !== '\n' && src[i] !== '\r') i++;
      continue;
    }
    // Operators are letters (and ' and ").
    if (/[A-Za-z'"*]/.test(c ?? '')) {
      let op = c ?? '';
      while (/[A-Za-z*]/.test(src[i + 1] ?? '')) op += src[++i] ?? '';
      if (op === 'Tj' || op === 'TJ') out += pending.join('');
      else if (op === "'" || op === '"') out += `\n${pending.join('')}`;
      else if (op === 'Td' || op === 'TD' || op === 'T*' || op === 'ET') out += '\n';
      pending = [];
    }
  }
  return out;
}

export function extractPdfText(buf: Buffer): string {
  if (buf.length > PDF_LIMITS.maxBytes) throw new PdfError('PDF is too large.');
  if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new PdfError('Not a PDF file.');
  if (/\/Encrypt\b/.test(buf.toString('latin1')))
    throw new PdfError('Encrypted PDFs are not supported.');
  const raw = buf.toString('latin1');
  const re = /<<((?:[^<>]|<<(?:[^<>]|<<[^<>]*>>)*>>|<[^<>]*>)*)>>\s*stream\r?\n/g;
  let text = '';
  let inflated = 0;
  let streams = 0;
  for (let m = re.exec(raw); m; m = re.exec(raw)) {
    if (++streams > PDF_LIMITS.maxStreams) throw new PdfError('PDF has too many streams.');
    const dict = m[1] ?? '';
    const start = m.index + m[0].length;
    const end = raw.indexOf('endstream', start);
    if (end < 0) break;
    re.lastIndex = end;
    // Skip images, fonts, metadata and other non-content streams.
    if (
      /\/Subtype\s*\/(Image|XML|Form)|\/Type\s*\/(XObject|Metadata|XRef|ObjStm)|\/Length1|\/FontFile/.test(
        dict,
      )
    )
      continue;
    let data = buf.subarray(start, end);
    const filters = /\/Filter\s*(\[[^\]]*\]|\/\w+)/.exec(dict)?.[1] ?? '';
    if (filters && filters.replace(/[[\]\s]/g, '') !== '/FlateDecode') continue;
    if (filters) {
      try {
        data = inflateSync(data, {
          maxOutputLength: PDF_LIMITS.maxInflatedBytes - inflated,
          finishFlush: 2, // Z_SYNC_FLUSH: tolerate a trailing EOL inside the stream
        });
      } catch {
        continue;
      }
    }
    inflated += data.length;
    if (inflated > PDF_LIMITS.maxInflatedBytes) throw new PdfError('PDF content is too large.');
    const t = contentText(data.toString('latin1'));
    if (t.trim()) text += `${t}\n`;
    if (text.length > PDF_LIMITS.maxTextChars) break;
  }
  const clean = text
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, PDF_LIMITS.maxTextChars);
  if (clean.replace(/\s/g, '').length < 20)
    throw new PdfError(
      'No extractable text (scanned or font-encoded PDF). Export it as text or CSV.',
    );
  return clean;
}
