import { describe, expect, it } from 'vitest';
import { makePdf } from '../../../test/fixtures/pdf.js';
import { contentText, extractPdfText, PdfError } from './pdf-text.js';

describe('PDF text extraction', () => {
  it('reads compressed and plain text PDFs, with escapes', () => {
    const lines = ['Never judge clinics by CPL alone.', 'Check booked (and attended) rates.'];
    for (const compress of [true, false]) {
      const text = extractPdfText(makePdf(lines, compress));
      expect(text).toContain('Never judge clinics by CPL alone.');
      expect(text).toContain('Check booked (and attended) rates.');
    }
  });
  it('handles TJ arrays, quotes and octal escapes', () => {
    expect(contentText("BT [(Hel) -20 (lo)] TJ (W\\157rld) ' ET")).toBe('Hello\nWorld\n');
  });
  it('rejects non-PDF, encrypted, oversized and textless files', () => {
    expect(() => extractPdfText(Buffer.from('hello world'))).toThrow(PdfError);
    expect(() => extractPdfText(Buffer.from('%PDF-1.4 /Encrypt 5 0 R'))).toThrow(/Encrypted/);
    expect(() => extractPdfText(Buffer.alloc(6 * 1024 * 1024, 0x20))).toThrow(/too large/);
    expect(() => extractPdfText(makePdf(['hi']))).toThrow(/No extractable text/);
  });
});
