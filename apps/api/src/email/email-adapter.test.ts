import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MockEmailAdapter, SmtpEmailAdapter } from './email-adapter.js';

/** Minimal fake SMTP server recording the dialogue (plain TCP; TLS is exercised in production). */
function fakeSmtp() {
  const log: string[] = [];
  let data = '';
  const server = net.createServer((sock) => {
    let inData = false;
    let buf = '';
    sock.write('220 fake ESMTP\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      for (;;) {
        if (inData) {
          const end = buf.indexOf('\r\n.\r\n');
          if (end < 0) return;
          data = buf.slice(0, end);
          buf = buf.slice(end + 5);
          inData = false;
          sock.write('250 queued\r\n');
          continue;
        }
        const nl = buf.indexOf('\r\n');
        if (nl < 0) return;
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        log.push(line);
        if (line.startsWith('EHLO')) sock.write('250-fake\r\n250 AUTH PLAIN\r\n');
        else if (line.startsWith('AUTH PLAIN')) sock.write('235 ok\r\n');
        else if (line.startsWith('MAIL FROM') || line.startsWith('RCPT TO'))
          sock.write('250 ok\r\n');
        else if (line === 'DATA') {
          inData = true;
          sock.write('354 go\r\n');
        } else if (line === 'QUIT') sock.end('221 bye\r\n');
      }
    });
  });
  return { server, log, data: () => data };
}

describe('SmtpEmailAdapter (contract with a fake server)', () => {
  const fake = fakeSmtp();
  let port = 0;
  beforeAll(async () => {
    await new Promise<void>((r) => fake.server.listen(0, '127.0.0.1', r));
    port = (fake.server.address() as net.AddressInfo).port;
  });
  afterAll(() => {
    fake.server.close();
  });

  it('authenticates, sends a UTF-8 message with an encoded Arabic subject and dot-stuffing', async () => {
    const smtp = new SmtpEmailAdapter({
      host: '127.0.0.1',
      port,
      security: 'none',
      user: 'mailer',
      password: 's3cret',
      from: 'AI Marketing OS <no-reply@example.com>',
    });
    await smtp.send({
      to: 'a@example.com',
      subject: 'تأكيد عنوان بريدك',
      text: 'line one\n.starts with a dot',
      kind: 'email_verify',
    });
    expect(fake.log[0]).toMatch(/^EHLO /);
    expect(fake.log).toContain('MAIL FROM:<no-reply@example.com>');
    expect(fake.log).toContain('RCPT TO:<a@example.com>');
    const auth = fake.log.find((l) => l.startsWith('AUTH PLAIN')) ?? '';
    expect(Buffer.from(auth.slice(11), 'base64').toString()).toBe('\0mailer\0s3cret');
    const msg = fake.data();
    expect(msg).toContain('Subject: =?UTF-8?B?');
    expect(msg).toContain('Content-Transfer-Encoding: base64');
    const body = Buffer.from(msg.split('\r\n\r\n')[1]?.replace(/\r\n/g, '') ?? '', 'base64');
    expect(body.toString('utf8')).toBe('line one\n.starts with a dot');
  });

  it('refuses header injection', async () => {
    const smtp = new SmtpEmailAdapter({ host: '127.0.0.1', port, security: 'none', from: 'x@y.z' });
    await expect(
      smtp.send({
        to: 'a@example.com\r\nBcc: evil@example.com',
        subject: 's',
        text: 't',
        kind: 'k',
      }),
    ).rejects.toThrow(/Invalid header/);
  });

  it('mock adapter records messages and is flagged as mock', async () => {
    const m = new MockEmailAdapter(false);
    await m.send({ to: 'b@example.com', subject: 's', text: 't', kind: 'k' });
    expect(m.mock).toBe(true);
    expect(m.lastTo('b@example.com')?.text).toBe('t');
  });
});
