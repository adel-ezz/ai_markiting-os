import { Global, Module } from '@nestjs/common';
import { ENV, type Env } from '../config/env.js';
import { EmailAdapter, MockEmailAdapter, SmtpEmailAdapter } from './email-adapter.js';
import { EmailService } from './email.service.js';

/** Global email delivery. The adapter is chosen by EMAIL_PROVIDER (mock outside production only). */
@Global()
@Module({
  providers: [
    {
      provide: EmailAdapter,
      inject: [ENV],
      useFactory: (env: Env): EmailAdapter =>
        env.EMAIL_PROVIDER === 'smtp' && env.SMTP_HOST
          ? new SmtpEmailAdapter({
              host: env.SMTP_HOST,
              port: env.SMTP_PORT,
              security: env.SMTP_SECURITY,
              user: env.SMTP_USER,
              password: env.SMTP_PASSWORD,
              from: env.EMAIL_FROM,
            })
          : new MockEmailAdapter(env.NODE_ENV === 'development'),
    },
    EmailService,
  ],
  exports: [EmailAdapter, EmailService],
})
export class EmailModule {}
