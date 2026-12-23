import { describe, expect, it } from 'vitest';
import { makeXlsx, zip } from '../../../test/fixtures/xlsx.js';
import { excelSerialToIso, readXlsx, XlsxError } from './xlsx.js';

describe('readXlsx', () => {
  it('reads shared strings, numbers and inline strings from the first sheet', () => {
    const rows = readXlsx(
      makeXlsx([
        ['name', 'email', 'value'],
        ['Sara & Co', 'sara@example.com', 1500],
        ['', '', ''],
      ]),
    );
    expect(rows).toEqual([
      ['name', 'email', 'value'],
      ['Sara & Co', 'sara@example.com', '1500'],
    ]);
  });

  it('keeps column positions when cells are skipped and reads inline strings', () => {
    const buf = zip(
      {
        'xl/workbook.xml': '<workbook><sheets><sheet name="a" r:id="rId7"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels':
          '<Relationships><Relationship Target="/xl/worksheets/s.xml" Id="rId7"/></Relationships>',
        'xl/worksheets/s.xml':
          '<worksheet><sheetData><row><c r="A1" t="inlineStr"><is><t>x</t></is></c><c r="C1" t="b"><v>1</v></c></row></sheetData></worksheet>',
      },
      { store: true },
    );
    expect(readXlsx(buf)).toEqual([['x', '', 'true']]);
  });

  it('rejects files that are not workbooks, damaged or oversized', () => {
    expect(() => readXlsx(Buffer.from('name,email\n'))).toThrow(XlsxError);
    expect(() => readXlsx(zip({ 'a.txt': 'hi' }))).toThrow('Not an .xlsx workbook.');
    const good = makeXlsx([['a']]);
    const damaged = Buffer.from(good);
    // Break every local file header (the central directory still points at them).
    for (let i = damaged.indexOf('PK\x03\x04'); i >= 0; i = damaged.indexOf('PK\x03\x04', i + 1))
      damaged.writeUInt32LE(0, i);
    expect(() => readXlsx(damaged)).toThrow(XlsxError);
    // A part that claims a small size but inflates beyond it is refused (zip-bomb guard).
    const bomb = zip({
      'xl/workbook.xml': '<workbook><sheets><sheet r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels':
        '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      'xl/worksheets/sheet1.xml': `<worksheet>${'<row><c><v>1</v></c></row>'.repeat(2000)}</worksheet>`,
    });
    const cdStart = bomb.readUInt32LE(bomb.length - 6);
    // Patch the declared uncompressed size of the third central entry to 10 bytes.
    let p = cdStart;
    for (let i = 0; i < 2; i++) p += 46 + bomb.readUInt16LE(p + 28);
    bomb.writeUInt32LE(10, p + 24);
    expect(() => readXlsx(bomb)).toThrow(XlsxError);
  });

  it('caps the number of rows', () => {
    const rows = Array.from({ length: 5002 }, (_, i) => [`r${String(i)}`]);
    expect(() => readXlsx(makeXlsx(rows))).toThrow('At most 5000 rows');
  });

  it('converts Excel date serials only when they look like dates', () => {
    expect(excelSerialToIso('46000')).toBe('2025-12-09');
    expect(excelSerialToIso('2026-01-02')).toBe('2026-01-02');
    expect(excelSerialToIso('123')).toBe('123');
  });
});
