import { describe, expect, it } from 'vitest';
import { checkBrandCompliance } from './brand.js';

const kit = {
  bannedTerms: ['cheap', 'رخيص'],
  requiredPhrases: ['Falcon'],
  disclaimer: 'Terms apply.',
  maxExclamations: 1,
  allowAllCapsWords: false,
  maxLength: 200,
};

describe('checkBrandCompliance', () => {
  it('passes compliant copy', () => {
    const r = checkBrandCompliance('Meet the Falcon espresso machine. Terms apply.', kit);
    expect(r).toEqual({ compliant: true, score: 100, issues: [] });
  });

  it('flags banned terms on whole-word matches in Latin and Arabic', () => {
    const r = checkBrandCompliance('Falcon is CHEAP and رخيص! Terms apply.', kit);
    expect(r.compliant).toBe(false);
    expect(r.issues.filter((i) => i.code === 'banned_term').map((i) => i.term)).toEqual([
      'cheap',
      'رخيص',
    ]);
    expect(
      checkBrandCompliance('Falcon cheapest-free. Terms apply.', { bannedTerms: ['cheap'] }).issues,
    ).toEqual([]);
  });

  it('flags missing disclaimer, phrases, shouting, exclamations and length', () => {
    const r = checkBrandCompliance(`AMAZING deal!! ${'x'.repeat(200)}`, kit);
    expect(r.issues.map((i) => i.code).sort()).toEqual([
      'all_caps_word',
      'missing_disclaimer',
      'missing_required_phrase',
      'too_long',
      'too_many_exclamations',
    ]);
    expect(r.score).toBe(20);
  });
});
