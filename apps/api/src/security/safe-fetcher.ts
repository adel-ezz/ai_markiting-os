import { Injectable } from '@nestjs/common';
import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { ErrorCode } from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';

/**
 * SSRF-safe outbound HTTP for research (OWASP SSRF prevention):
 * - HTTPS only, default port only, no credentials in URLs;
 * - host must match the company's allow-list (exact domain or subdomain);
 * - every resolved address is checked against private/reserved ranges and the connection is
 *   pinned to the vetted address (defeats DNS rebinding);
 * - redirects are followed manually (max 3) and each hop is re-validated;
 * - response size, time and content type are limited; only text is extracted.
 * All fetched content is untrusted data (prompt-injection defence happens at use sites).
 */

const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  blocked.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001::', 32],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const)
  blocked.addSubnet(net, prefix, 'ipv6');

/** True when an address is loopback, private, link-local, multicast, reserved or documentation. */
export function isForbiddenAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  if (family === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
    if (mapped) return isForbiddenAddress(mapped);
    if (/^::ffff:/i.test(address)) return true;
    return blocked.check(address, 'ipv6');
  }
  return blocked.check(address, 'ipv4');
}

export function hostAllowed(host: string, allowedDomains: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  return allowedDomains.some((d) => h === d || h.endsWith(`.${d}`));
}

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}
export interface RawResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

/** DNS + HTTPS transport (injectable so tests never touch the network). */
export abstract class FetchTransport {
  abstract resolve(host: string): Promise<ResolvedAddress[]>;
  abstract get(
    url: URL,
    pinned: ResolvedAddress,
    limits: { maxBytes: number; timeoutMs: number },
  ): Promise<RawResponse>;
}

export class NodeFetchTransport extends FetchTransport {
  async resolve(host: string): Promise<ResolvedAddress[]> {
    const all = await lookup(host, { all: true, order: 'verbatim' });
    return all.map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 }));
  }

  get(
    url: URL,
    pinned: ResolvedAddress,
    limits: { maxBytes: number; timeoutMs: number },
  ): Promise<RawResponse> {
    return new Promise((resolvePromise, reject) => {
      const req = request(
        url,
        {
          method: 'GET',
          headers: {
            'user-agent': 'AI-Marketing-OS-Research/1.0',
            accept: 'text/html,text/plain;q=0.9',
            'accept-encoding': 'identity',
          },
          servername: url.hostname,
          // Pin the connection to the vetted address (no second DNS lookup).
          lookup: (_h, opts, cb) => {
            if ((opts as { all?: boolean }).all)
              (cb as (e: null, a: ResolvedAddress[]) => void)(null, [pinned]);
            else
              (cb as (e: null, a: string, f: number) => void)(null, pinned.address, pinned.family);
          },
          timeout: limits.timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (c: Buffer) => {
            size += c.length;
            if (size > limits.maxBytes) {
              req.destroy(new Error('too large'));
              return;
            }
            chunks.push(c);
          });
          res.on('end', () => {
            resolvePromise({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks),
            });
          });
          res.on('error', reject);
        },
      );
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', reject);
      req.end();
    });
  }
}

export interface FetchedPage {
  url: string;
  finalUrl: string;
  title: string;
  text: string;
  contentType: string;
  bytes: number;
  fetchedAt: string;
}

const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;
const TEXT_LIMIT = 100_000;

const entities: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  '#39': "'",
  apos: "'",
  nbsp: ' ',
};
export function htmlToText(html: string): { title: string; text: string } {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '';
  const decode = (s: string) =>
    s
      .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Math.min(Number(n), 0x10ffff)))
      .replace(/&([a-z]+|#39);/gi, (m, e: string) => entities[e.toLowerCase()] ?? m);
  const text = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(
      /<(head|title|script|style|noscript|template|svg|iframe|object)[\s\S]*?<\/\1\s*>/gi,
      ' ',
    )
    .replace(/<\/(p|div|h[1-6]|li|tr|br|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return {
    title: decode(title).replace(/\s+/g, ' ').trim().slice(0, 300),
    text: decode(text)
      .replace(/[ \t\f\v]+/g, ' ')
      .replace(/\n\s*\n+/g, '\n')
      .trim()
      .slice(0, TEXT_LIMIT),
  };
}

@Injectable()
export class SafeFetcher {
  constructor(private readonly transport: FetchTransport) {}

  private validateUrl(raw: string, allowedDomains: readonly string[]): URL {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new AppException(ErrorCode.URL_NOT_ALLOWED, 'Invalid URL.');
    }
    if (url.protocol !== 'https:')
      throw new AppException(ErrorCode.URL_NOT_ALLOWED, 'Only https:// URLs are allowed.');
    if (url.username || url.password)
      throw new AppException(ErrorCode.URL_NOT_ALLOWED, 'Credentials in URLs are not allowed.');
    if (url.port && url.port !== '443')
      throw new AppException(ErrorCode.URL_NOT_ALLOWED, 'Only the default HTTPS port is allowed.');
    if (isIP(url.hostname.replace(/^\[|\]$/g, '')))
      throw new AppException(
        ErrorCode.URL_NOT_ALLOWED,
        'IP addresses are not allowed; use a domain.',
      );
    if (!hostAllowed(url.hostname, allowedDomains))
      throw new AppException(
        ErrorCode.URL_NOT_ALLOWED,
        'This domain is not on the research allow-list.',
      );
    url.hash = '';
    return url;
  }

  private async pin(host: string): Promise<ResolvedAddress> {
    let addresses: ResolvedAddress[];
    try {
      addresses = await this.transport.resolve(host);
    } catch {
      throw new AppException(ErrorCode.FETCH_FAILED, 'The domain could not be resolved.');
    }
    // Every address must be public: a mixed answer is treated as an attack.
    if (!addresses.length || addresses.some((a) => isForbiddenAddress(a.address)))
      throw new AppException(
        ErrorCode.URL_NOT_ALLOWED,
        'The domain resolves to a private or reserved address.',
      );
    return addresses[0] as ResolvedAddress;
  }

  async fetch(raw: string, allowedDomains: readonly string[]): Promise<FetchedPage> {
    let url = this.validateUrl(raw, allowedDomains);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const pinned = await this.pin(url.hostname);
      let res: RawResponse;
      try {
        res = await this.transport.get(url, pinned, { maxBytes: MAX_BYTES, timeoutMs: TIMEOUT_MS });
      } catch {
        throw new AppException(
          ErrorCode.FETCH_FAILED,
          'The page could not be fetched (timeout, size or network).',
        );
      }
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers['location'];
        if (typeof location !== 'string')
          throw new AppException(ErrorCode.FETCH_FAILED, 'Redirect without location.');
        url = this.validateUrl(new URL(location, url).toString(), allowedDomains);
        continue;
      }
      if (res.status !== 200)
        throw new AppException(
          ErrorCode.FETCH_FAILED,
          `The site answered with HTTP ${String(res.status)}.`,
        );
      const contentType = String(res.headers['content-type'] ?? '').toLowerCase();
      if (!/^(text\/html|text\/plain|application\/xhtml\+xml)/.test(contentType))
        throw new AppException(
          ErrorCode.UNSUPPORTED_MEDIA_TYPE,
          'Only HTML or plain-text pages can be used for research.',
        );
      const body = res.body.toString('utf8');
      const { title, text } = contentType.startsWith('text/plain')
        ? { title: '', text: body.slice(0, TEXT_LIMIT) }
        : htmlToText(body);
      return {
        url: raw,
        finalUrl: url.toString(),
        title: title || url.hostname,
        text,
        contentType,
        bytes: res.body.length,
        fetchedAt: new Date().toISOString(),
      };
    }
    throw new AppException(ErrorCode.FETCH_FAILED, 'Too many redirects.');
  }
}
