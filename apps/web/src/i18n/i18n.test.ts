import { describe, expect, it } from 'vitest';
import { RESOURCE_KINDS } from '@amos/shared';
import ar from './locales/ar.json';
import en from './locales/en.json';

const keys = (o: object, prefix = ''): string[] =>
  Object.entries(o).flatMap(([k, v]) =>
    v !== null && typeof v === 'object' ? keys(v as object, `${prefix}${k}.`) : [`${prefix}${k}`],
  );

describe('translations', () => {
  it('English and Arabic define exactly the same keys', () => {
    expect(keys(ar).sort()).toEqual(keys(en).sort());
  });

  it('every resource kind and field has a label in both languages', () => {
    const all = new Set(keys(en));
    for (const def of Object.values(RESOURCE_KINDS)) {
      expect(all.has(`kinds.${def.kind}.title`)).toBe(true);
      for (const f of def.fields)
        expect(all.has(`fields.${def.kind}.${f.key}`), `${def.kind}.${f.key}`).toBe(true);
    }
  });
});
