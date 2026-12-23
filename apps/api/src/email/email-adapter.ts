import { Logger } from '@nestjs/common';
import net from 'node:net';
import tls from 'node:tls';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  /** Category for logs/metrics (never the content). */
  kind: string;
}

/** Provider-neutral email delivery (PP-04). No provider is hard-coded. */
export abstract class EmailAdapter {
  abstract readonly name: string;
  /** True for adapters that do not deliver real email. */
  abstract readonly mock: boolean;
  abstract send(message: EmailMessage): Promise<void>;
}

const maskEmail = (e: string) => e.replace(/^(.).*(@.*)$/, '$1***$2');

/**
 * MOCK: keeps messages in memory (tests read `sent`); in development it logs the body so a
 * developer can follow links. Never allowed in production (env validation).
 */
export class MockEmailAdapter extends EmailAdapter {
  readonly name = 'mock';
  readonly mock = true;
  readonly sent: EmailMessage[] = [];
  private readonly log = new Logger('MockEmail');

  constructor(private readonly logBodies: boolean) {
    super();
  }

  send(message: EmailMessage): Promise<void> {
    this.sent.push(message);
    if (this.sent.length > 200) this.sent.shift();
    this.log.log(`[MOCK] ${message.kind} → ${maskEmail(message.to)}: ${message.subject}`);
    if (this.logBodies) this.log.log(message.text);
    return Promise.resolve();
  }

  /** Test helper: last message to a recipient. */
  lastTo(to: string): EmailMessage | undefined {
    return [...this.sent].reverse().find((m) => m.to === to);
  }
}

export interface SmtpOptions {
  host: string;
  port: number;
  security: 'tls' | 'starttls' | 'none';
  user?: string | undefined;
  password?: string | undefined;
  from: string;
  timeoutMs?: number;
  /** Only for tests with a local fake server. */
  rejectUnauthorized?: boolean;
}

/** Rejects header injection (CR/LF) in any header value. */
function header(v: string): string {
  if (/[\r\n]/.test(v)) throw new Error('Invalid header value');
  return v;
}
/** RFC 2047 encoded-word for non-ASCII subjects (e.g. Arabic). */
function encodeSubject(s: string): string {
  return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`;
}

/**
 * Minimal SMTP client (RFC 5321) with implicit TLS or STARTTLS and AUTH PLAIN; no third-party
 * dependency. Certificates are verified. Plain `none` is refused in production by env validation.
 */
export class SmtpEmailAdapter extends EmailAdapter {
  readonly name = 'smtp';
  readonly mock = false;

  constructor(private readonly opts: SmtpOptions) {
    super();
  }

  async send(m: EmailMessage): Promise<void> {
    const to = header(m.to);
    const from = header(this.opts.from);
    const body = Buffer.from(m.text, 'utf8')
      .toString('base64')
      .replace(/.{1,76}/g, '$&\r\n');
    const data = [
      `From: ${from}`,
      `To: ${to}`,
      `Subject: ${encodeSubject(header(m.subject))}`,
      `Date: ${new Date().toUTCString()}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      'Auto-Submitted: auto-generated',
      '',
      body,
    ].join('\r\n');
    const conn = await SmtpConnection.open(this.opts);
    try {
      await conn.expect(220);
      await conn.ehlo();
      if (this.opts.security === 'starttls') {
        await conn.command('STARTTLS', 220);
        await conn.upgrade();
        await conn.ehlo();
      }
      if (this.opts.user) {
        const token = Buffer.from(`\0${this.opts.user}\0${this.opts.password ?? ''}`).toString(
          'base64',
        );
        await conn.command(`AUTH PLAIN ${token}`, 235);
      }
      await conn.command(`MAIL FROM:<${from.replace(/^.*<|>.*$/g, '')}>`, 250);
      await conn.command(`RCPT TO:<${to}>`, 250);
      await conn.command('DATA', 354);
      // Dot-stuffing: lines starting with "." get an extra ".".
      await conn.command(`${data.replace(/\r\n\./g, '\r\n..')}\r\n.`, 250);
      await conn.command('QUIT', 221).catch(() => undefined);
    } finally {
      conn.close();
    }
  }
}

class SmtpConnection {
  private buffer = '';
  private waiters: (() => void)[] = [];
  private error: Error | null = null;

  private constructor(
    private socket: net.Socket,
    private readonly opts: SmtpOptions,
  ) {
    this.attach();
  }

  static open(opts: SmtpOptions): Promise<SmtpConnection> {
    return new Promise((resolve, reject) => {
      const timeout = opts.timeoutMs ?? 15_000;
      const socket =
        opts.security === 'tls'
          ? tls.connect({
              host: opts.host,
              port: opts.port,
              servername: opts.host,
              rejectUnauthorized: opts.rejectUnauthorized ?? true,
            })
          : net.connect({ host: opts.host, port: opts.port });
      socket.setTimeout(timeout, () => socket.destroy(new Error('SMTP timeout')));
      socket.once(opts.security === 'tls' ? 'secureConnect' : 'connect', () => {
        resolve(new SmtpConnection(socket, opts));
      });
      socket.once('error', reject);
    });
  }

  private attach() {
    this.socket.setEncoding('utf8');
    this.socket.on('data', (d: string) => {
      this.buffer += d;
      this.wake();
    });
    this.socket.on('error', (e) => {
      this.error = e;
      this.wake();
    });
    this.socket.on('close', () => {
      this.error ??= new Error('SMTP connection closed');
      this.wake();
    });
  }

  private wake() {
    const w = this.waiters;
    this.waiters = [];
    for (const f of w) f();
  }

  /** Reads one (possibly multi-line) reply. */
  private async reply(): Promise<{ code: number; text: string }> {
    for (;;) {
      const lines = this.buffer.split('\r\n');
      for (let i = 0; i < lines.length - 1; i++) {
        const line = lines[i] ?? '';
        if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) {
          const text = lines.slice(0, i + 1).join('\n');
          this.buffer = lines.slice(i + 1).join('\r\n');
          return { code: Number(line.slice(0, 3)), text };
        }
      }
      if (this.error) throw this.error;
      await new Promise<void>((r) => this.waiters.push(r));
    }
  }

  async expect(code: number): Promise<string> {
    const r = await this.reply();
    if (r.code !== code) throw new Error(`SMTP expected ${String(code)}, got ${String(r.code)}`);
    return r.text;
  }

  async command(line: string, code: number): Promise<string> {
    this.socket.write(`${line}\r\n`);
    return this.expect(code);
  }

  ehlo() {
    return this.command('EHLO ai-marketing-os', 250);
  }

  upgrade(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.socket.removeAllListeners('data');
      this.socket.removeAllListeners('error');
      this.socket.removeAllListeners('close');
      const secure = tls.connect({
        socket: this.socket,
        servername: this.opts.host,
        rejectUnauthorized: this.opts.rejectUnauthorized ?? true,
      });
      secure.once('secureConnect', () => {
        this.socket = secure;
        this.buffer = '';
        this.attach();
        resolve();
      });
      secure.once('error', reject);
    });
  }

  close() {
    this.socket.destroy();
  }
}
