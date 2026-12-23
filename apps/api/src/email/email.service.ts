import { Inject, Injectable, Logger } from '@nestjs/common';
import { ENV, type Env } from '../config/env.js';
import { EmailAdapter } from './email-adapter.js';

type Kind = 'password_reset' | 'email_verify' | 'email_change' | 'invitation';
type Lang = 'en' | 'ar';

const TEMPLATES: Record<Kind, Record<Lang, { subject: string; body: string }>> = {
  password_reset: {
    en: {
      subject: 'Reset your AI Marketing OS password',
      body: 'Someone asked to reset the password for this account. If it was you, open this link within {{minutes}} minutes:\n\n{{link}}\n\nIf it was not you, ignore this email; your password stays the same.',
    },
    ar: {
      subject: 'إعادة تعيين كلمة مرور AI Marketing OS',
      body: 'طلب أحدهم إعادة تعيين كلمة مرور هذا الحساب. إذا كنت أنت، افتح هذا الرابط خلال {{minutes}} دقيقة:\n\n{{link}}\n\nإذا لم تكن أنت، تجاهل هذه الرسالة؛ ستبقى كلمة المرور كما هي.',
    },
  },
  email_verify: {
    en: {
      subject: 'Confirm your email address',
      body: 'Confirm your email address to start using AI Marketing OS:\n\n{{link}}\n\nThe link expires in 24 hours.',
    },
    ar: {
      subject: 'تأكيد عنوان بريدك الإلكتروني',
      body: 'أكِّد عنوان بريدك الإلكتروني لبدء استخدام AI Marketing OS:\n\n{{link}}\n\nتنتهي صلاحية الرابط خلال 24 ساعة.',
    },
  },
  email_change: {
    en: {
      subject: 'Confirm your new email address',
      body: 'Open this link to make this your sign-in email for AI Marketing OS:\n\n{{link}}\n\nIf you did not ask for this, ignore this email.',
    },
    ar: {
      subject: 'تأكيد عنوان بريدك الإلكتروني الجديد',
      body: 'افتح هذا الرابط لاعتماد هذا البريد لتسجيل الدخول إلى AI Marketing OS:\n\n{{link}}\n\nإذا لم تطلب ذلك، تجاهل هذه الرسالة.',
    },
  },
  invitation: {
    en: {
      subject: 'You are invited to {{company}} on AI Marketing OS',
      body: 'You have been invited to join {{company}} as {{role}}. Open this link within 7 days to accept:\n\n{{link}}',
    },
    ar: {
      subject: 'دعوة للانضمام إلى {{company}} على AI Marketing OS',
      body: 'تمت دعوتك للانضمام إلى {{company}} بدور {{role}}. افتح هذا الرابط خلال 7 أيام لقبول الدعوة:\n\n{{link}}',
    },
  },
};

const HOUR = 3_600_000;

/**
 * Sends templated account emails (EN/AR). Per-recipient rate limit protects against mail bombing
 * (in-process window; a multi-instance deployment shares the auth rate limiter as well).
 * Delivery failures are logged, not surfaced, so responses never reveal whether an account exists.
 */
@Injectable()
export class EmailService {
  private readonly log = new Logger(EmailService.name);
  private readonly recent = new Map<string, number[]>();

  constructor(
    private readonly adapter: EmailAdapter,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Builds an app link like `<APP_BASE_URL>/#/reset?token=…`. */
  link(route: string, token: string): string {
    const base = (this.env.APP_BASE_URL ?? 'http://localhost:5173').replace(/\/$/, '');
    return `${base}/#/${route}?token=${encodeURIComponent(token)}`;
  }

  async send(
    kind: Kind,
    to: string,
    locale: string,
    vars: Record<string, string>,
  ): Promise<boolean> {
    const now = Date.now();
    const hits = (this.recent.get(to) ?? []).filter((t) => now - t < HOUR);
    if (hits.length >= this.env.EMAIL_MAX_PER_RECIPIENT_HOUR) {
      this.log.warn(`Email rate limit reached for a recipient (${kind}); not sent.`);
      return false;
    }
    hits.push(now);
    this.recent.set(to, hits);
    const tpl = TEMPLATES[kind][locale === 'ar' ? 'ar' : 'en'];
    const fill = (s: string) => s.replace(/\{\{(\w+)\}\}/g, (_, k: string) => vars[k] ?? '');
    try {
      await this.adapter.send({ to, subject: fill(tpl.subject), text: fill(tpl.body), kind });
      return true;
    } catch (err) {
      this.log.error(
        `Email delivery failed (${kind}): ${err instanceof Error ? err.message : 'error'}`,
      );
      return false;
    }
  }
}
