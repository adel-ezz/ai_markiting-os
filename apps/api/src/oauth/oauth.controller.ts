import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  Res,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { ApiExcludeController, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import {
  oauthAuthorizeSchema,
  oauthConsentSchema,
  oauthRegisterSchema,
  ErrorCode,
  uuidParam,
  type OAuthConsentRequest,
} from '@amos/shared';
import { z } from 'zod';
import { CurrentAuth, Public, type AuthContext } from '../auth/auth.context.js';
import { AppException } from '../common/errors/app.exception.js';
import { requestMeta } from '../common/http/request-meta.js';
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe.js';
import { OAuthError, OAuthService } from './oauth.service.js';
import { LicenseExempt } from '../licensing/license.guard.js';

const oauthThrottle = {
  default: { limit: () => Number(process.env['AUTH_RATE_LIMIT_MAX'] ?? 10) * 3, ttl: 60_000 },
};
const uuidPipe = new ZodValidationPipe(uuidParam);
const previewSchema = z.strictObject({ params: oauthAuthorizeSchema });

function sendOAuthError(res: Response, err: unknown): void {
  if (!(err instanceof OAuthError)) throw err;
  res.setHeader('Cache-Control', 'no-store');
  res.status(err.status).json({ error: err.error, error_description: err.description });
}

/**
 * OAuth 2.1 endpoints for external MCP clients (PP-13, ADR-0024). Token, registration and
 * revocation speak RFC 6749/7591/7009 JSON (not the API envelope) so standard clients work.
 */
@ApiTags('oauth')
@Controller({ path: 'oauth', version: '1' })
export class OAuthController {
  constructor(private readonly oauth: OAuthService) {}

  @Public()
  @Get('protected-resource/companies/:companyId')
  protectedResource(@Param('companyId', uuidPipe) companyId: string) {
    return this.oauth.protectedResourceMetadata(companyId);
  }

  @Public()
  @Get('.well-known/oauth-authorization-server')
  metadata() {
    return this.oauth.authorizationServerMetadata();
  }

  @Public()
  @Throttle(oauthThrottle)
  @Post('register')
  register(@Body() body: unknown, @Res() res: Response): void {
    const parsed = oauthRegisterSchema.safeParse(body);
    if (!parsed.success) {
      const bad = parsed.error.issues.some((i) => i.path[0] === 'redirect_uris');
      res.status(400).json({
        error: bad ? 'invalid_redirect_uri' : 'invalid_client_metadata',
        error_description: parsed.error.issues[0]?.message ?? 'Invalid client metadata.',
      });
      return;
    }
    void this.oauth.register(parsed.data).then((client) => {
      res.setHeader('Cache-Control', 'no-store');
      res.status(201).json(client);
    });
  }

  /** Validates the request, then hands the user to the consent screen in the web app. */
  @Public()
  @Get('authorize')
  async authorize(@Query() query: Record<string, unknown>, @Res() res: Response): Promise<void> {
    const clientId = typeof query['client_id'] === 'string' ? query['client_id'] : '';
    const redirectUri = typeof query['redirect_uri'] === 'string' ? query['redirect_uri'] : '';
    try {
      await this.oauth.client(clientId, redirectUri); // never redirect to an unverified URI
    } catch (err) {
      sendOAuthError(res, err);
      return;
    }
    const parsed = oauthAuthorizeSchema.safeParse(query);
    if (!parsed.success) {
      const back = new URL(redirectUri);
      back.searchParams.set('error', 'invalid_request');
      back.searchParams.set(
        'error_description',
        'Invalid authorization request (PKCE S256 required).',
      );
      if (typeof query['state'] === 'string') back.searchParams.set('state', query['state']);
      res.redirect(302, back.toString());
      return;
    }
    const qs = new URLSearchParams(
      Object.entries(parsed.data).filter((e): e is [string, string] => typeof e[1] === 'string'),
    );
    res.redirect(302, `${this.oauth.origin}/#/oauth/consent?${qs.toString()}`);
  }

  @Post('consent/preview')
  @HttpCode(200)
  async preview(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(previewSchema)) body: z.infer<typeof previewSchema>,
  ) {
    try {
      return await this.oauth.preview(auth, body.params);
    } catch (err) {
      throw toApp(err);
    }
  }

  @Post('consent')
  @HttpCode(200)
  async consent(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(oauthConsentSchema)) body: OAuthConsentRequest,
    @Req() req: Request,
  ) {
    try {
      return await this.oauth.consent(auth, body.params, body.decision, requestMeta(req));
    } catch (err) {
      throw toApp(err);
    }
  }

  @Public()
  @Throttle(oauthThrottle)
  @LicenseExempt()
  @Post('token')
  async token(@Body() body: unknown, @Req() req: Request, @Res() res: Response): Promise<void> {
    try {
      const tokens = await this.oauth.token(
        body && typeof body === 'object' ? (body as Record<string, unknown>) : {},
        requestMeta(req),
      );
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(tokens);
    } catch (err) {
      sendOAuthError(res, err);
    }
  }

  @Public()
  @Throttle(oauthThrottle)
  @LicenseExempt()
  @Post('revoke')
  async revoke(@Body() body: unknown, @Req() req: Request, @Res() res: Response): Promise<void> {
    const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
    const token = typeof b['token'] === 'string' ? b['token'] : '';
    const clientId = typeof b['client_id'] === 'string' ? b['client_id'] : undefined;
    if (token) await this.oauth.revoke(token, clientId, requestMeta(req));
    res.status(200).end();
  }

  @Get('grants')
  async grants(@CurrentAuth() auth: AuthContext) {
    return { data: await this.oauth.grants(auth.userId) };
  }

  @Delete('grants/:familyId')
  @HttpCode(204)
  async revokeGrant(
    @CurrentAuth() auth: AuthContext,
    @Param('familyId', uuidPipe) familyId: string,
    @Req() req: Request,
  ): Promise<void> {
    await this.oauth.revokeGrant(auth.userId, familyId, requestMeta(req));
  }
}

/** RFC 8414 / RFC 9728 discovery at the origin root (excluded from the /api prefix). */
@ApiExcludeController()
@Controller({ path: '.well-known', version: VERSION_NEUTRAL })
export class WellKnownController {
  constructor(private readonly oauth: OAuthService) {}

  @Public()
  @Get(['oauth-authorization-server', 'oauth-authorization-server/api/v1/oauth'])
  metadata() {
    return this.oauth.authorizationServerMetadata();
  }

  @Public()
  @Get('oauth-protected-resource/api/v1/companies/:companyId/mcp')
  protectedResource(@Param('companyId', uuidPipe) companyId: string) {
    return this.oauth.protectedResourceMetadata(companyId);
  }
}

/** Consent endpoints are first-party JSON API calls: map OAuth errors to the API envelope. */
function toApp(err: unknown): unknown {
  if (!(err instanceof OAuthError)) return err;
  return new AppException(ErrorCode.VALIDATION_FAILED, err.description);
}
