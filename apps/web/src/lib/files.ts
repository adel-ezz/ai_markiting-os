/** Base64 of a file's bytes (chunked: String.fromCharCode has an argument limit). */
export function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Base64 grows by a third and the JSON body limit is 1 MB. */
export const MAX_BINARY_IMPORT_BYTES = 700_000;
export const MAX_TEXT_IMPORT_BYTES = 2_000_000;

export type ImportFormat = 'csv' | 'xlsx' | 'pdf';

/**
 * Reads a chosen file for a JSON import: CSV as text, Excel and PDF as base64. Returns null when
 * the extension is not allowed or the file is too large (the caller shows the message).
 */
export async function readImportFile(
  file: File,
  allowed: readonly ImportFormat[],
): Promise<{ format: ImportFormat; content: string } | 'type' | 'size'> {
  const ext = file.name.toLowerCase().split('.').pop() ?? '';
  const format = (['csv', 'xlsx', 'pdf'] as const).find((f) => f === ext);
  if (!format || !allowed.includes(format)) return 'type';
  if (format === 'csv') {
    if (file.size > MAX_TEXT_IMPORT_BYTES) return 'size';
    return { format, content: await file.text() };
  }
  if (file.size > MAX_BINARY_IMPORT_BYTES) return 'size';
  return { format, content: toBase64(await file.arrayBuffer()) };
}
