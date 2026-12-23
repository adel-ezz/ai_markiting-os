import { describe, expect, it } from 'vitest';
import { sanitizeFilename, sniffFileType } from './file-sniffer.js';
import { LocalDiskStorage } from './storage.adapter.js';

describe('file sniffing', () => {
  it('detects allow-listed formats from magic bytes only', () => {
    expect(sniffFileType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))?.mime).toBe('image/jpeg');
    expect(sniffFileType(Buffer.from('GIF89a....'))?.ext).toBe('gif');
    expect(sniffFileType(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))?.mime).toBe('image/webp');
    expect(sniffFileType(Buffer.from('\0\0\0\x18ftypisom'))?.mime).toBe('video/mp4');
    expect(sniffFileType(Buffer.from('wOF2abcd'))?.category).toBe('font');
    for (const bad of ['<svg/>', '<!doctype html>', 'PK\x03\x04zip', '#!/bin/sh', 'MZ\x90\x00'])
      expect(sniffFileType(Buffer.from(bad))).toBeNull();
  });

  it('sanitises file names (paths, control chars, reserved Windows names)', () => {
    expect(sanitizeFilename('C:\\Users\\x\\..\\report final.PDF', 'pdf')).toBe('report final.pdf');
    expect(sanitizeFilename('con.txt', 'png')).toBe('file.png');
    expect(sanitizeFilename('a\u0000b\u202e.png', 'png')).toBe('ab.png');
    expect(sanitizeFilename('', 'jpg')).toBe('file.jpg');
  });

  it('refuses storage keys that are not server-generated UUID pairs', async () => {
    const s = new LocalDiskStorage('/tmp/amos-storage-unit');
    await expect(s.get('../../etc/passwd')).rejects.toThrow('Invalid storage key');
    await expect(s.put('a/b', Buffer.from('x'))).rejects.toThrow('Invalid storage key');
  });
});
