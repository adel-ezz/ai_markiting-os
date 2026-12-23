import { describe, expect, it } from 'vitest';
import {
  FetchTransport,
  SafeFetcher,
  hostAllowed,
  htmlToText,
  isForbiddenAddress,
  type RawResponse,
  type ResolvedAddress,
} from './safe-fetcher.js';

class FakeTransport extends FetchTransport {
  dns: Record<string, string[]> = {};
  pages: Record<string, RawResponse> = {};
  requested: { url: string; pinned: string }[] = [];
  resolve(host: string): Promise<ResolvedAddress[]> {
    const a = this.dns[host];
    if (!a) return Promise.reject(new Error('NXDOMAIN'));
    return Promise.resolve(
      a.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
    );
  }
  get(url: URL, pinned: ResolvedAddress): Promise<RawResponse> {
    this.requested.push({ url: url.toString(), pinned: pinned.address });
    const page = this.pages[url.toString()];
    return page ? Promise.resolve(page) : Promise.reject(new Error('no route'));
  }
}

const html = (body: string): RawResponse => ({
  status: 200,
  headers: { 'content-type': 'text/html; charset=utf-8' },
  body: Buffer.from(body),
});
const allow = ['example.com', 'news.example.org'];

describe('SSRF protections', () => {
  it('classifies private, loopback, link-local, metadata and mapped addresses as forbidden', () => {
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '172.20.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '::1',
      '::',
      'fe80::1',
      'fd00::1',
      '::ffff:127.0.0.1',
      '::ffff:10.0.0.1',
      '64:ff9b::a00:1',
      'not-an-ip',
    ])
      expect(isForbiddenAddress(ip), ip).toBe(true);
    for (const ip of [
      '93.184.216.34',
      '2606:2800:220:1:248:1893:25c8:1946',
      '::ffff:93.184.216.34',
    ])
      expect(isForbiddenAddress(ip), ip).toBe(false);
  });

  it('matches allow-listed domains exactly or as subdomains only', () => {
    expect(hostAllowed('www.example.com', allow)).toBe(true);
    expect(hostAllowed('EXAMPLE.com.', allow)).toBe(true);
    expect(hostAllowed('example.com.evil.net', allow)).toBe(false);
    expect(hostAllowed('notexample.com', allow)).toBe(false);
  });

  it('rejects non-https, credentials, ports, IP literals and unlisted hosts before any network I/O', async () => {
    const t = new FakeTransport();
    const f = new SafeFetcher(t);
    for (const url of [
      'http://example.com/',
      'file:///etc/passwd',
      'gopher://example.com',
      'https://user:pw@example.com/',
      'https://example.com:8443/',
      'https://127.0.0.1/',
      'https://[::1]/',
      'https://169.254.169.254/latest/meta-data/',
      'https://evil.net/',
      'https://example.com.evil.net/',
      'not a url',
    ])
      await expect(f.fetch(url, allow), url).rejects.toMatchObject({ code: 'URL_NOT_ALLOWED' });
    expect(t.requested).toHaveLength(0);
  });

  it('blocks domains that resolve to private addresses (incl. mixed answers / DNS rebinding) and pins the IP', async () => {
    const t = new FakeTransport();
    t.dns['example.com'] = ['93.184.216.34', '10.0.0.5'];
    t.dns['www.example.com'] = ['127.0.0.1'];
    t.dns['news.example.org'] = ['93.184.216.40'];
    t.pages['https://news.example.org/a'] = html(
      '<title>A &amp; B</title><script>alert(1)</script><p>Hello <b>world</b></p>',
    );
    const f = new SafeFetcher(t);
    await expect(f.fetch('https://example.com/', allow)).rejects.toMatchObject({
      code: 'URL_NOT_ALLOWED',
    });
    await expect(f.fetch('https://www.example.com/', allow)).rejects.toMatchObject({
      code: 'URL_NOT_ALLOWED',
    });
    const page = await f.fetch('https://news.example.org/a', allow);
    expect(page).toMatchObject({ title: 'A & B', text: 'Hello world' });
    expect(t.requested).toEqual([{ url: 'https://news.example.org/a', pinned: '93.184.216.40' }]);
  });

  it('re-validates every redirect hop and limits redirects and content types', async () => {
    const t = new FakeTransport();
    t.dns['news.example.org'] = ['93.184.216.40'];
    t.pages['https://news.example.org/r1'] = {
      status: 302,
      headers: { location: 'https://169.254.169.254/' },
      body: Buffer.alloc(0),
    };
    t.pages['https://news.example.org/r2'] = {
      status: 301,
      headers: { location: '/r2' },
      body: Buffer.alloc(0),
    };
    t.pages['https://news.example.org/pdf'] = {
      status: 200,
      headers: { 'content-type': 'application/pdf' },
      body: Buffer.from('%PDF'),
    };
    const f = new SafeFetcher(t);
    await expect(f.fetch('https://news.example.org/r1', allow)).rejects.toMatchObject({
      code: 'URL_NOT_ALLOWED',
    });
    await expect(f.fetch('https://news.example.org/r2', allow)).rejects.toMatchObject({
      code: 'FETCH_FAILED',
    });
    await expect(f.fetch('https://news.example.org/pdf', allow)).rejects.toMatchObject({
      code: 'UNSUPPORTED_MEDIA_TYPE',
    });
  });

  it('extracts readable text and drops active content', () => {
    const r = htmlToText(
      '<html><head><style>x{}</style><title> T </title></head><body><!-- c --><h1>Head</h1><iframe src=x></iframe><p>Body &#8364;</p></body></html>',
    );
    expect(r.title).toBe('T');
    expect(r.text).toContain('Head');
    expect(r.text).toContain('Body €');
    expect(r.text).not.toMatch(/style|iframe|<|c -->/);
  });
});
