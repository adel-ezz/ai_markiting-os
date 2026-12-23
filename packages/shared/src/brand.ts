import { z } from 'zod';
import type { brandKitDataSchema } from './resources/workspace.js';

export type BrandKitData = z.infer<typeof brandKitDataSchema>;

export type BrandIssueCode =
  | 'banned_term'
  | 'missing_required_phrase'
  | 'missing_disclaimer'
  | 'too_many_exclamations'
  | 'all_caps_word'
  | 'too_long';

export interface BrandIssue {
  code: BrandIssueCode;
  severity: 'error' | 'warning';
  /** The offending or missing term, when applicable. */
  term?: string;
}

export interface BrandCheckResult {
  compliant: boolean;
  /** 0–100; errors cost 25, warnings 10. */
  score: number;
  issues: BrandIssue[];
}

export const brandCheckRequestSchema = z.object({ text: z.string().min(1).max(100_000) });

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Unicode-aware whole-term match (works for Arabic and Latin scripts). */
const termRegex = (term: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${escape(term.trim())}(?![\\p{L}\\p{N}])`, 'iu');
const normalise = (s: string) => s.replace(/\s+/g, ' ').trim().toLocaleLowerCase();

/**
 * Deterministic brand-rule enforcement for any generated or human-written text. Pure function so
 * the API (authoritative) and the web UI (live feedback) apply identical rules.
 */
export function checkBrandCompliance(text: string, kit: Partial<BrandKitData>): BrandCheckResult {
  const issues: BrandIssue[] = [];
  for (const term of kit.bannedTerms ?? []) {
    if (term.trim() && termRegex(term).test(text))
      issues.push({ code: 'banned_term', severity: 'error', term });
  }
  const haystack = normalise(text);
  for (const phrase of kit.requiredPhrases ?? []) {
    if (phrase.trim() && !haystack.includes(normalise(phrase)))
      issues.push({ code: 'missing_required_phrase', severity: 'warning', term: phrase });
  }
  if (kit.disclaimer?.trim() && !haystack.includes(normalise(kit.disclaimer)))
    issues.push({ code: 'missing_disclaimer', severity: 'error' });
  const exclamations = (text.match(/[!！]/g) ?? []).length;
  if (kit.maxExclamations !== undefined && exclamations > kit.maxExclamations)
    issues.push({ code: 'too_many_exclamations', severity: 'warning' });
  if (kit.allowAllCapsWords === false) {
    const shouting = /\b[A-Z]{4,}\b/.exec(text);
    if (shouting) issues.push({ code: 'all_caps_word', severity: 'warning', term: shouting[0] });
  }
  if (kit.maxLength && text.length > kit.maxLength)
    issues.push({ code: 'too_long', severity: 'error' });
  const score = Math.max(
    0,
    100 - issues.reduce((n, i) => n + (i.severity === 'error' ? 25 : 10), 0),
  );
  return { compliant: !issues.some((i) => i.severity === 'error'), score, issues };
}
