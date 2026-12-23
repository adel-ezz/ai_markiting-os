import { Body, Controller, Get, HttpCode, Inject, Post, Res } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import {
  emailChangeSchema,
  emailVerifySchema,
  loginRequestSchema,
  mfaDisableSchema,
  mfaEnableSchema,
  mfaVerifySchema,
  passwordChangeSchema,
  passwordResetRequestSchema,
  passwordResetSchema,
  type EmailChange,
  type MfaChallengeResponse,
  type MfaEnabledResponse,
  type MfaSetupResponse,
  type MfaVerify,
  type PasswordChange,
  type PasswordReset,
  registerRequestSchema,
  type LoginRequest,
  type RegisterRequest,
  type SessionResponse,
} from '@amos/shared';
import { ReqMeta, type RequestMeta } from '../common/http/request-meta.js';
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe.js';
import { ENV, isCookieSecure, type Env } from '../config/env.js';
import { CurrentAuth, Public, type AuthContext } from './auth.context.js';
import { AccountService } from './account.service.js';
import { AuthService, type IssuedSession } from './auth.service.js';
import { sessionCookieName, sessionCookieOptions } from './session-cookie.js';
import { LicenseExempt } from '../licensing/license.guard.js';

/** Stricter limit for credential endpoints. Read lazily; the value is validated by the env schema at startup. */
const authThrottle = {
  default: { limit: () => Number(process.env['AUTH_RATE_LIMIT_MAX'] ?? 10), ttl: 60_000 },
};

@ApiTags('auth')
@LicenseExempt()
@Controller({ path: 'auth', version: '1' })
export class AuthController {
  private readonly secure: boolean;

  constructor(
    private readonly auth: AuthService,
    private readonly account: AccountService,
    @Inject(ENV) env: Env,
  ) {
    this.secure = isCookieSecure(env);
  }

  @Public()
  @Throttle(authThrottle)
  @Post('register')
  async register(
    @Body(new ZodValidationPipe(registerRequestSchema)) body: RegisterRequest,
    @ReqMeta() meta: RequestMeta,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SessionResponse> {
    const issued = await this.auth.register(body, meta);
    await this.account.sendVerificationFor(issued.response.user.id);
    return this.setCookie(res, issued);
  }

  @Public()
  @Throttle(authThrottle)
  @Post('login')
  @HttpCode(200)
  async login(
    @Body(new ZodValidationPipe(loginRequestSchema)) body: LoginRequest,
    @ReqMeta() meta: RequestMeta,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SessionResponse | MfaChallengeResponse> {
    const result = await this.auth.login(body, meta);
    return 'mfaRequired' in result ? result : this.setCookie(res, result);
  }

  /** Second sign-in step (PP-01): TOTP code or recovery code for an MFA challenge. */
  @Public()
  @Throttle(authThrottle)
  @Post('mfa/verify')
  @HttpCode(200)
  async mfaVerify(
    @Body(new ZodValidationPipe(mfaVerifySchema)) body: MfaVerify,
    @ReqMeta() meta: RequestMeta,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SessionResponse> {
    return this.setCookie(res, await this.auth.verifyMfa(body, meta));
  }

  /** Always 204, whether or not the address has an account (no enumeration). */
  @Public()
  @Throttle(authThrottle)
  @Post('password-reset/request')
  @HttpCode(204)
  async requestReset(
    @Body(new ZodValidationPipe(passwordResetRequestSchema)) body: { email: string },
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.account.requestPasswordReset(body.email, meta);
  }

  @Public()
  @Throttle(authThrottle)
  @Post('password-reset')
  @HttpCode(204)
  async reset(
    @Body(new ZodValidationPipe(passwordResetSchema)) body: PasswordReset,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.account.resetPassword(body, meta);
  }

  @Public()
  @Throttle(authThrottle)
  @Post('email/verify')
  @HttpCode(204)
  async verifyEmail(
    @Body(new ZodValidationPipe(emailVerifySchema)) body: { token: string },
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.account.verifyEmail(body.token, meta);
  }

  @ApiCookieAuth()
  @Throttle(authThrottle)
  @Post('email/send-verification')
  @HttpCode(204)
  async sendVerification(@CurrentAuth() auth: AuthContext): Promise<void> {
    await this.account.sendVerification(auth);
  }

  @ApiCookieAuth()
  @Throttle(authThrottle)
  @Post('email/change')
  @HttpCode(204)
  async changeEmail(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(emailChangeSchema)) body: EmailChange,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.account.requestEmailChange(auth, body, meta);
  }

  @ApiCookieAuth()
  @Throttle(authThrottle)
  @Post('password')
  @HttpCode(204)
  async changePassword(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(passwordChangeSchema)) body: PasswordChange,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.account.changePassword(auth, body, meta);
  }

  @ApiCookieAuth()
  @Post('mfa/setup')
  async mfaSetup(
    @CurrentAuth() auth: AuthContext,
    @ReqMeta() meta: RequestMeta,
  ): Promise<MfaSetupResponse> {
    return this.account.mfaSetup(auth, meta);
  }

  @ApiCookieAuth()
  @Throttle(authThrottle)
  @Post('mfa/enable')
  async mfaEnable(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(mfaEnableSchema)) body: { code: string },
    @ReqMeta() meta: RequestMeta,
  ): Promise<MfaEnabledResponse> {
    return this.account.mfaEnable(auth, body.code, meta);
  }

  @ApiCookieAuth()
  @Throttle(authThrottle)
  @Post('mfa/disable')
  @HttpCode(204)
  async mfaDisable(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(mfaDisableSchema)) body: { password: string; code: string },
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.account.mfaDisable(auth, body, meta);
  }

  @ApiCookieAuth()
  @Get('session')
  session(@CurrentAuth() auth: AuthContext): SessionResponse {
    return this.auth.toResponse(auth);
  }

  @ApiCookieAuth()
  @Post('logout')
  @HttpCode(204)
  async logout(
    @CurrentAuth() auth: AuthContext,
    @ReqMeta() meta: RequestMeta,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.auth.logout(auth, meta);
    res.clearCookie(sessionCookieName(this.secure), { path: '/' });
  }

  @ApiCookieAuth()
  @Post('logout-all')
  @HttpCode(204)
  async logoutAll(
    @CurrentAuth() auth: AuthContext,
    @ReqMeta() meta: RequestMeta,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.auth.logout(auth, meta, true);
    res.clearCookie(sessionCookieName(this.secure), { path: '/' });
  }

  private setCookie(res: Response, issued: IssuedSession): SessionResponse {
    res.cookie(
      sessionCookieName(this.secure),
      issued.token,
      sessionCookieOptions(this.secure, new Date(issued.response.expiresAt)),
    );
    return issued.response;
  }
}
