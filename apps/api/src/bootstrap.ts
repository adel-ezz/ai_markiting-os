import 'reflect-metadata';
import { INestApplication, RequestMethod, VersioningType } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { resolve } from 'node:path';
import cookieParser from 'cookie-parser';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { API_PREFIX, ErrorCode, type ApiErrorBody } from '@amos/shared';
import { AppModule } from './app.module.js';
import { ENV, dbRoleCheck, isSwaggerEnabled, type Env } from './config/env.js';
import { PG_POOL } from './database/db.service.js';
import { assessDbRole, readDbRoleFacts } from './database/db-role-check.js';
import type pg from 'pg';
import { createLogger } from './common/logging/logger.js';
import { PinoNestLogger } from './common/logging/pino-nest-logger.js';
import { GlobalExceptionFilter } from './common/errors/http-exception.filter.js';
import { getRequestId, resolveRequestId } from './common/request-context/request-id.js';

/** Builds a fully configured (but not listening) application. Shared by main.ts and tests. */
export async function createApp(): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    bodyParser: false,
    // Keeps req.rawBody so signed webhooks are verified over the exact bytes received (ADR-0032).
    rawBody: true,
  });
  const env = app.get<Env>(ENV);
  if (dbRoleCheck(env)) {
    // PP-11: refuse to serve requests on a connection that could bypass row-level security.
    const problems = assessDbRole(await readDbRoleFacts(app.get<pg.Pool>(PG_POOL)));
    if (problems.length) {
      await app.close();
      throw new Error(`Unsafe database login: ${problems.join('; ')}. See docs/DEPLOYMENT.md.`);
    }
  }
  const logger = createLogger(env);
  app.useLogger(new PinoNestLogger(logger));

  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY > 0 ? env.TRUST_PROXY : false);
  app.use(pinoHttp({ logger, genReqId: resolveRequestId, autoLogging: env.NODE_ENV !== 'test' }));
  app.use(helmet());
  // ASVS 8.1.1: API responses carry tenant data; never let browsers or proxies cache them.
  app.use(
    (_req: unknown, res: { setHeader(name: string, value: string): void }, next: () => void) => {
      res.setHeader('Cache-Control', 'no-store');
      next();
    },
  );
  app.use(cookieParser());
  if (env.WEB_DIST_DIR) {
    // Single-origin install: the API also serves the static web build. Hashed bundles are
    // immutable; index.html is revalidated so upgrades take effect on the next load.
    app.useStaticAssets(resolve(env.WEB_DIST_DIR), {
      index: 'index.html',
      dotfiles: 'ignore',
      redirect: false,
      setHeaders: (res: Response, file: string) => {
        res.setHeader(
          'Cache-Control',
          /[\\/]assets[\\/]/.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache',
        );
      },
    });
  }
  // Only /api, /.well-known and the optional web build are served; anything else gets the JSON
  // error envelope, not the framework's HTML 404 page.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith(`/${API_PREFIX}/`) || req.path.startsWith('/.well-known/')) {
      next();
      return;
    }
    const body: ApiErrorBody = {
      error: { code: ErrorCode.NOT_FOUND, message: 'Not found.', requestId: getRequestId(req) },
    };
    res.status(404).json(body);
  });
  // Strict body limits mitigate resource-exhaustion attacks. File uploads use a dedicated pipeline.
  app.useBodyParser('json', { limit: '1mb' });
  app.useBodyParser('urlencoded', { limit: '100kb', extended: false });
  app.enableCors({
    origin: env.CORS_ORIGINS,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['content-type', 'x-csrf-token', 'x-request-id'],
  });
  // RFC 8414 / 9728 discovery documents live at the origin root, outside the API prefix.
  app.setGlobalPrefix(API_PREFIX, {
    exclude: [{ path: '.well-known/{*path}', method: RequestMethod.GET }],
  });
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalFilters(new GlobalExceptionFilter(logger));
  app.enableShutdownHooks();

  if (isSwaggerEnabled(env)) {
    const config = new DocumentBuilder()
      .setTitle('AI Marketing OS API')
      .setDescription('Versioned REST API. See docs/API_SPECIFICATION.md.')
      .setVersion('1.0')
      .addCookieAuth('amos_session')
      .build();
    SwaggerModule.setup(`${API_PREFIX}/docs`, app, () => SwaggerModule.createDocument(app, config));
  }
  return app;
}
