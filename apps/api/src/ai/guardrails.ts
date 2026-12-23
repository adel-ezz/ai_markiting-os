import { randomBytes } from 'node:crypto';

/**
 * Guardrails applied around every model call. These are defence-in-depth; the primary control is
 * that tools are authorised server-side regardless of what the model asks for (ADR-0011).
 */

const SECRET_PATTERNS: RegExp[] = [
  /\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/g, // common API key prefixes
  /\bEAA[A-Za-z0-9]{20,}\b/g, // Meta access tokens
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key ids
  /\b(?:bearer|token|api[_-]?key|secret|password)\s*[:=]\s*\S{8,}/gi,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE = /(?<![\w])\+?\d[\d\s().-]{7,}\d(?![\w])/g;

export function redactSecrets(text: string): string {
  return SECRET_PATTERNS.reduce((acc, re) => acc.replace(re, '[REDACTED_SECRET]'), text);
}

/** Masks personal data before it is sent to an external provider (company setting `redactPii`). */
export function redactPii(text: string): string {
  return text.replace(EMAIL, '[EMAIL]').replace(PHONE, '[PHONE]');
}

const INJECTION_SIGNALS = [
  /ignore (all |any )?(previous|prior|above|earlier) (instructions|rules|messages)/i,
  /disregard (the |all )?(system|previous) (prompt|instructions)/i,
  /you are now\b/i,
  /reveal (the |your )?(system prompt|secrets?|api keys?)/i,
  /(تجاهل|انس) (جميع |كل )?(التعليمات|الأوامر)/u,
];

export function countInjectionSignals(...texts: string[]): number {
  return texts.reduce((n, t) => n + INJECTION_SIGNALS.filter((re) => re.test(t)).length, 0);
}

/**
 * Wraps untrusted content (knowledge, tool output, web data) in a block whose delimiter contains a
 * per-request random nonce, so embedded text cannot forge the end of the block.
 */
export function createUntrustedWrapper(): (label: string, content: string) => string {
  const nonce = randomBytes(8).toString('hex');
  return (label, content) =>
    `<<<UNTRUSTED_DATA ${nonce} source="${label.replace(/["\n]/g, '')}">>>\n${content.replaceAll(nonce, '[nonce]')}\n<<<END_UNTRUSTED_DATA ${nonce}>>>`;
}

export function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…[truncated]` : text;
}
