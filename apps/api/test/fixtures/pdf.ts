import { deflateSync } from 'node:zlib';

/** Builds a small, valid text PDF (Helvetica, one page) for import tests. */
export function makePdf(lines: string[], compress = true): Buffer {
  const esc = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);
  const content = `BT /F1 12 Tf 72 720 Td 14 TL ${lines.map((l) => `(${esc(l)}) Tj T*`).join(' ')} ET`;
  const body = compress
    ? deflateSync(Buffer.from(content, 'latin1'))
    : Buffer.from(content, 'latin1');
  const objs: Buffer[] = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
    Buffer.from(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    ),
    Buffer.concat([
      Buffer.from(
        `<< /Length ${String(body.length)}${compress ? ' /Filter /FlateDecode' : ''} >>\nstream\n`,
      ),
      body,
      Buffer.from('\nendstream'),
    ]),
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),
  ];
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n')];
  const offsets: number[] = [];
  let pos = parts[0]?.length ?? 0;
  objs.forEach((o, i) => {
    offsets.push(pos);
    const b = Buffer.concat([
      Buffer.from(`${String(i + 1)} 0 obj\n`),
      o,
      Buffer.from('\nendobj\n'),
    ]);
    parts.push(b);
    pos += b.length;
  });
  const xref = `xref\n0 ${String(objs.length + 1)}\n0000000000 65535 f \n${offsets
    .map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)
    .join(
      '',
    )}trailer\n<< /Size ${String(objs.length + 1)} /Root 1 0 R >>\nstartxref\n${String(pos)}\n%%EOF\n`;
  parts.push(Buffer.from(xref));
  return Buffer.concat(parts);
}
