/**
 * Media model catalog from configuration: "id:micros,…" where micros is the operator-verified
 * price per image (image providers) or per second of video (video providers). Adapters ship no
 * built-in prices, so budgets always use prices the operator confirmed.
 */
export function parseMediaCatalog(spec: string | undefined): { id: string; micros: number }[] {
  if (!spec?.trim()) return [];
  return spec.split(',').map((entry) => {
    const [id, micros] = entry.trim().split(':');
    const n = Number(micros);
    if (!id || !/^[A-Za-z0-9._-]{1,100}$/.test(id) || !Number.isInteger(n) || n <= 0)
      throw new Error(`Invalid media model catalog entry: "${entry}"`);
    return { id, micros: n };
  });
}
